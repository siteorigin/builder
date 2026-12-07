/**
 * Entries' ordered credits (#4327): `EntryDoc.authors`, each an author of the site's directory or a name written out,
 * a collection's default author for new posts made in the editor, the directory kept whole across a batch that removes
 * an author, one plain-text byline for every reader, a live session's guests kept from crediting the directory's
 * authors, and a publication that carries only the authors its published posts credit.
 */
import { describe, expect, it } from 'vitest';
import type { EditOperation } from '@shared/ops';
import type { AssetRecord, EntryDoc, ProjectState } from '@shared/types';
import { validateOperation } from '@shared/ops';
import { ENTRY_AUTHORS, entryByline, entryCreditsProblem, soleWrittenCredit, writtenCredits } from '@shared/authors';
import { entryFieldValue } from '@shared/entry-fields';
import { checkEditBatch } from '@shared/live/capabilities';
import { liveSnapshot } from '@shared/live/snapshot';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { validateState } from '@pipeline/validate';
import { guestEditProblem } from '@engine/guest-edits';
import { startFreshSite } from '@engine/fresh-site';
import { generateRssFeed } from '@generator/rss';
import { entryMetadata } from '@generator/seo-metadata';
import { entryMarkdown } from '@generator/entry-markdown';
import { publicationState } from '../../src/main/publication';
import { websitePrint } from '../../src/main/later-edits';

const A = 'au_aaaa1111';
const B = 'au_bbbb2222';
const C = 'au_cccc3333';

const image = (id: string): AssetRecord => ({
  id,
  name: id,
  file: `static/assets/${id}-1a2b3c4d.jpg`,
  mime: 'image/jpeg',
  bytes: 10,
  hash: `hash-${id}`,
  kind: 'image',
  createdAt: '2026-01-01T00:00:00.000Z'
});

const apply = (s: ProjectState, ops: EditOperation[], ctx: Parameters<typeof applyOperations>[2] = {}) =>
  applyOperations(s, ops, ctx).state;
const entry = (s: ProjectState, id: string): EntryDoc => s.collections.posts.entries[id];
const post = (entryId: string, extra: Record<string, unknown> = {}): EditOperation =>
  ({
    type: 'entry.create',
    collectionId: 'posts',
    entryId,
    title: `Post ${entryId}`,
    publishedAt: '2026-03-01',
    ...extra
  }) as EditOperation;
const update = (entryId: string, extra: Record<string, unknown>): EditOperation =>
  ({ type: 'entry.update', collectionId: 'posts', entryId, ...extra }) as EditOperation;

/** A business site with a blog and three authors, Cy with a portrait. */
const site = (): ProjectState =>
  apply(createStarterState('business', 'Harbour Pottery', false), [
    { type: 'asset.add', asset: image('a_cy') },
    { type: 'author.create', authorId: A, name: 'Ana Ruiz' },
    { type: 'author.create', authorId: B, name: 'Ben Ong' },
    { type: 'author.create', authorId: C, name: 'Cy Park', avatar: 'a_cy' },
    { type: 'collection.create', collectionId: 'posts' }
  ]);

