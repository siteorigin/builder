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
import { ENTRY_AUTHORS } from '@shared/author-schemas';
import { entryByline, entryCreditsProblem, soleWrittenCredit, writtenCredits } from '@shared/authors';
import { csvText } from '@shared/csv';
import { readCsvTable } from '@shared/record-table';
import { entryFieldValue } from '@shared/entry-fields';
import { checkEditBatch } from '@shared/live/capabilities';
import { liveSnapshot } from '@shared/live/snapshot';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { validateState } from '@pipeline/validate';
import { guestEditProblem } from '@engine/guest-edits';
import { startFreshSite } from '@engine/fresh-site';
import { creditedAuthorsOnly, publishedState } from '@engine/published-state';
import { assetUsages } from '@engine/apply-helpers';
import { collectionSheet, planRecordImport, suggestMapping } from '@pipeline/record-import';
import { buildKit } from '@pipeline/site-kits';
import { getTheme } from '@catalogue/index';
import { generateRssFeed, xmlText } from '@generator/rss';
import { entryMetadata } from '@generator/seo-metadata';
import { entryMarkdown, yamlString } from '@generator/entry-markdown';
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
    // An operation carries them as given; the old free-text field is no part of one now.
    const valid = (op: EditOperation) => {
      const r = validateOperation(op);
      return r.ok ? (r.op as Record<string, unknown>) : r.message;
    };
    expect(valid(post('en_onex', { authors: [{ authorId: A }, { credit: 'Ana' }] }))).toMatchObject({
      authors: [{ authorId: A }, { credit: 'Ana' }]
    });
    expect(valid(update('en_one', { authors: [{ credit: 'Ana' }] }))).toMatchObject({ authors: [{ credit: 'Ana' }] });
    expect(valid(update('en_one', { authors: null }))).toMatchObject({ authors: null });
    expect(valid(update('en_one', { authors: [{ credit: 'Ana' }, { credit: 'ana' }] }))).toMatch(/twice/);
    expect(valid(update('en_one', { title: 'T', author: 'Ana' }))).not.toHaveProperty('author');
  });

  it('are stored in their order, trimmed, replaced whole, and taken away with null', () => {
    const s = apply(site(), [post('en_one', { authors: [{ credit: '  Guest Writer ' }, { authorId: B }, { authorId: A }] })]);
    expect(entry(s, 'en_one').authors).toEqual([{ credit: 'Guest Writer' }, { authorId: B }, { authorId: A }]);
    expect(entry(apply(s, [update('en_one', { authors: [{ authorId: A }, { credit: ' Intro by Sam  ' }] })]), 'en_one').authors).toEqual([
      { authorId: A },
      { credit: 'Intro by Sam' }
    ]);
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

  it('credit no new post to a default author who has retired, while the posts already crediting them keep it (#4331)', () => {
    const s = apply(site(), [{ type: 'collection.update', collectionId: 'posts', defaultAuthorId: C }, post('en_before')]);
    expect(entry(s, 'en_before').authors).toEqual([{ authorId: C }]);
    const retired = apply(s, [{ type: 'author.update', authorId: C, retired: true }]);
    expect(entry(apply(retired, [post('en_after')]), 'en_after').authors).toBeUndefined();
    expect(entry(retired, 'en_before').authors).toEqual([{ authorId: C }]);
    // Back from retirement, new posts are theirs again.
    const back = apply(retired, [{ type: 'author.update', authorId: C, retired: false }]);
    expect(entry(apply(back, [post('en_again')]), 'en_again').authors).toEqual([{ authorId: C }]);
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
      post('en_live', { draft: false, authors: [{ credit: 'Guest Writer' }, { authorId: A }] }),
      post('en_draft', { authors: [{ authorId: A }] }),
      { type: 'collection.update', collectionId: 'posts', defaultAuthorId: A }
    ]);

  it('is refused while anything still names them, drafts and the collection’s default included, saying where', () => {
    const s = credited();
    const was = structuredClone(s);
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
    expect(s).toEqual(was);
  });

  it('goes through when the same batch credits their posts elsewhere, before or after the removal', () => {
    const s = credited();
    const reassign: EditOperation[] = [
      update('en_live', { authors: [{ credit: 'Guest Writer' }, { credit: 'Ana Ruiz' }] }),
      update('en_draft', { authors: [{ authorId: B }] }),
      { type: 'collection.update', collectionId: 'posts', defaultAuthorId: null }
    ];
    for (const ops of [
      [{ type: 'author.remove', authorId: A } as EditOperation, ...reassign],
      [...reassign, { type: 'author.remove', authorId: A } as EditOperation]
    ]) {
      const done = apply(s, ops);
      expect(done.authors?.authors[A]).toBeUndefined();
      expect(entry(done, 'en_live').authors).toEqual([{ credit: 'Guest Writer' }, { credit: 'Ana Ruiz' }]);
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
    // An edit that leaves what the hand edit did as it was is not refused for it; one naming the missing author anew is.
    expect(entry(apply(edited, [update('en_live', { title: 'Still here' })]), 'en_live').title).toBe('Still here');
    expect(() => apply(edited, [post('en_newer', { authors: [{ authorId: A }] })])).toThrow(
      /no author au_aaaa1111, who would be credited by “Post en_newer”/
    );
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
    // An author missing from the directory (a hand edit) is left out, leaving no empty name between commas.
    const lost = structuredClone(renamed);
    delete lost.authors!.authors[B];
    expect(entryByline(lost, entry(lost, 'en_one'))).toBe('the Harbour Trust, Ana Ruiz-Bell');
  });

  it('is what the feed, the page’s search metadata and the Markdown copy say, each escaped as it writes text', () => {
    let s = apply(site(), [post('en_one', { draft: false, authors: [{ authorId: A }, { credit: 'Bell & "Co" <Studio>' }] })]);
    s = apply(s, [{ type: 'site.update', baseUrl: 'https://harbour.example' }]);
    const byline = 'Ana Ruiz, Bell & "Co" <Studio>';
    // The feed names each credit in a creator of its own, in order (#4338).
    expect(generateRssFeed(s)).toContain(
      `<dc:creator>Ana Ruiz</dc:creator>\n\t\t\t<dc:creator>${xmlText('Bell & "Co" <Studio>')}</dc:creator>`
    );
    expect(generateRssFeed(s)).not.toContain('<Studio>');
    expect(entryMetadata(s, 'posts', 'en_one')?.author).toBe(byline);
    // The Markdown copy lists each name, and says apart which is the site's author (#4334).
    expect(entryMarkdown(s, 'posts', 'en_one')?.text).toContain(
      `authors:\n  - "Ana Ruiz"\n  - ${yamlString('Bell & "Co" <Studio>')}\nsiteorigin_author_profiles:\n  - "1 ${A} Ana Ruiz"\n`
    );
  });

  it('is written as one name from a single line, and read back as one only when it is one name written out', () => {
    expect(writtenCredits('  Smith,   Jane \n')).toEqual([{ credit: 'Smith, Jane' }]);
    expect(writtenCredits('')).toBeNull();
    expect(writtenCredits(null)).toBeNull();
    expect(writtenCredits('Smith,\nJane')).toEqual([{ credit: 'Smith, Jane' }]);
    expect(writtenCredits('x'.repeat(90))![0]).toEqual({ credit: 'x'.repeat(80) });
    // Cut at a whole character: an emoji the limit would split goes whole.
    expect(writtenCredits(`${'x'.repeat(79)}😀 and more`)).toEqual([{ credit: 'x'.repeat(79) }]);
    expect(writtenCredits(`${'x'.repeat(78)}😀`)).toEqual([{ credit: `${'x'.repeat(78)}😀` }]);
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
      ).toMatchObject({ ok: true, value: { operations: [{ authors: [{ authorId: A }, { credit: 'Sam' }] }] } });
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
      expect(checkEditBatch(role, { operations: [draft([{ authorId: C }, { credit: 'Sam' }])] }), role).toMatchObject({
        ok: false,
        error: { code: 'PERMISSION_DENIED', operationIndex: 0 }
      });
      expect(checkEditBatch(role, { operations: [draft([{ credit: 'Sam' }])] }), role).toMatchObject({
        ok: true,
        value: { operations: [{ authors: [{ credit: 'Sam' }] }] }
      });
    }
    // And a published post's byline is the host's, as the rest of it is (#4323).
    expect(guest(s, [update('en_live', { authors: [{ authorId: B }, { credit: 'Sam' }] })])).toMatch(
      /Only the host can change a published entry/
    );
  });

  it('are given each author’s public fields, never where an import found them', () => {
    const s = apply(shared(), [
      {
        type: 'author.update',
        authorId: A,
        role: 'Editor',
        bio: 'Writes about glaze.',
        url: 'https://ana.example/',
        sameAs: ['https://social.example/@ana'],
        imported: { kind: 'wordpress', site: 'https://old.example', authorId: '7' }
      }
    ]);
    const snap = liveSnapshot(
      { state: s, revision: 1, readOnly: false, aiBusy: false, runtime: 'starting', copyEditable: {}, shipped: {}, diagnostics: [] },
      []
    );
    expect(snap.state.authors?.authors[A]).toEqual({
      id: A,
      name: 'Ana Ruiz',
      slug: 'ana-ruiz',
      role: 'Editor',
      bio: 'Writes about glaze.',
      url: 'https://ana.example/',
      sameAs: ['https://social.example/@ana'],
      retired: false
    });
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
    expect(published.authors?.authors[A]).toEqual(s.authors?.authors[A]);
    expect(published.collections.posts.settings.defaultAuthorId).toBeUndefined();
    expect(published.collections.posts.entries.en_live.authors).toEqual([{ authorId: A }, { credit: 'Guest Writer' }]);
    // A full export holds back the portrait only Cy, the default, shows, as it does a draft's pictures: by the published
    // state with the directory its entries credit. The published state itself keeps the whole directory and every
    // default, so a site without drafts stays itself for everything that reads it (its exports' fast paths, caches).
    const live = creditedAuthorsOnly(publishedState(s));
    expect(Object.keys(live.authors!.authors)).toEqual([A]);
    expect(assetUsages(s).a_cy).toBe(1);
    expect(assetUsages(live).a_cy ?? 0).toBe(0);
    const plain = apply(createStarterState('business', 'Plain', false), [
      { type: 'author.create', authorId: A, name: 'Ana Ruiz' },
      { type: 'collection.create', collectionId: 'posts' },
      { type: 'collection.update', collectionId: 'posts', defaultAuthorId: A }
    ]);
    expect(publishedState(plain)).toBe(plain);
    expect(creditedAuthorsOnly(publishedState(plain)).authors).toBeUndefined();
    const all = apply(plain, [post('en_a', { draft: false, authors: [{ authorId: A }] })]);
    expect(creditedAuthorsOnly(publishedState(all))).toBe(all);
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
    expect(websitePrint(apply(s, [update('en_live', { title: 'Retitled' })]))['entry:en_live']).not.toEqual(print['entry:en_live']);
    // So is their bio, which their archive shows (#6977), though what an import keeps of them is not.
    const told = apply(s, [{ type: 'author.update', authorId: A, bio: 'Fires the kiln on Fridays.' }]);
    expect(websitePrint(told)['entry:en_live']).not.toEqual(print['entry:en_live']);
    expect(websitePrint(apply(s, [{ type: 'author.update', authorId: A, retired: true }]))).toEqual(print);
    // Nor does anything of an author no published post credits, nor who new posts are credited to.
    expect(websitePrint(apply(s, [{ type: 'author.update', authorId: C, name: 'Cy Park-Lee' }]))).toEqual(print);
    expect(websitePrint(apply(s, [{ type: 'collection.update', collectionId: 'posts', defaultAuthorId: B }]))).toEqual(print);
  });

  it('are none of a fresh site’s: its posts keep the names they wrote out, credited to no author or default', () => {
    const copy = structuredClone(
      apply(credited(), [update('en_live', { authors: [{ authorId: A }, { credit: 'Guest Writer' }, { authorId: B }] })])
    );
    expect(startFreshSite(copy, 'Second Client')).toBeNull();
    expect(copy.authors).toBeUndefined();
    expect(copy.collections.posts.settings.defaultAuthorId).toBeUndefined();
    expect(copy.collections.posts.entries.en_live.authors).toEqual([{ credit: 'Guest Writer' }]);
    expect(copy.collections.posts.entries.en_draft.authors).toBeUndefined();
    expect(validateState(copy).filter((d) => d.code === 'AUTHOR_MISSING')).toEqual([]);
  });
});

