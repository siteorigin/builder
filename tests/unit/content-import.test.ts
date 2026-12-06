/**
 * What Import takes where it was opened (#3695): the formats it lists, and why a collection takes nothing, or only a
 * WordPress export's pages. Posts, when none is named, and Pages follow what the project's own Posts can take.
 */
import { describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { importOffer } from '@pipeline/content-import';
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

  it('from Pages, offers a Markdown folder only when Posts can take its posts', () => {
    expect(importOffer(starter, { collectionId: null, pages: true })).toEqual({
      formats: ['wordpress', 'markdown'],
      note: null,
      refused: false
    });
    expect(importOffer(withPosts, { collectionId: null, pages: true })).toEqual({
      formats: ['wordpress', 'markdown'],
      note: null,
      refused: false
    });
    const textless = changed(withPosts, 'posts', { hasBody: false });
    expect(importOffer(textless, { collectionId: null, pages: true })).toEqual({
      formats: ['wordpress'],
      note: expect.stringMatching(/no text of their own.* A WordPress export’s pages still come in as pages of the site\.$/),
      refused: false
    });
  });
});
