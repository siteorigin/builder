/**
 * A post's byline as the writer edits it (#4331): credits added once, moved, renamed and taken away, what a live
 * session's guest may change of them, and the one batch that removes an author from the directory with every post
 * and collection default naming them credited to someone else.
 */
import { describe, expect, it } from 'vitest';
import type { EditOperation } from '@shared/ops';
import type { EntryAuthorCredit, ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { TEXT_LIMITS } from '@shared/text-limits';
import { projectAuthors } from '@shared/authors';
import {
  addCreditProblem,
  authorLabel,
  authorUses,
  creditsOf,
  guestMayCredit,
  movedCredit,
  offeredAuthors,
  offersAuthors,
  removeAuthorOps,
  renamedCredit,
  sharedNames,
  withCredit,
  withoutCredit,
  writtenNameUses
} from '../../src/renderer/src/lib/bylines';

const ANA = 'au_ana1';
const SAM = 'au_sam1';
const OLD = 'au_old1';

/** A blog with three authors (one retired) and posts crediting them in several ways. */
function site(): ProjectState {
  const base = createStarterState('blank', 'Harbour Notes', false);
  const ops: EditOperation[] = [
    { type: 'collection.create', collectionId: 'posts' },
    { type: 'author.create', authorId: ANA, name: 'Ana Ruiz' },
    { type: 'author.create', authorId: SAM, name: 'Sam Lee' },
    { type: 'author.create', authorId: OLD, name: 'Old Hand', retired: true },
    { type: 'collection.update', collectionId: 'posts', defaultAuthorId: ANA },
    { type: 'entry.create', collectionId: 'posts', entryId: 'en_solo01', title: 'Solo', authors: [{ authorId: ANA }] },
    {
      type: 'entry.create',
      collectionId: 'posts',
      entryId: 'en_both01',
      title: 'Both',
      authors: [{ authorId: SAM }, { authorId: ANA }, { credit: 'Guest Writer' }]
    },
    {
      type: 'entry.create',
      collectionId: 'posts',
      entryId: 'en_named1',
      title: 'Named',
      authors: [{ authorId: ANA }, { credit: 'ana ruiz' }]
    }
  ] as EditOperation[];
  return applyOperations(base, ops).state;
}

const credits = (s: ProjectState, entryId: string) => s.collections.posts.entries[entryId].authors;

describe('byline steps', () => {
  const list: EntryAuthorCredit[] = [{ authorId: ANA }, { credit: 'Guest Writer' }];

  it('adds a credit once, by ID or by name as bylines compare them', () => {
    expect(withCredit(list, { authorId: SAM })).toEqual([...list, { authorId: SAM }]);
    expect(withCredit(list, { credit: '  New  Voice ' })).toEqual([...list, { credit: 'New  Voice' }]);
    expect(withCredit(list, { authorId: ANA })).toBeNull();
    expect(withCredit(list, { credit: 'guest   writer' })).toBeNull();
    // Compared as compatibility forms: a full-width name is the same name.
    expect(withCredit(list, { credit: 'Ｇｕｅｓｔ Writer' })).toBeNull();
    expect(addCreditProblem(list, { authorId: ANA }, { [ANA]: { id: ANA, name: 'Ana Ruiz', slug: 'ana', retired: false } })).toBe(
      'Ana Ruiz is already in the byline.'
    );
  });

  it('reads only real credits from a byline edited by hand', () => {
    expect(creditsOf({ authors: [null, { authorId: ANA }, 'Ana', { credit: 7 }, { credit: 'Guest' }] as never })).toEqual([
      { authorId: ANA },
      { credit: 'Guest' }
    ]);
    expect(creditsOf({ authors: 'Ana' as never })).toEqual([]);
  });

  it('stops at the most credits a byline may give', () => {
    const full = Array.from({ length: 16 }, (_, i) => ({ credit: `Writer ${i}` }));
    expect(withCredit(full, { credit: 'One more' })).toBeNull();
    expect(addCreditProblem(full, { credit: 'One more' })).toBe('A byline credits at most 16 people.');
  });

  it('moves a credit one place either way, and never past either end', () => {
    expect(movedCredit(list, 1, -1)).toEqual([list[1], list[0]]);
    expect(movedCredit(list, 0, 1)).toEqual([list[1], list[0]]);
    expect(movedCredit(list, 0, -1)).toBeNull();
    expect(movedCredit(list, 1, 1)).toBeNull();
    const three: EntryAuthorCredit[] = [{ credit: 'A' }, { credit: 'B' }, { credit: 'C' }];
    expect(movedCredit(three, 1, 1)).toEqual([{ credit: 'A' }, { credit: 'C' }, { credit: 'B' }]);
    expect(movedCredit(three, 1, -1)).toEqual([{ credit: 'B' }, { credit: 'A' }, { credit: 'C' }]);
  });

  it('takes a credit away, and the last one leaves no byline', () => {
    expect(withoutCredit(list, 0)).toEqual([{ credit: 'Guest Writer' }]);
    expect(withoutCredit([{ authorId: ANA }], 0)).toBeNull();
    expect(withoutCredit([{ credit: 'A' }, { credit: 'B' }, { credit: 'C' }], 1)).toEqual([{ credit: 'A' }, { credit: 'C' }]);
  });

  it('renames only a name written out, and never into another credit', () => {
    expect(renamedCredit(list, 1, ' The  Harbour Trust ')).toEqual([{ authorId: ANA }, { credit: 'The Harbour Trust' }]);
    expect(renamedCredit(list, 1, 'Guest Writer')).toBeNull();
    expect(renamedCredit(list, 0, 'Someone')).toBeNull();
    expect(renamedCredit([{ credit: 'A' }, { credit: 'B' }], 1, 'a')).toBeNull();
    expect(renamedCredit(list, 1, '  ')).toBeNull();
    expect(renamedCredit([{ credit: 'A' }, { credit: 'B' }, { credit: 'C' }], 1, 'Bee')).toEqual([
      { credit: 'A' },
      { credit: 'Bee' },
      { credit: 'C' }
    ]);
  });

  it('lets a guest change names written out, never which authors are credited or their order', () => {
    const prior: EntryAuthorCredit[] = [{ authorId: ANA }, { credit: 'X' }, { authorId: SAM }];
    expect(guestMayCredit(prior, [{ credit: 'Y' }, { authorId: ANA }, { authorId: SAM }, { credit: 'Z' }])).toBe(true);
    expect(guestMayCredit(prior, [{ authorId: SAM }, { authorId: ANA }])).toBe(false);
    expect(guestMayCredit(prior, [{ authorId: ANA }])).toBe(false);
    expect(guestMayCredit(prior, null)).toBe(false);
    expect(guestMayCredit([{ credit: 'X' }], null)).toBe(true);
    expect(guestMayCredit([], [{ authorId: ANA }])).toBe(false);
    const three: EntryAuthorCredit[] = [{ authorId: ANA }, { authorId: SAM }, { authorId: OLD }];
    expect(guestMayCredit(three, [{ authorId: ANA }, { authorId: OLD }, { authorId: SAM }])).toBe(false);
  });

  it('offers the site’s authors in Content once it has posts to credit them on, or has authors already', () => {
    const brochure = createStarterState('business', 'Harbour Pottery', false);
    expect(offersAuthors(brochure)).toBe(false);
    const blog = applyOperations(brochure, [{ type: 'collection.create', collectionId: 'posts' }] as EditOperation[]).state;
    expect(offersAuthors(blog)).toBe(true);
    const credited = applyOperations(brochure, [{ type: 'author.create', authorId: ANA, name: 'Ana Ruiz' }] as EditOperation[]).state;
    expect(offersAuthors(credited)).toBe(true);
  });

  it('offers the directory’s authors who still write, by name', () => {
    expect(offeredAuthors(site()).map((a) => a.id)).toEqual([ANA, SAM]);
  });
});

describe('telling the directory’s people apart (#6847)', () => {
  /** The site, with a second Ana Ruiz: another person by the same name, retired. */
  const twins = () =>
    applyOperations(site(), [{ type: 'author.create', authorId: 'au_ana2', name: 'ANA  RUIZ', retired: true }] as EditOperation[]).state;

  it('finds the names two authors share, as bylines compare them, retired or not', () => {
    expect([...sharedNames(projectAuthors(site()))]).toEqual([]);
    expect([...sharedNames(projectAuthors(twins()))]).toEqual(['ana ruiz']);
  });

  it('names an author with their address only where another shares their name', () => {
    const authors = projectAuthors(twins());
    const shared = sharedNames(authors);
    expect(authorLabel(authors[SAM], shared)).toBe('Sam Lee');
    expect(authorLabel(authors[ANA], shared)).toBe(`Ana Ruiz, ${authors[ANA].slug}`);
    expect(authorLabel(authors.au_ana2, shared)).toBe(`${authors.au_ana2.name}, ${authors.au_ana2.slug}`);
    expect(authors[ANA].slug).not.toBe(authors.au_ana2.slug);
  });

  it('counts the posts that write an author’s name out instead of crediting them, once each', () => {
    const state = site();
    const authors = projectAuthors(state);
    const shared = sharedNames(authors);
    // “ana ruiz” written out beside her own credit, on one post.
    expect(writtenNameUses(state, authors[ANA], shared)).toBe(1);
    expect(writtenNameUses(state, authors[SAM], shared)).toBe(0);
  });

  it('counts no written name for a name two authors share, which could be either of them', () => {
    const state = twins();
    const authors = projectAuthors(state);
    expect(writtenNameUses(state, authors[ANA], sharedNames(authors))).toBe(0);
  });
});

describe('removing an author', () => {
  it('finds every post crediting them and every collection defaulting to them', () => {
    const uses = authorUses(site(), ANA);
    expect(uses.entries.map((e) => e.entryId).sort()).toEqual(['en_both01', 'en_named1', 'en_solo01']);
    expect(uses.defaults).toEqual([{ collectionId: 'posts', name: expect.any(String) }]);
    expect(uses.synced).toEqual([]);
  });

  it('credits another author in their place, or keeps that author where they already stand, in one accepted batch', () => {
    const s = applyOperations(site(), [
      {
        type: 'entry.create',
        collectionId: 'posts',
        entryId: 'en_after1',
        title: 'After',
        authors: [{ authorId: ANA }, { credit: 'Guest' }, { authorId: SAM }]
      }
    ] as EditOperation[]).state;
    const ops = removeAuthorOps(s, ANA, { authorId: SAM })!;
    const next = applyOperations(s, ops).state;
    expect(next.authors?.authors[ANA]).toBeUndefined();
    expect(credits(next, 'en_solo01')).toEqual([{ authorId: SAM }]);
    // Sam, already credited, keeps his own place: Ana's goes, before or after him.
    expect(credits(next, 'en_both01')).toEqual([{ authorId: SAM }, { credit: 'Guest Writer' }]);
    expect(credits(next, 'en_after1')).toEqual([{ credit: 'Guest' }, { authorId: SAM }]);
    expect(credits(next, 'en_named1')).toEqual([{ authorId: SAM }, { credit: 'ana ruiz' }]);
    expect(next.collections.posts.settings.defaultAuthorId).toBe(SAM);
  });

  it('writes their name out in their place, keeping a name already written out as it is, and leaves new posts uncredited', () => {
    const s = site();
    const next = applyOperations(s, removeAuthorOps(s, ANA, { written: true })!).state;
    expect(next.authors?.authors[ANA]).toBeUndefined();
    expect(credits(next, 'en_solo01')).toEqual([{ credit: 'Ana Ruiz' }]);
    expect(credits(next, 'en_both01')).toEqual([{ authorId: SAM }, { credit: 'Ana Ruiz' }, { credit: 'Guest Writer' }]);
    // The same name already written out (as bylines compare names) is kept once, where and as it was written.
    expect(credits(next, 'en_named1')).toEqual([{ credit: 'ana ruiz' }]);
    expect(next.collections.posts.settings.defaultAuthorId).toBeUndefined();
  });

  it('writes out a name a credit can hold: on one line, as long as a credit may be', () => {
    const long = `Line\u2028break ${'x'.repeat(400)}`;
    const s = applyOperations(site(), [{ type: 'author.update', authorId: ANA, name: long }] as EditOperation[]).state;
    const next = applyOperations(s, removeAuthorOps(s, ANA, { written: true })!).state;
    const written = credits(next, 'en_solo01')![0] as { credit: string };
    expect(written.credit.startsWith('Line break x')).toBe(true);
    expect(written.credit.length).toBeLessThanOrEqual(TEXT_LIMITS.entryCredit);
  });

  it('removes an author nothing names with the removal alone', () => {
    const s = site();
    expect(removeAuthorOps(s, OLD, { written: true })).toEqual([{ type: 'author.remove', authorId: OLD }]);
  });

  it('refuses a replacement that is the author themselves, retired or not in the directory', () => {
    const s = site();
    expect(removeAuthorOps(s, ANA, { authorId: ANA })).toBeNull();
    expect(removeAuthorOps(s, ANA, { authorId: OLD })).toBeNull();
    expect(removeAuthorOps(s, ANA, { authorId: 'au_nobody' })).toBeNull();
    expect(removeAuthorOps(s, 'au_nobody', { written: true })).toBeNull();
  });

  it('names a synced post crediting them, which only its source can change, and plans no removal', () => {
    const s = site();
    s.collections.posts.settings.sourceId = 'src_feed';
    const uses = authorUses(s, ANA);
    expect(uses.synced.map((e) => e.entryId).sort()).toEqual(['en_both01', 'en_named1', 'en_solo01']);
    expect(uses.entries).toEqual([]);
    expect(removeAuthorOps(s, ANA, { written: true })).toBeNull();
    expect(removeAuthorOps(s, SAM, { written: true })).toBeNull();
    // A synced collection whose new posts default to them, with no post crediting them, is no obstacle: its settings are the author's.
    s.collections.posts.entries = {};
    expect(removeAuthorOps(s, ANA, { written: true })).toEqual([
      { type: 'collection.update', collectionId: 'posts', defaultAuthorId: null },
      { type: 'author.remove', authorId: ANA }
    ]);
  });
});
