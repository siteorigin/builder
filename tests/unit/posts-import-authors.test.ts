/**
 * WordPress authors as profiles of the site's directory (#4339): each user of the old site credited by their profile,
 * known by the site and their user ID import after import, and their old archive's address sent to their archive here.
 */
import { afterAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { EditOperation } from '@shared/ops';
import { validateOperation } from '@shared/ops';
import type { LinkValue, ProjectState, RichText } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { entryByline } from '@shared/authors';
import { resolveRedirects } from '@shared/redirects';
import { resolveLink } from '../../src/generator/index';
import { readWordPress } from '../../src/main/posts-import/wxr';
import { planOperations, planPostImport, selectPlan, type PostImportPlan } from '../../src/main/posts-import/plan';
import { postImportPreview } from '../../src/main/posts-import/preview';
import { wordpressAuthorName } from '../../src/main/posts-import/wordpress-site';
import type { ParsedSource } from '../../src/main/posts-import/source';

const scratch = mkdtempSync(join(tmpdir(), 'posts-import-authors-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const site = (): ProjectState => createStarterState('business', 'Riverside Bakery', false);
const pages = (s: ProjectState) => Object.fromEntries(Object.values(s.pages).map((p) => [p.id, { id: p.id, route: p.route }]));

/** A WordPress export of `home` with these authors and posts. */
function exportOf(home: string, authors: string[], posts: string[]): string {
  const dir = mkdtempSync(join(scratch, 'wxr-'));
  writeFileSync(
    join(dir, 'export.xml'),
    `<?xml version="1.0"?><rss xmlns:wp="w" xmlns:content="c" xmlns:dc="d" xmlns:excerpt="e"><channel><link>${home}</link><wp:wxr_version>1.2</wp:wxr_version>${authors.join('')}${posts.join('')}</channel></rss>`
  );
  return join(dir, 'export.xml');
}
const author = (id: string, login: string, name: string) =>
  `<wp:author>${id ? `<wp:author_id>${id}</wp:author_id>` : ''}<wp:author_login><![CDATA[${login}]]></wp:author_login><wp:author_display_name><![CDATA[${name}]]></wp:author_display_name></wp:author>`;
const post = (
  id: number,
  title: string,
  creator: string,
  { status = 'publish', body = '<p>Text.</p>', home = 'https://old.example', meta = '' } = {}
) =>
  `<item><title><![CDATA[${title}]]></title><link>${home}/2020/${id}/</link><dc:creator><![CDATA[${creator}]]></dc:creator><content:encoded><![CDATA[${body}]]></content:encoded><wp:post_id>${id}</wp:post_id><wp:post_type>post</wp:post_type><wp:status>${status}</wp:status><wp:post_date>2020-01-0${id} 00:00:00</wp:post_date><wp:post_name>post-${id}</wp:post_name>${meta}</item>`;
const meta = (key: string, value: string) =>
  `<wp:postmeta><wp:meta_key><![CDATA[${key}]]></wp:meta_key><wp:meta_value><![CDATA[${value}]]></wp:meta_value></wp:postmeta>`;

/** The operations a plan makes, checked as the session checks them, applied to `state`. */
function commit(state: ProjectState, plan: PostImportPlan): { ops: EditOperation[]; after: ProjectState } {
  expect(plan.problems).toEqual([]);
  const ops = planOperations(plan, new Map(), []).map((op) => {
    const v = validateOperation(op);
    expect(v).toMatchObject({ ok: true });
    return (v as { op: EditOperation }).op;
  });
  return { ops, after: applyOperations(state, ops).state };
}
const read = async (state: ProjectState, file: string): Promise<ParsedSource> => readWordPress(file, pages(state));
const entries = (s: ProjectState, collectionId = 'posts') => Object.values(s.collections[collectionId].entries);
const profiles = (s: ProjectState) => Object.values(s.authors?.authors ?? {});
const sentTo = (s: ProjectState) =>
  Object.fromEntries((s.site.redirects ?? []).flatMap((r) => ('to' in r && typeof r.to === 'string' ? [[r.from, r.to]] : [])));
const links = (body: RichText): LinkValue[] =>
  body.flatMap((b) => ('spans' in b ? b.spans.flatMap((sp) => (sp.link ? [sp.link] : [])) : []));

const AUTHORS = [
  author('1', 'jane', 'Jane Doe'),
  // Another writer of the same name.
  author('2', 'jdoe', 'Jane Doe'),
  // WordPress shows a user who signed up with an email address by it, unless they change it.
  author('3', 'ada@studio.example', 'ada@studio.example'),
  author('4', 'lee', 'Lee Quinn')
];
const POSTS = [
  post(1, 'First', 'jane', {
    body: '<p>By <a href="https://old.example/author/jane/">Jane</a> and <a href="https://old.example/author/lee/">Lee</a>.</p>'
  }),
  post(2, 'Second', 'jdoe'),
  post(3, 'Third', 'ada@studio.example'),
  post(4, 'Draft only', 'lee', { status: 'draft' })
];

describe('WordPress authors as profiles (#4339)', () => {
  it('makes one profile for each user, two of one name included, and never shows an email address as a name', async () => {
    const s = site();
    const plan = planPostImport(s, await read(s, exportOf('https://old.example', AUTHORS, POSTS)), '2026-12-08');
    const { ops, after } = commit(s, plan);
    // Each profile made before any post credited to it.
    const firstEntry = ops.findIndex((o) => o.type === 'entry.create');
    expect(ops.findLastIndex((o) => o.type === 'author.create')).toBeLessThan(firstEntry);
    const all = profiles(after);
    expect(all.map((a) => [a.name, a.slug, a.imported])).toEqual([
      ['Jane Doe', 'jane', { kind: 'wordpress', site: 'https://old.example', authorId: '1' }],
      ['Jane Doe', 'jdoe', { kind: 'wordpress', site: 'https://old.example', authorId: '2' }],
      ['Author 3', 'adastudio-example', { kind: 'wordpress', site: 'https://old.example', authorId: '3' }],
      ['Lee Quinn', 'lee', { kind: 'wordpress', site: 'https://old.example', authorId: '4' }]
    ]);
    // Each post credits its own writer's profile, the two Janes apart.
    const byTitle = Object.fromEntries(entries(after).map((e) => [e.title, e.authors]));
    const id = (n: string) => all.find((a) => a.imported?.authorId === n)!.id;
    expect(byTitle).toEqual({
      First: [{ authorId: id('1') }],
      Second: [{ authorId: id('2') }],
      Third: [{ authorId: id('3') }],
      'Draft only': [{ authorId: id('4') }]
    });
    expect(id('1')).not.toBe(id('2'));
    for (const e of entries(after)) expect(entryByline(after, e)).not.toContain('@');
    expect(postImportPreview('r', plan).authors).toEqual({ created: ['Jane Doe', 'Jane Doe', 'Author 3', 'Lee Quinn'], matched: 0 });
  });

  it('sends each old /author/<slug>/ address to the author’s archive, waiting while only a draft credits them', async () => {
    const s = site();
    const plan = planPostImport(s, await read(s, exportOf('https://old.example', AUTHORS, POSTS)), '2026-12-08');
    expect(plan.archiveRedirects.filter((r) => r.from.startsWith('/author/'))).toEqual([
      { from: '/author/jane/', to: '/blog/author/jane/' },
      { from: '/author/jdoe/', to: '/blog/author/jdoe/' },
      { from: '/author/adastudio-example/', to: '/blog/author/adastudio-example/' },
      { from: '/author/lee/', to: '/blog/author/lee/', pending: true }
    ]);
    const { after } = commit(s, plan);
    const { live, problems } = resolveRedirects(after, 'website');
    expect(live.filter((r) => r.from.startsWith('/author/')).map((r) => [r.from, r.to])).toEqual([
      ['/author/jane/', '/blog/author/jane/'],
      ['/author/jdoe/', '/blog/author/jdoe/'],
      ['/author/adastudio-example/', '/blog/author/adastudio-example/']
    ]);
    // Lee's archive is not there until a post crediting them is published: no fault.
    expect(problems.filter((p) => p.from === '/author/lee/')).toEqual([{ kind: 'pending', from: '/author/lee/', to: '/blog/author/lee/' }]);
    // Once it is, the address works.
    const draft = entries(after).find((e) => e.title === 'Draft only')!;
    const published = applyOperations(after, [
      { type: 'entry.update', collectionId: 'posts', entryId: draft.id, draft: false } as EditOperation
    ]).state;
    expect(resolveRedirects(published, 'website').live.find((r) => r.from === '/author/lee/')?.to).toBe('/blog/author/lee/');
  });

  it('links the text’s links to an old author archive to the author’s archive here, or the index while it waits', async () => {
    const s = site();
    const plan = planPostImport(s, await read(s, exportOf('https://old.example', AUTHORS, POSTS)), '2026-12-08');
    const { after } = commit(s, plan);
    const first = entries(after).find((e) => e.title === 'First')!;
    const jane = profiles(after).find((a) => a.slug === 'jane')!;
    expect(links(first.body)).toEqual([
      { type: 'collection', target: 'posts', authorId: jane.id },
      // Lee has no archive while only a draft credits them.
      { type: 'collection', target: 'posts' }
    ]);
    expect(resolveLink(links(first.body)[0], { state: after } as Parameters<typeof resolveLink>[1])?.href).toBe('/blog/author/jane/');
    // Neither stays among the old site's addresses.
    expect(plan.oldSiteLinks.filter((l) => l.url.includes('/author/'))).toEqual([]);
  });

  it('finds the same profiles importing the site again, keeping the names and slugs the owner gave them', async () => {
    const s = site();
    const file = exportOf('https://old.example', AUTHORS, POSTS);
    const { after: first } = commit(s, planPostImport(s, await read(s, file), '2026-12-08'));
    const jane = profiles(first).find((a) => a.slug === 'jane')!;
    const renamed = applyOperations(first, [
      { type: 'author.update', authorId: jane.id, name: 'Jane D. Doe', slug: 'jane-d' } as EditOperation
    ]).state;
    // An updated export with a new post by Jane.
    const again = exportOf('https://old.example', AUTHORS, [...POSTS, post(5, 'Fifth', 'jane')]);
    const plan = selectPlan(planPostImport(renamed, await read(renamed, again), '2026-12-08'), 'update');
    expect(plan.authors?.filter((a) => a.create)).toEqual([]);
    // Only Jane is credited anew: the posts already here keep the profiles they credit.
    expect(postImportPreview('r', planPostImport(renamed, await read(renamed, again), '2026-12-08')).authors).toEqual({
      created: [],
      matched: 1
    });
    const { ops, after } = commit(renamed, plan);
    expect(ops.filter((o) => o.type.startsWith('author.'))).toEqual([]);
    expect(after.authors).toEqual(renamed.authors);
    expect(entries(after).find((e) => e.title === 'Fifth')?.authors).toEqual([{ authorId: jane.id }]);
    // Her old address follows her new slug, as the rename left it: nothing new is kept, nothing is lost.
    expect(sentTo(after)['/author/jane/']).toBe('/blog/author/jane-d/');
    expect(plan.archiveRedirectsLost).toEqual([]);
    // Another site's user of the same ID is someone else.
    const other = exportOf(
      'https://elsewhere.example',
      [author('1', 'jane', 'Jane Doe')],
      [post(6, 'Elsewhere', 'jane', { home: 'https://elsewhere.example' })]
    );
    const elsewhere = planPostImport(after, await read(after, other), '2026-12-08');
    expect(elsewhere.authors?.map((a) => [a.name, a.slug, !!a.create])).toEqual([['Jane Doe', 'jane', true]]);
  });

  it('makes no profile only a post left as it is would credit, and keeps the byline the owner gave a post', async () => {
    const s = site();
    // An earlier import of an export that named no user IDs: its posts credit names written out.
    const plain = exportOf('https://old.example', [author('', 'jane', 'Jane Doe')], [post(1, 'First', 'jane')]);
    const { after: first } = commit(s, planPostImport(s, await read(s, plain), '2026-12-08'));
    expect(entries(first).map((e) => e.authors)).toEqual([[{ credit: 'Jane Doe' }]]);
    const withIds = exportOf('https://old.example', [author('1', 'jane', 'Jane Doe')], [post(1, 'First', 'jane')]);
    const plan = planPostImport(first, await read(first, withIds), '2026-12-08');
    // Skipping the post already here makes no profile for it, nor keeps its author's old address.
    const skip = selectPlan(plan, 'skip');
    expect(skip.authors).toBeUndefined();
    expect(skip.archiveRedirects.filter((r) => r.from.startsWith('/author/'))).toEqual([]);
    // Updating it credits the profile in place of the name written out.
    const { after: updated } = commit(first, selectPlan(plan, 'update'));
    const [jane] = profiles(updated);
    expect(entries(updated).map((e) => e.authors)).toEqual([[{ authorId: jane.id }]]);
    // A byline the owner wrote, with several names, stays; no profile is made for it.
    const entry = entries(first)[0];
    const edited = applyOperations(first, [
      {
        type: 'entry.update',
        collectionId: 'posts',
        entryId: entry.id,
        authors: [{ credit: 'Jane Doe' }, { credit: 'Sam Lee' }]
      } as EditOperation
    ]).state;
    const kept = selectPlan(planPostImport(edited, await read(edited, withIds), '2026-12-08'), 'update');
    expect(kept.authors).toBeUndefined();
    const { after: unchanged } = commit(edited, kept);
    expect(entries(unchanged).map((e) => e.authors)).toEqual([[{ credit: 'Jane Doe' }, { credit: 'Sam Lee' }]]);
    expect(unchanged.authors).toBeUndefined();
  });

  it('names an old author address another collection already sends to its archive in the review, and leaves it', async () => {
    const s = site();
    const file = exportOf('https://old.example', AUTHORS.slice(0, 1), POSTS.slice(0, 1));
    const { after: first } = commit(s, planPostImport(s, await read(s, file), '2026-12-08'));
    expect(sentTo(first)['/author/jane/']).toBe('/blog/author/jane/');
    const journal = applyOperations(first, [
      { type: 'collection.create', collectionId: 'journal', name: 'Journal', route: '/journal/' } as EditOperation
    ]).state;
    const plan = planPostImport(journal, await read(journal, file), '2026-12-08', { collectionId: 'journal' });
    // The same profile, credited in the other collection too.
    expect(plan.authors?.map((a) => !!a.create)).toEqual([false]);
    expect(plan.archiveRedirectsLost.filter((l) => l.from === '/author/jane/')).toEqual([
      {
        from: '/author/jane/',
        to: '/journal/author/jane/',
        reason: 'it already sends visitors to an author’s archive in the Posts collection'
      }
    ]);
    const { after } = commit(journal, plan);
    expect(sentTo(after)['/author/jane/']).toBe('/blog/author/jane/');
  });

  it('keeps a WordPress author’s old address inside the collection’s own author folder going to their renamed archive', async () => {
    // A WordPress site at /blog/ imported into the collection at /blog/: Jane's old archive is the collection's address too.
    const s = site();
    const at = 'https://old.example/blog';
    const file = exportOf(at, AUTHORS.slice(0, 1), [post(1, 'First', 'jane', { home: at })]);
    const { after: first } = commit(s, planPostImport(s, await read(s, file), '2026-12-08'));
    // Her archive is at her old address itself: nothing to keep.
    expect(sentTo(first)['/blog/author/jane/']).toBeUndefined();
    expect(resolveRedirects(first, 'website').live.find((r) => r.from === '/blog/author/jane/')).toBeUndefined();
    // A project whose Jane is already called otherwise: her old address leads to her archive.
    const jane = profiles(first)[0];
    const renamed = applyOperations(site(), [
      { type: 'author.create', authorId: jane.id, name: 'Jane', slug: 'jane-d', imported: jane.imported } as EditOperation
    ]).state;
    const plan = planPostImport(renamed, await read(renamed, file), '2026-12-08');
    expect(plan.archiveRedirects.filter((r) => r.from.includes('/author/'))).toEqual([
      { from: '/blog/author/jane/', to: '/blog/author/jane-d/' }
    ]);
    const { after } = commit(renamed, plan);
    expect(resolveRedirects(after, 'website').live.find((r) => r.from === '/blog/author/jane/')?.to).toBe('/blog/author/jane-d/');
  });

  it('leaves an old author address another author’s archive here has, saying whose', async () => {
    // A WordPress site at /blog/ imported into the collection at /blog/, whose directory already has a Jane of its own.
    const s = applyOperations(site(), [
      { type: 'author.create', authorId: 'au_local1', name: 'Jane Local', slug: 'jane' } as EditOperation
    ]).state;
    const at = 'https://old.example/blog';
    const file = exportOf(at, AUTHORS.slice(0, 1), [post(1, 'First', 'jane', { home: at })]);
    const plan = planPostImport(s, await read(s, file), '2026-12-08');
    const made = plan.authors!.find((a) => a.create)!;
    expect(made.slug).not.toBe('jane');
    // Her old address is the other Jane's archive: no redirect could ever take it, so none is offered.
    expect(plan.archiveRedirects.filter((r) => r.from.includes('/author/'))).toEqual([]);
    expect(plan.archiveRedirectsLost).toEqual([
      { from: '/blog/author/jane/', to: `/blog/author/${made.slug}/`, reason: 'it is the address of Jane Local’s archive' }
    ]);
    const { after } = commit(s, plan);
    expect(sentTo(after)['/blog/author/jane/']).toBeUndefined();
  });

  it('names a new profile past an old address that already sends visitors to an author (#6513)', async () => {
    const s = applyOperations(site(), [
      { type: 'author.create', authorId: 'au_local1', name: 'Jane Local', slug: 'jane' } as EditOperation,
      { type: 'collection.create', collectionId: 'posts' } as EditOperation,
      { type: 'redirect.add', from: '/blog/author/jane-doe/', to: '/blog/', archiveOf: 'posts' } as EditOperation
    ]).state;
    const file = exportOf('https://old.example', AUTHORS.slice(0, 1), [post(1, 'First', 'jane')]);
    const plan = planPostImport(s, await read(s, file), '2026-12-08');
    expect(plan.authors!.find((a) => a.create)!.slug).toBe('jane-doe-2');
  });

  it('leaves an old author address the archive of an author the import makes has', async () => {
    const s = applyOperations(site(), [
      { type: 'author.create', authorId: 'au_local1', name: 'Ann Local', slug: 'ann' } as EditOperation
    ]).state;
    const at = 'https://old.example/blog';
    // Ann's slug here is the directory's Ann's, so she is made as Bea: the slug Bea Xu had on the old site.
    const file = exportOf(
      at,
      [author('1', 'ann', 'Bea'), author('2', 'bea', 'Bea Xu')],
      [post(1, 'First', 'ann', { home: at }), post(2, 'Second', 'bea', { home: at })]
    );
    const plan = planPostImport(s, await read(s, file), '2026-12-08');
    expect(plan.authors?.map((a) => [a.name, a.slug])).toEqual([
      ['Bea', 'bea'],
      ['Bea Xu', 'bea-xu']
    ]);
    expect(plan.archiveRedirects.filter((r) => r.from.includes('/author/'))).toEqual([]);
    expect(plan.archiveRedirectsLost.map((l) => [l.from, l.reason])).toEqual([
      ['/blog/author/ann/', 'it is the address of Ann Local’s archive'],
      ['/blog/author/bea/', 'it is the address of Bea’s archive']
    ]);
  });

  it('keeps no old address for an author no post updated still credits', async () => {
    const s = site();
    const file = exportOf('https://old.example', AUTHORS.slice(0, 1), POSTS.slice(0, 1));
    const { after: first } = commit(s, planPostImport(s, await read(s, file), '2026-12-08'));
    // The owner credits the post to someone else, and the old address goes.
    const [entry] = entries(first);
    const credited = applyOperations(first, [
      { type: 'author.create', authorId: 'au_sam1', name: 'Sam', slug: 'sam' } as EditOperation,
      { type: 'entry.update', collectionId: 'posts', entryId: entry.id, authors: [{ authorId: 'au_sam1' }] } as EditOperation,
      { type: 'redirect.remove', from: '/author/jane/' } as EditOperation
    ]).state;
    const plan = selectPlan(planPostImport(credited, await read(credited, file), '2026-12-08'), 'update');
    expect(entries(commit(credited, plan).after)[0].authors).toEqual([{ authorId: 'au_sam1' }]);
    // Jane's archive would wait for a post that never comes: her old address is not kept for it.
    expect(plan.archiveRedirects.filter((r) => r.from === '/author/jane/')).toEqual([]);
  });

  it('keeps an author’s old address updating a post that already credits their profile', async () => {
    const s = site();
    const file = exportOf('https://old.example', AUTHORS.slice(0, 1), POSTS.slice(0, 1));
    const { after: first } = commit(s, planPostImport(s, await read(s, file), '2026-12-08'));
    // The old address taken away since: importing the post again puts it back, its profile already here.
    const gone = applyOperations(first, [{ type: 'redirect.remove', from: '/author/jane/' } as EditOperation]).state;
    const plan = planPostImport(gone, await read(gone, file), '2026-12-08');
    // Updating the post brings it, as a term's archive is; skipping it brings nothing.
    const update = selectPlan(plan, 'update');
    expect(update.authors?.filter((a) => a.create) ?? []).toEqual([]);
    expect(update.archiveRedirects.filter((r) => r.from === '/author/jane/')).toEqual([
      { from: '/author/jane/', to: '/blog/author/jane/' }
    ]);
    expect(selectPlan(plan, 'skip').archiveRedirects.filter((r) => r.from === '/author/jane/')).toEqual([]);
    const { after } = commit(gone, update);
    expect(sentTo(after)['/author/jane/']).toBe('/blog/author/jane/');
  });

  it('keeps the author’s old address of a post whose text could not be read, waiting for it to be published', async () => {
    const s = site();
    const broken = post(1, 'Broken', 'jane', {
      body: '',
      meta: meta('_elementor_edit_mode', 'builder') + meta('_elementor_data', '[{"elType":')
    });
    const source = await read(s, exportOf('https://old.example', AUTHORS.slice(0, 1), [broken]));
    expect(source.posts[0]).toMatchObject({ draft: true, author: 'Jane Doe', authorSlug: 'jane', wordpressAuthorId: '1' });
    const plan = planPostImport(s, source, '2026-12-08');
    expect(plan.authors?.map((a) => a.slug)).toEqual(['jane']);
    expect(plan.archiveRedirects.filter((r) => r.from.startsWith('/author/'))).toEqual([
      { from: '/author/jane/', to: '/blog/author/jane/', pending: true }
    ]);
  });

  it('names a WordPress author without an email address', () => {
    expect(wordpressAuthorName({ login: 'jane', id: '1', name: 'Jane Doe' })).toBe('Jane Doe');
    // A display name that is an email address: the login, unless that is one too.
    expect(wordpressAuthorName({ login: 'jdoe', id: '2', name: 'jane@example.com' })).toBe('jdoe');
    expect(wordpressAuthorName({ login: 'jane@example.com', id: '2', name: 'jane@example.com' })).toBe('Author 2');
    // A database's user is named by their ID alone, which is never shown.
    expect(wordpressAuthorName({ login: '7', id: '7', name: '' })).toBe('Author 7');
    expect(wordpressAuthorName({ login: 'ada@studio', name: '' })).toBe('');
  });
});