describe('a spreadsheet of a collection’s records', () => {
  /** Talks, a collection of records: a name written with two spaces, one crediting Ana and a long name, and none; Cy the default. */
  const talks = () => {
    const talk = (entryId: string, slug: string, authors: unknown): EditOperation =>
      ({ type: 'entry.create', collectionId: 'talks', entryId, title: `Talk ${slug}`, slug, authors }) as EditOperation;
    return apply(site(), [
      { type: 'collection.create', collectionId: 'talks', name: 'Talks', kind: 'structured', hasBody: false },
      talk('en_spaced', 'spaced', [{ credit: 'Ana  Ruiz' }]),
      talk('en_mixed', 'mixed', [{ authorId: A }, { credit: 'x'.repeat(80) }]),
      talk('en_unsigned', 'unsigned', null),
      { type: 'collection.update', collectionId: 'talks', defaultAuthorId: C }
    ]);
  };
  const plan = (s: ProjectState, rows: string[][]) => {
    const table = readCsvTable('talks.csv', csvText(rows));
    return planRecordImport(s, 'talks', table, suggestMapping(s.collections.talks, table.columns), 'update');
  };
  const authorColumn = (rows: string[][]) => rows[0].indexOf('author');

  it('reads back its own export as no change to anyone’s byline, however long or credited (#4334)', () => {
    const s = talks();
    const sheet = collectionSheet(s, 'talks');
    // Each credit in order between semicolons, an author as @ and their ID (the cell guarded as text), a name as written.
    expect(sheet.slice(1).map((r) => r[authorColumn(sheet)])).toEqual(
      expect.arrayContaining(['Ana  Ruiz', `'@${A}; ${'x'.repeat(80)}`, ''])
    );
    const p = plan(s, sheet);
    expect(p.problems).toEqual([]);
    expect(p.records.filter((r) => 'authors' in r.op)).toEqual([]);
    // Into the same collection emptied, every byline comes back as it was, in its order.
    const empty = structuredClone(s);
    empty.collections.talks.entries = {};
    delete empty.collections.talks.settings.entryOrder;
    const made = applyOperations(
      empty,
      plan(empty, sheet).records.map((r) => r.op)
    ).state;
    const bySlug = (state: ProjectState, slug: string) => Object.values(state.collections.talks.entries).find((e) => e.slug === slug)!;
    for (const slug of ['spaced', 'mixed', 'unsigned']) expect(bySlug(made, slug).authors, slug).toEqual(bySlug(s, slug).authors);
    // A name changed in its cell is written as that name.
    const col = authorColumn(sheet);
    const row = sheet.findIndex((r) => r.includes('spaced'));
    const renamed = plan(
      s,
      sheet.map((r, i) => (i === row ? r.map((c, j) => (j === col ? 'Ana Ruiz-Bell' : c)) : r))
    );
    expect(renamed.records.flatMap((r) => ('authors' in r.op ? [r.op] : []))).toMatchObject([
      { entryId: 'en_spaced', authors: [{ credit: 'Ana Ruiz-Bell' }] }
    ]);
  });

  it('reorders, clears and credits the site’s authors as a cell says, never adding one (#4334)', () => {
    const s = talks();
    const sheet = collectionSheet(s, 'talks');
    const col = authorColumn(sheet);
    const row = sheet.findIndex((r) => r.includes('mixed'));
    const withCell = (cell: string) =>
      plan(
        s,
        sheet.map((r, i) => (i === row ? r.map((c, j) => (j === col ? cell : c)) : r))
      );
    const credits = (cell: string) => {
      const p = withCell(cell);
      expect(p.problems, cell).toEqual([]);
      return p.records.find((r) => r.op.type === 'entry.update' && 'authors' in r.op && r.op.entryId === 'en_mixed')?.op;
    };
    const long = 'x'.repeat(80);
    expect(credits(`${long}; @${A}`)).toMatchObject({ authors: [{ credit: long }, { authorId: A }] });
    // Blank clears the byline; an author typed by their slug, in any case, is that author.
    expect(credits('')).toMatchObject({ authors: null });
    expect(credits('@Ben-Ong;  Smith, Jane ; @ana-ruiz')).toMatchObject({
      authors: [{ authorId: B }, { credit: 'Smith, Jane' }, { authorId: A }]
    });
    // A name that starts with @, or holds a semicolon or quotes, is written in double quotes and read back whole.
    expect(credits('"@nobody"; "Bell; ""Co"""; \'Tis')).toMatchObject({
      authors: [{ credit: '@nobody' }, { credit: 'Bell; "Co"' }, { credit: "'Tis" }]
    });
    const back = structuredClone(s);
    back.collections.talks.entries.en_mixed.authors = [{ credit: '@nobody' }, { credit: 'Bell; "Co"' }, { credit: "''=1" }];
    const exported = collectionSheet(back, 'talks');
    expect(exported[row][col]).toBe('"@nobody"; "Bell; ""Co"""; "\'\'=1"');
    expect(plan(back, exported).records.filter((r) => 'authors' in r.op)).toEqual([]);
    // An author the directory lacks, a credit twice and more than an entry takes are each refused, by row and column.
    const said = (cell: string) => withCell(cell).problems.join(' ');
    expect(said('@nobody')).toMatch(/Row \d+, author: the site’s author directory has no author with the slug “nobody”/);
    expect(said('@au_zzzz9999')).toMatch(/has no author au_zzzz9999/);
    expect(said(`@${A}; @ana-ruiz`)).toMatch(/credits au_aaaa1111 twice/);
    expect(said('Ana; ana')).toMatch(/credits “ana” twice/);
    // A quote left open, or a cell of semicolons alone, is refused rather than read as other names, or as no one.
    expect(said('"Bell; Co')).toMatch(/in “"Bell”, a name in double quotes needs its closing quote/);
    expect(said('"Bell" Co; Ana')).toMatch(/needs its closing quote/);
    expect(said(' ; ;')).toMatch(/names no one between its semicolons: leave the cell blank/);
    // An author the directory has lost (a hand edit) reads back as the entry credits them, and nowhere else.
    const lost = structuredClone(s);
    delete lost.authors!.authors[A];
    const unchanged = plan(lost, collectionSheet(lost, 'talks'));
    expect(unchanged.problems).toEqual([]);
    expect(unchanged.records.filter((r) => 'authors' in r.op)).toEqual([]);
    const elsewhere = sheet.map((r) => (r.includes('spaced') ? r.map((c, j) => (j === col ? `'@${A}` : c)) : r));
    expect(plan(lost, elsewhere).problems.join(' ')).toMatch(/has no author au_aaaa1111/);
    expect(said(Array.from({ length: 17 }, (_, i) => `Writer ${i}`).join('; '))).toMatch(/at most 16 authors/);
    // A new record with no author is credited to no one, never to the collection's default.
    const fresh = [sheet[0], sheet[0].map((h) => (h === 'title' ? 'Fresh record' : h === 'slug' ? 'fresh-record' : ''))];
    const made = plan(s, fresh);
    expect(made.problems).toEqual([]);
    const after = applyOperations(
      s,
      made.records.map((r) => r.op)
    ).state;
    const created = Object.values(after.collections.talks.entries).find((e) => e.slug === 'fresh-record')!;
    expect(created).toBeDefined();
    expect(created.authors).toBeUndefined();
    // Without the column, no byline changes.
    const noAuthor = sheet.map((r) => r.filter((_, j) => j !== col));
    expect(plan(s, noAuthor).records.filter((r) => 'authors' in r.op && r.op.type === 'entry.update')).toEqual([]);
  });
});

describe('a starter’s site kit', () => {
  it('stops before making a site whose collection defaults to an author it does not have', () => {
    const pack = getTheme('foundation');
    const kit = pack.siteKits!.find((k) => k.collections?.length)!;
    const named = {
      ...kit,
      collections: kit.collections!.map((c, i) =>
        i === 0
          ? {
              ...c,
              settings: { ...c.settings, defaultAuthorId: 'au_missing0' },
              // The kit's own posts credit people by name, so one is credited to the missing author here.
              entries: c.entries.map((e, j) => (j === 0 ? { ...e, authors: [{ authorId: 'au_missing0' }] } : e))
            }
          : c
      )
    };
    expect(() =>
      buildKit(createStarterState('blank', 'Harbour', false), pack, named, { siteName: 'Harbour', withSampleImages: false })
    ).toThrow(/no author au_missing0, who would be credited by “[^”]+”.* and the default author of /);
    // The kit as it ships names none.
    expect(() =>
      buildKit(createStarterState('blank', 'Harbour', false), pack, kit, { siteName: 'Harbour', withSampleImages: false })
    ).not.toThrow();
  });
});
