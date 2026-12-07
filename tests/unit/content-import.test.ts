/**
 * What Import takes where it was opened (#3695): the formats it lists, and why a collection takes nothing, or only a
 * WordPress export's pages. Posts, when none is named, and Pages follow what the project's own Posts can take. A project
 * without Posts imports into its own collection of articles instead, the Journal starter's Journal among them (#4200).
 */
import { describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { importOffer } from '@pipeline/content-import';
import { importBlogId, importBlogName, importDestination } from '@shared/collections';
import type { ProjectState } from '@shared/types';

const starter = createStarterState('business', 'Offers', false);
const withPosts = applyOperations(starter, [
  { type: 'collection.create', collectionId: 'posts' },
  {
    type: 'collection.create',
    collectionId: 'courses',
    name: 'Courses',
    kind: 'structured',
    route: '/courses/',
    pages: { detail: true, archive: true },
    fields: { code: { type: 'string', label: 'Code', default: '' } }
  }
]).state;
/** `state` with collection `id`'s settings changed by `change`. */
const changed = (state: ProjectState, id: string, change: Record<string, unknown>): ProjectState => {
  const next = structuredClone(state);
  Object.assign(next.collections[id].settings, change);
  return next;
};

describe('importOffer (#3695)', () => {
  it('takes a WordPress export or a Markdown folder into Posts, made when the project has none', () => {
    expect(importOffer(starter, { collectionId: null })).toEqual({ formats: ['wordpress', 'markdown'], note: null, refused: false });
    expect(importOffer(withPosts, { collectionId: null })).toEqual({ formats: ['wordpress', 'markdown'], note: null, refused: false });
    expect(importOffer(withPosts, { collectionId: 'posts' })).toEqual({ formats: ['wordpress', 'markdown'], note: null, refused: false });
  });

  it('takes a spreadsheet or JSON file into a collection of records, and Posts of records an export’s pages too', () => {
    expect(importOffer(withPosts, { collectionId: 'courses' })).toEqual({ formats: ['records'], note: null, refused: false });
    const records = changed(withPosts, 'posts', { kind: 'structured' });
    expect(importOffer(records, { collectionId: 'posts' })).toEqual({ formats: ['records', 'wordpress'], note: null, refused: false });
    // Content's Import, naming no collection, is the project's own Posts once it has one.
    expect(importOffer(records, { collectionId: null })).toEqual(importOffer(records, { collectionId: 'posts' }));
  });

  it('refuses a collection that takes nothing, saying why', () => {
    expect(importOffer(withPosts, { collectionId: 'gone' })).toEqual({
      formats: [],
      note: expect.stringMatching(/no longer in the project/),
      refused: true
    });
    expect(importOffer(changed(withPosts, 'courses', { sourceId: 'feed' }), { collectionId: 'courses' })).toMatchObject({
      formats: [],
      refused: true,
      note: expect.stringMatching(/synced from an external source/)
    });
  });

  it('keeps a WordPress export’s pages coming into Posts that can’t take its posts', () => {
    const synced = changed(withPosts, 'posts', { sourceId: 'feed' });
    expect(importOffer(synced, { collectionId: 'posts' })).toEqual({
      formats: ['wordpress'],
      note: expect.stringMatching(/synced from an external source.* An export of pages alone can still be imported\.$/),
      refused: false
    });
    expect(importOffer(synced, { collectionId: null })).toEqual(importOffer(synced, { collectionId: 'posts' }));
  });

  it('from Pages, offers a Markdown folder only when Posts can take its posts, and a website’s folder always (#4562)', () => {
    expect(importOffer(starter, { collectionId: null, pages: true })).toEqual({
      formats: ['wordpress', 'markdown', 'static-site'],
      note: null,
      refused: false
    });
    expect(importOffer(withPosts, { collectionId: null, pages: true })).toEqual({
      formats: ['wordpress', 'markdown', 'static-site'],
      note: null,
      refused: false
    });
    const textless = changed(withPosts, 'posts', { hasBody: false });
    expect(importOffer(textless, { collectionId: null, pages: true })).toEqual({
      formats: ['wordpress', 'static-site'],
      note: expect.stringMatching(
        /no text of their own.* A WordPress export’s pages, or a website’s, still come in as pages of the site\.$/
      ),
      refused: false
    });
  });
});

describe('the project’s blog for an import (#4200)', () => {
  const journal = createStarterState('journal', 'Kitchen notes', false);
  const [journalId] = Object.keys(journal.collections);
  /** An article collection with entry text and pages, as Content's New collection makes one. */
  const articles = (collectionId: string, name: string) => ({
    type: 'collection.create' as const,
    collectionId,
    name,
    kind: 'editorial' as const,
    route: `/${collectionId}/`,
    pages: { detail: true, archive: true }
  });

  it('is the Journal starter’s Journal, which takes what Posts would, and brings an export’s pages', () => {
    expect(Object.keys(journal.collections)).toEqual([journalId]);
    expect(journal.collections[journalId].settings.name).toBe('Journal');
    expect(importBlogId(journal)).toBe(journalId);
    expect(importBlogName(journal)).toBe('Journal');
    expect(importDestination(journal, null)).toEqual({ collectionId: journalId, pages: true });
    expect(importDestination(journal, journalId)).toEqual({ collectionId: journalId, pages: true });
    expect(importOffer(journal, { collectionId: null })).toEqual({ formats: ['wordpress', 'markdown'], note: null, refused: false });
    expect(importOffer(journal, { collectionId: null })).toEqual(importOffer(journal, { collectionId: journalId }));
    expect(importOffer(journal, { collectionId: null, pages: true })).toEqual({
      formats: ['wordpress', 'markdown', 'static-site'],
      note: null,
      refused: false
    });
  });

  it('is Posts once the project has it, whatever it takes, and another collection of articles brings posts alone', () => {
    const both = applyOperations(journal, [{ type: 'collection.create', collectionId: 'posts' }]).state;
    expect(importBlogId(both)).toBe('posts');
    // Named by its ID, as Journal is: a review read again goes there, or says it has gone.
    expect(importDestination(both, null)).toEqual({ collectionId: 'posts', pages: true });
    expect(importDestination(both, 'posts')).toEqual({ collectionId: 'posts', pages: true });
    expect(importDestination(both, journalId)).toEqual({ collectionId: journalId, pages: false });
    const textless = changed(both, 'posts', { hasBody: false });
    expect(importBlogId(textless)).toBe('posts');
    expect(importOffer(textless, { collectionId: journalId })).toEqual({ formats: ['wordpress', 'markdown'], note: null, refused: false });
    expect(importOffer(textless, { collectionId: null })).toMatchObject({ formats: ['wordpress'], refused: false });
    // Posts of records is still the blog, for an export's pages, beside a Journal that could take posts.
    const records = changed(both, 'posts', { kind: 'structured' });
    expect(importBlogId(records)).toBe('posts');
    expect(importDestination(records, null)).toEqual({ collectionId: 'posts', pages: true });
    expect(importOffer(records, { collectionId: null })).toEqual({ formats: ['records', 'wordpress'], note: null, refused: false });
  });

  it('is the first collection, by ID, that posts can go into, else Posts, which the import makes', () => {
    // Records, and articles with no text of their own, can't take posts: the next that can is the blog.
    const several = applyOperations(starter, [
      {
        type: 'collection.create',
        collectionId: 'archive',
        name: 'Archive',
        kind: 'structured',
        route: '/archive/',
        pages: { detail: true, archive: true },
        fields: { code: { type: 'string', label: 'Code', default: '' } }
      },
      { ...articles('bulletins', 'Bulletins'), hasBody: false },
      // Made before News: the first by ID, not by when it was made.
      articles('stories', 'Stories'),
      articles('news', 'News')
    ]).state;
    expect(importBlogId(several)).toBe('news');
    expect(importBlogName(several)).toBe('News');
    expect(importDestination(several, null)).toEqual({ collectionId: 'news', pages: true });
    expect(importDestination(several, 'stories')).toEqual({ collectionId: 'stories', pages: false });
    expect(importOffer(several, { collectionId: 'bulletins' })).toMatchObject({ formats: [], refused: true });
    // None can take posts: Posts, made by the import, as for a project with no collection at all.
    const none = changed(changed(several, 'news', { hasBody: false }), 'stories', { sourceId: 'feed' });
    expect(importBlogId(none)).toBe('posts');
    expect(importBlogName(none)).toBe('Posts');
    expect(importDestination(none, null)).toEqual({ collectionId: null, pages: true });
    expect(importOffer(none, { collectionId: 'stories' })).toMatchObject({ formats: [], refused: true });
    expect(importBlogId(starter)).toBe('posts');
    expect(importDestination(starter, null)).toEqual({ collectionId: null, pages: true });
  });
});