describe('an entry’s credits', () => {
  it('take 1 to 16 credits, each an author’s ID or one line written out, none twice however it is spelled', () => {
    const ok = (authors: unknown) => ENTRY_AUTHORS.safeParse(authors).success;
    expect(ok([{ authorId: A }, { credit: 'Guest: the Harbour Trust' }, { authorId: B }])).toBe(true);
    expect(ok(Array.from({ length: 16 }, (_, i) => ({ credit: `Writer ${i}` })))).toBe(true);
    expect(ok([])).toBe(false);
    expect(ok(Array.from({ length: 17 }, (_, i) => ({ credit: `Writer ${i}` })))).toBe(false);
    expect(ok([{ authorId: A }, { authorId: A }])).toBe(false);
    // The same name twice, however it is cased, spaced or written in compatibility forms: one credit twice.
    expect(entryCreditsProblem([{ credit: 'Ana  Ruiz' }, { credit: ' ａｎａ ruiz ' }])).toMatch(/twice/);
    // Accents tell names apart.
    expect(entryCreditsProblem([{ credit: 'José' }, { credit: 'Jose' }])).toBeNull();
    // A name an author also has is no clash: one is the directory's, the other written out.
    expect(entryCreditsProblem([{ authorId: A }, { credit: 'Ana Ruiz' }])).toBeNull();
    expect(ok([{ credit: '   ' }])).toBe(false);
    expect(ok([{ credit: 'x'.repeat(81) }])).toBe(false);
    expect(ok([{ credit: ` ${'x'.repeat(80)} ` }])).toBe(true);
    for (const brk of ['\n', '\r', ' ', ' ']) expect(ok([{ credit: `Ana${brk}Ruiz` }]), JSON.stringify(brk)).toBe(false);
    expect(ok([{ authorId: A, credit: 'Ana' }])).toBe(false);
    expect(ok([{ authorId: 'ana' }])).toBe(false);
    expect(ok([{ name: 'Ana' }])).toBe(false);
    // The old free-text field is no part of an entry operation now.
    expect(validateOperation(update('en_one', { authors: [{ credit: 'Ana' }] })).ok).toBe(true);
    expect(validateOperation(update('en_one', { authors: null })).ok).toBe(true);
  });

  it('are stored in their order, trimmed, replaced whole, and taken away with null', () => {
    const s = apply(site(), [post('en_one', { authors: [{ credit: '  Guest Writer ' }, { authorId: B }, { authorId: A }] })]);
    expect(entry(s, 'en_one').authors).toEqual([{ credit: 'Guest Writer' }, { authorId: B }, { authorId: A }]);
    const reordered = apply(s, [update('en_one', { authors: [{ authorId: A }, { authorId: B }] })]);
    expect(entry(reordered, 'en_one').authors).toEqual([{ authorId: A }, { authorId: B }]);
    // Left out, they stay; null takes them away, leaving no field at all.
    expect(entry(apply(reordered, [update('en_one', { title: 'Renamed' })]), 'en_one').authors).toEqual([{ authorId: A }, { authorId: B }]);
    expect('authors' in entry(apply(reordered, [update('en_one', { authors: null })]), 'en_one')).toBe(false);
    // The engine checks what a typed caller sends past the operation's schema.
    expect(() => apply(s, [update('en_one', { authors: [{ authorId: A }, { authorId: A }] })])).toThrow(/credits au_aaaa1111 twice/);
    expect(() => apply(s, [update('en_one', { authors: [] })])).toThrow(/leave the credits out/);
  });

  it('credit a new post made in the editor to its collection’s default author, and no other new post', () => {
    const s = apply(site(), [{ type: 'collection.update', collectionId: 'posts', defaultAuthorId: C }]);
    expect(s.collections.posts.settings.defaultAuthorId).toBe(C);
    const made = apply(s, [
      post('en_new'),
      post('en_given', { authors: [{ credit: 'Guest Writer' }] }),
      post('en_none', { authors: null }),
      post('en_imported', { imported: { kind: 'wordpress', site: 'https://old.example', postId: '7' } })
    ]);
    expect(entry(made, 'en_new').authors).toEqual([{ authorId: C }]);
    expect(entry(made, 'en_given').authors).toEqual([{ credit: 'Guest Writer' }]);
    expect(entry(made, 'en_none').authors).toBeUndefined();
    expect(entry(made, 'en_imported').authors).toBeUndefined();
    // A live session guest's new draft, by them or their AI, is credited only as they say.
    expect(entry(apply(s, [post('en_guest')], { guest: true }), 'en_guest').authors).toBeUndefined();
    // The posts the collection already has keep theirs; a later edit never brings the default in.
    expect(entry(apply(made, [update('en_none', { title: 'Edited' })]), 'en_none').authors).toBeUndefined();
    // Taken away with null: new posts are credited to no one.
    const cleared = apply(made, [{ type: 'collection.update', collectionId: 'posts', defaultAuthorId: null }]);
    expect(cleared.collections.posts.settings.defaultAuthorId).toBeUndefined();
    expect(entry(apply(cleared, [post('en_later')]), 'en_later').authors).toBeUndefined();
  });

  it('name only authors the directory has once the batch is done, whatever order its operations take', () => {
    const s = site();
    const D = 'au_dddd4444';
    expect(() => apply(s, [post('en_one', { authors: [{ authorId: D }] })])).toThrow(
      'The site’s author directory has no author au_dddd4444, who would be credited by “Post en_one”. Add the author first, or credit someone who is there.'
    );
    expect(() => apply(s, [{ type: 'collection.update', collectionId: 'posts', defaultAuthorId: D }])).toThrow(
      /no author au_dddd4444, who would be the default author of /
    );
    // An author added later in the same batch is there by the time it is done.
    const later = apply(s, [
      { type: 'collection.update', collectionId: 'posts', defaultAuthorId: D },
      post('en_one', { authors: [{ authorId: D }] }),
      { type: 'author.create', authorId: D, name: 'Dee Lane' }
    ]);
    expect(entry(later, 'en_one').authors).toEqual([{ authorId: D }]);
  });
});

describe('removing an author a post or a collection names', () => {
  /** Ana credits a published post and a draft, and is the blog's default. */
  const credited = () =>
    apply(site(), [
      post('en_live', { draft: false, authors: [{ authorId: A }, { credit: 'Guest Writer' }] }),
      post('en_draft', { authors: [{ authorId: A }] }),
      { type: 'collection.update', collectionId: 'posts', defaultAuthorId: A }
    ]);

  it('is refused while anything still names them, drafts and the collection’s default included, saying where', () => {
    const s = credited();
    const remove: EditOperation = { type: 'author.remove', authorId: A };
    expect(() => apply(s, [remove])).toThrow(
      new RegExp(
        `Ana Ruiz is still credited by “Post en_live” and “Post en_draft” and the default author of ${s.collections.posts.settings.name}\\. Credit those to someone else in the same change, then remove the author\\.$`
      )
    );
    // Moving the posts alone is not enough while the collection still gives new posts the author.
    expect(() =>
      apply(s, [remove, update('en_live', { authors: [{ credit: 'Ana Ruiz' }] }), update('en_draft', { authors: [{ authorId: B }] })])
    ).toThrow(/Ana Ruiz is still the default author of /);
    // Nothing of a refused batch is applied.
    expect(s.authors?.authors[A]?.name).toBe('Ana Ruiz');
  });

  it('goes through when the same batch credits their posts elsewhere, before or after the removal', () => {
    const s = credited();
    const reassign: EditOperation[] = [
      update('en_live', { authors: [{ credit: 'Ana Ruiz' }, { credit: 'Guest Writer' }] }),
      update('en_draft', { authors: [{ authorId: B }] }),
      { type: 'collection.update', collectionId: 'posts', defaultAuthorId: null }
    ];
    for (const ops of [
      [{ type: 'author.remove', authorId: A } as EditOperation, ...reassign],
      [...reassign, { type: 'author.remove', authorId: A } as EditOperation]
    ]) {
      const done = apply(s, ops);
      expect(done.authors?.authors[A]).toBeUndefined();
      expect(entry(done, 'en_live').authors).toEqual([{ credit: 'Ana Ruiz' }, { credit: 'Guest Writer' }]);
      expect(entry(done, 'en_draft').authors).toEqual([{ authorId: B }]);
      expect(done.collections.posts.settings.defaultAuthorId).toBeUndefined();
    }
  });

  it('is named by Project health when a hand edit leaves a post or a default naming an author who is not there', () => {
    const s = credited();
    const edited = structuredClone(s);
    delete edited.authors!.authors[A];
    const found = validateState(edited).filter((d) => d.code === 'AUTHOR_MISSING');
    expect(found.map((d) => [d.owner, d.site])).toEqual([
      [{ kind: 'collection', id: 'posts' }, `defaultAuthorId:${A}`],
      [{ kind: 'entry', id: 'en_live' }, `authors:${A}`],
      [{ kind: 'entry', id: 'en_draft' }, `authors:${A}`]
    ]);
    // An edit that leaves what the hand edit did as it was is not refused for it.
    expect(entry(apply(edited, [update('en_live', { title: 'Still here' })]), 'en_live').title).toBe('Still here');
    // A damaged list of credits is named too.
    const damaged = structuredClone(s);
    damaged.collections.posts.entries.en_live.authors = [{ credit: '' }];
    expect(validateState(damaged).find((d) => d.code === 'ENTRY_AUTHORS_INVALID')).toMatchObject({
      owner: { kind: 'entry', id: 'en_live' }
    });
  });
});

describe('an entry’s byline', () => {
  it('reads each credit in order, an author by their name now, joined with commas, and is empty for none', () => {
    const s = apply(site(), [
      post('en_one', { authors: [{ authorId: B }, { credit: 'the Harbour Trust' }, { authorId: A }] }),
      post('en_solo', { authors: [{ authorId: A }] }),
      post('en_none', { authors: null })
    ]);
    expect(entryByline(s, entry(s, 'en_one'))).toBe('Ben Ong, the Harbour Trust, Ana Ruiz');
    expect(entryByline(s, entry(s, 'en_solo'))).toBe('Ana Ruiz');
    expect(entryByline(s, entry(s, 'en_none'))).toBe('');
    const renamed = apply(s, [{ type: 'author.update', authorId: A, name: 'Ana Ruiz-Bell' }]);
    expect(entryByline(renamed, entry(renamed, 'en_one'))).toBe('Ben Ong, the Harbour Trust, Ana Ruiz-Bell');
    // A layout's `{ $entry: 'author' }` reads it, '' for none, so a byline shown `when` it has words goes away.
    const read = (id: string) =>
      entryFieldValue({ state: renamed, collection: renamed.collections.posts, entry: entry(renamed, id), neighbours: {} }, 'author');
    expect(read('en_one')).toBe('Ben Ong, the Harbour Trust, Ana Ruiz-Bell');
    expect(read('en_none')).toBe('');
  });

  it('is what the feed, the page’s search metadata and the Markdown copy say', () => {
    let s = apply(site(), [post('en_one', { draft: false, authors: [{ authorId: A }, { credit: 'Guest Writer' }] })]);
    s = apply(s, [{ type: 'site.update', baseUrl: 'https://harbour.example' }]);
    expect(generateRssFeed(s)).toContain('<dc:creator>Ana Ruiz, Guest Writer</dc:creator>');
    expect(entryMetadata(s, 'posts', 'en_one')?.author).toBe('Ana Ruiz, Guest Writer');
    expect(entryMarkdown(s, 'posts', 'en_one')?.text).toContain('author: "Ana Ruiz, Guest Writer"');
  });

  it('is written as one name from a single line, and read back as one only when it is one name written out', () => {
    expect(writtenCredits('  Smith,   Jane \n')).toEqual([{ credit: 'Smith, Jane' }]);
    expect(writtenCredits('')).toBeNull();
    expect(writtenCredits(null)).toBeNull();
    expect(writtenCredits('x'.repeat(90))![0]).toEqual({ credit: 'x'.repeat(80) });
    expect(soleWrittenCredit({})).toBe('');
    expect(soleWrittenCredit({ authors: [{ credit: 'Ana' }] })).toBe('Ana');
    expect(soleWrittenCredit({ authors: [{ authorId: A }] })).toBeNull();
    expect(soleWrittenCredit({ authors: [{ credit: 'Ana' }, { credit: 'Ben' }] })).toBeNull();
  });
});

describe('a live session’s guests', () => {
  /** A draft crediting Ana then a guest writer, a published post crediting Ben, and Cy the blog's default. */
  const shared = () =>
    apply(site(), [
      post('en_draft', { authors: [{ authorId: A }, { credit: 'Guest Writer' }] }),
      post('en_live', { draft: false, authors: [{ authorId: B }] }),
      { type: 'collection.update', collectionId: 'posts', defaultAuthorId: C }
    ]);
  const guest = (s: ProjectState, ops: EditOperation[]) => guestEditProblem(s, apply(s, ops, { guest: true }));

  it('write the names a draft writes out, around the directory’s authors it credits', () => {
    const s = shared();
    expect(guest(s, [update('en_draft', { authors: [{ authorId: A }, { credit: 'Guest Writers Inc.' }] })])).toBeNull();
    expect(guest(s, [update('en_draft', { authors: [{ credit: 'Intro by Sam' }, { authorId: A }] })])).toBeNull();
    // A new draft of theirs takes no default author, and may name people written out.
    expect(guest(s, [post('en_fresh01', { authors: [{ credit: 'Sam' }] })])).toBeNull();
    expect(guest(s, [post('en_fresh02')])).toBeNull();
    for (const role of ['collaborator', 'copy-editor'] as const)
      expect(
        checkEditBatch(role, { operations: [update('en_draft', { authors: [{ authorId: A }, { credit: 'Sam' }] })] }),
        role
      ).toMatchObject({
        ok: true
      });
  });

  it('never add, take away or reorder the directory’s authors an entry credits, nor give a new one any', () => {
    const s = shared();
    const host = /Only the host can credit an author/;
    expect(guest(s, [update('en_draft', { authors: [{ authorId: A }, { authorId: B }, { credit: 'Guest Writer' }] })])).toMatch(host);
    expect(guest(s, [update('en_draft', { authors: [{ credit: 'Guest Writer' }] })])).toMatch(host);
    expect(guest(s, [update('en_draft', { authors: [{ authorId: B }, { credit: 'Guest Writer' }] })])).toMatch(host);
    expect(guest(s, [update('en_draft', { authors: null })])).toMatch(host);
    const two = apply(s, [update('en_draft', { authors: [{ authorId: A }, { authorId: B }] })]);
    expect(guest(two, [update('en_draft', { authors: [{ authorId: B }, { authorId: A }] })])).toMatch(host);
    // A new draft naming one, the collection's default included, is refused before it runs, and by the host's check.
    expect(guest(s, [post('en_fresh01', { authors: [{ authorId: C }] })])).toMatch(host);
    const draft = (authors: unknown): EditOperation =>
      ({ type: 'entry.create', collectionId: 'posts', entryId: 'en_fresh01', title: 'Fresh', draft: true, authors }) as EditOperation;
    for (const role of ['collaborator', 'copy-editor'] as const) {
      expect(checkEditBatch(role, { operations: [draft([{ credit: 'Sam' }, { authorId: C }])] }), role).toMatchObject({
        ok: false,
        error: { code: 'PERMISSION_DENIED', operationIndex: 0, message: expect.stringMatching(host) }
      });
      expect(checkEditBatch(role, { operations: [draft([{ credit: 'Sam' }])] }), role).toMatchObject({ ok: true });
    }
    // And a published post's byline is the host's, as the rest of it is (#4323).
    expect(guest(s, [update('en_live', { authors: [{ authorId: B }, { credit: 'Sam' }] })])).toMatch(
      /Only the host can change a published entry/
    );
  });

  it('are given each author’s public fields, never where an import found them', () => {
    const s = apply(shared(), [
      { type: 'author.update', authorId: A, role: 'Editor', imported: { kind: 'wordpress', site: 'https://old.example', authorId: '7' } }
    ]);
    const snap = liveSnapshot(
      { state: s, revision: 1, readOnly: false, aiBusy: false, runtime: 'starting', copyEditable: {}, shipped: {}, diagnostics: [] },
      []
    );
    expect(snap.state.authors?.authors[A]).toEqual({ id: A, name: 'Ana Ruiz', slug: 'ana-ruiz', role: 'Editor', retired: false });
    expect(JSON.stringify(snap.state)).not.toContain('old.example');
    expect(snap.state.authors?.authors[C]).toEqual({ id: C, name: 'Cy Park', slug: 'cy-park', avatar: 'a_cy', retired: false });
  });
});

describe('the published site’s authors', () => {
  /** Ana credits a published post, Ben only a draft, Cy is only the blog's default. */
  const credited = () =>
    apply(site(), [
      post('en_live', { draft: false, authors: [{ authorId: A }, { credit: 'Guest Writer' }] }),
      post('en_draft', { authors: [{ authorId: B }] }),
      { type: 'collection.update', collectionId: 'posts', defaultAuthorId: C }
    ]);

  it('are the authors its published posts credit: none a draft or a collection’s default alone names', () => {
    const s = credited();
    const published = publicationState(s);
    expect(Object.keys(published.authors?.authors ?? {})).toEqual([A]);
    expect(published.collections.posts.settings.defaultAuthorId).toBeUndefined();
    // No published post credits anyone: no directory at all.
    const none = publicationState(apply(s, [update('en_live', { authors: [{ credit: 'Guest Writer' }] })]));
    expect(none.authors).toBeUndefined();
    // Published, the draft brings Ben with it.
    expect(Object.keys(publicationState(apply(s, [update('en_draft', { draft: false })])).authors!.authors).sort()).toEqual([A, B]);
  });

  it('count as a change to the website when an author a published post credits is renamed, and the default never does', () => {
    const s = credited();
    const print = websitePrint(s);
    expect(websitePrint(apply(s, [{ type: 'author.update', authorId: A, name: 'Ana Ruiz-Bell' }]))['entry:en_live']).not.toEqual(
      print['entry:en_live']
    );
    expect(websitePrint(apply(s, [{ type: 'collection.update', collectionId: 'posts', defaultAuthorId: B }]))['collection:posts']).toEqual(
      print['collection:posts']
    );
  });

  it('are none of a fresh site’s: its posts keep the names they wrote out, credited to no author or default', () => {
    const copy = structuredClone(credited());
    expect(startFreshSite(copy, 'Second Client')).toBeNull();
    expect(copy.authors).toBeUndefined();
    expect(copy.collections.posts.settings.defaultAuthorId).toBeUndefined();
    expect(copy.collections.posts.entries.en_live.authors).toEqual([{ credit: 'Guest Writer' }]);
    expect(copy.collections.posts.entries.en_draft.authors).toBeUndefined();
    expect(validateState(copy).filter((d) => d.code === 'AUTHOR_MISSING')).toEqual([]);
  });
});
