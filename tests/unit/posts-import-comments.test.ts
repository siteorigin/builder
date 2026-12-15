/**
 * The readers' comments a WordPress import leaves behind (#6284): an export and a database dump both hold them, and an
 * import brings none, so the review counts those anyone could read and names the posts and pages they were on, and the
 * receipt keeps that list. Nothing else of a comment is kept: not its words, who wrote it, or that others wait.
 */
import { afterAll, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { readWordPress, readWxr } from '../../src/main/posts-import/wxr';
import { readWordPressDump } from '../../src/main/posts-import/wordpress-dump';
import { commentThreads, planOperations, planPostImport, selectPlan } from '../../src/main/posts-import/plan';
import { postImportPreview } from '../../src/main/posts-import/preview';
import type { ParsedSource, SourcePost } from '../../src/main/posts-import/source';
import type { ProjectState } from '../../src/shared/types';
import { commentedItems, commentsCounted, threadAddress, threadItems, threadLine } from '../../src/shared/post-import-comments';
import { mysqldump } from './wordpress-dump-fixture';

const scratch = mkdtempSync(join(tmpdir(), 'posts-import-comments-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

type Comment = { approved: string; type?: string };
interface Item {
  id: number;
  type?: string;
  title: string;
  status?: string;
  password?: string;
  comments?: Comment[];
}
const seen: Comment = { approved: '1', type: 'comment' };
const PRIVATE = ['SECRET-name', 'secret@example.test', '192.0.2.77', 'SECRET-words', 'https://secret.example'];

/** A paper: a story with a letter and its reply, one with an older letter, and a Letters page, among what isn't counted. */
const paper: Item[] = [
  {
    id: 10,
    title: 'East Pier',
    comments: [
      seen,
      seen,
      { approved: '0', type: 'comment' },
      { approved: 'spam', type: 'comment' },
      { approved: 'trash', type: 'comment' },
      { approved: '1', type: 'pingback' },
      { approved: '1', type: 'trackback' },
      { approved: '1', type: 'order_note' }
    ]
  },
  { id: 11, title: 'Harbour lights', comments: [{ approved: '1', type: '' }] },
  { id: 12, title: 'Only waiting', comments: [{ approved: '0', type: 'comment' }] },
  { id: 13, title: 'Never published', status: 'draft', comments: [seen] },
  { id: 14, title: 'Members only', password: 'x', comments: [seen] },
  { id: 20, type: 'page', title: 'Letters', comments: [seen, seen, seen] },
  { id: 21, type: 'page', title: 'About the paper' }
];
const slug = (t: string) => t.toLowerCase().replace(/ /g, '-');
const cd = (k: string, v: string) => `<${k}><![CDATA[${v}]]></${k}>`;
const wxr = (items: Item[]) => `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel><title>Dispatch</title><link>https://old.example</link><description>News of the port</description><language>en-US</language><wp:wxr_version>1.2</wp:wxr_version><wp:base_site_url>https://old.example</wp:base_site_url><wp:base_blog_url>https://old.example</wp:base_blog_url>
${items
  .map(
    (p) =>
      `<item><wp:post_id>${p.id}</wp:post_id>${cd('wp:post_type', p.type ?? 'post')}${cd('title', p.title)}${cd('wp:post_name', slug(p.title))}${cd('link', `https://old.example/${slug(p.title)}/`)}${cd('wp:status', p.status ?? 'publish')}${cd('wp:post_password', p.password ?? '')}${cd('wp:post_date', '2026-10-12 06:12:00')}${cd('wp:post_date_gmt', '2026-10-12 06:12:00')}<content:encoded><![CDATA[<p>Story.</p>]]></content:encoded>${(
        p.comments ?? []
      )
        .map(
          (c, i) =>
            `<wp:comment><wp:comment_id>${p.id * 100 + i}</wp:comment_id>${cd('wp:comment_author', PRIVATE[0])}${cd('wp:comment_author_email', PRIVATE[1])}<wp:comment_author_url>${PRIVATE[4]}</wp:comment_author_url>${cd('wp:comment_author_IP', PRIVATE[2])}${cd('wp:comment_content', PRIVATE[3])}${cd('wp:comment_approved', c.approved)}${cd('wp:comment_type', c.type ?? '')}</wp:comment>`
        )
        .join('')}</item>`
  )
  .join('\n')}
</channel></rss>`;

const cols = (spec: string) =>
  spec.split(' ').map((c): [string, 'num' | 'text'] => (c.startsWith('#') ? [c.slice(1), 'num'] : [c, 'text']));
const COMMENTS =
  '#comment_ID #comment_post_ID comment_author comment_author_email comment_author_url comment_author_IP comment_content comment_approved comment_type';
/** The same paper as a database dump, its comments table as `comments` says: absent, without a column, or whole. */
const sql = (items: Item[], comments: 'whole' | 'none' | 'empty' | 'no-approval' = 'whole', options: Array<[string, string]> = []) =>
  mysqldump('wp_', [
    {
      name: 'posts',
      columns: cols(
        '#ID #post_author post_date post_date_gmt post_content post_title post_excerpt post_status post_password post_name post_modified post_modified_gmt #post_parent guid #menu_order post_type post_mime_type'
      ),
      rows: items.map((p) => [
        p.id,
        0,
        '2026-10-12 06:12:00',
        '2026-10-12 06:12:00',
        '<p>Story.</p>',
        p.title,
        '',
        p.status ?? 'publish',
        p.password ?? '',
        slug(p.title),
        '2026-10-12 06:12:00',
        '2026-10-12 06:12:00',
        0,
        '',
        0,
        p.type ?? 'post',
        ''
      ])
    },
    {
      name: 'options',
      columns: cols('#option_id option_name option_value autoload'),
      rows: [
        ['siteurl', 'https://old.example'],
        ['home', 'https://old.example'],
        ['blogname', 'Dispatch'],
        ['permalink_structure', '/%postname%/'],
        ['show_on_front', 'posts'],
        ...options
      ].map(([k, v], i) => [i + 1, k, v, 'yes'])
    },
    ...(comments === 'none'
      ? []
      : [
          {
            name: 'comments',
            columns: cols(comments === 'no-approval' ? COMMENTS.replace(' comment_approved', '') : COMMENTS),
            rows:
              comments === 'empty'
                ? []
                : items.flatMap((p) =>
                    (p.comments ?? []).map((c, i) => [
                      p.id * 100 + i,
                      p.id,
                      PRIVATE[0],
                      PRIVATE[1],
                      PRIVATE[4],
                      PRIVATE[2],
                      PRIVATE[3],
                      ...(comments === 'no-approval' ? [] : [c.approved]),
                      c.type ?? ''
                    ])
                  )
          }
        ])
  ]);

const pages = {};
let files = 0;
const write = (name: string, data: string | Buffer) => {
  const at = join(scratch, `${files++}-${name}`);
  writeFileSync(at, data);
  return at;
};
const ofExport = (items: Item[], postsPage?: string) =>
  readWordPress(write('export.xml', wxr(items)), pages, undefined, undefined, true, undefined, undefined, undefined, undefined, postsPage);
const ofDump = async (text: string) =>
  (await readWordPressDump(write('dump.sql.gz', gzipSync(text)), pages, undefined, undefined, true)) as ParsedSource;
const counts = (s: ParsedSource) => [...s.posts, ...(s.pages ?? [])].map((p) => [p.title, p.comments]);
const state = (): ProjectState => createStarterState('business', 'Dispatch', false);
const never = { post: () => false, page: () => false };

const EXPECTED = [
  ['East Pier', 2],
  ['Harbour lights', 1],
  ['Only waiting', undefined],
  ['Never published', undefined],
  ['Members only', undefined],
  ['Letters', 3],
  ['About the paper', undefined]
];

describe('the readers’ comments a WordPress import leaves behind (#6284)', () => {
  it('counts what readers could see, the same from an export and a compressed database dump', async () => {
    expect(counts(await ofExport(paper))).toEqual(EXPECTED);
    const dump = await ofDump(sql(paper));
    expect(counts(dump)).toEqual(EXPECTED);
    expect(dump.commentsUnread).toBeUndefined();
  });

  it('counts a product’s reviews as its readers’ words', () => {
    const [p] = readWxr(wxr([{ id: 5, type: 'product', title: 'Mug', comments: [{ approved: '1', type: 'review' }] }]), 'x').items;
    expect(p.comments).toBe(1);
  });

  it('keeps nothing of a comment but the count, in what a review keeps of the site and in the review itself', async () => {
    for (const [from, read] of [
      [write('kept.xml', wxr(paper)), readWordPress],
      [write('kept.sql', sql(paper)), readWordPressDump]
    ] as const) {
      const keep = `${from}.kept`;
      const first = (await read(from, pages, undefined, undefined, true, undefined, undefined, { keep })) as ParsedSource & {
        kept: { bytes: number; sha256: string };
      };
      const kept = readFileSync(keep).toString('latin1');
      const review = JSON.stringify(postImportPreview('r', planPostImport(state(), first, '2026-12-15')));
      for (const secret of PRIVATE) expect([secret, kept.includes(secret), review.includes(secret)]).toEqual([secret, false, false]);
      // Read again from what was kept, as each choice in the review is.
      const again = (await read(from, pages, undefined, undefined, true, undefined, undefined, {
        from: { file: keep, ...first.kept }
      })) as ParsedSource;
      expect(counts(again)).toEqual(EXPECTED);
    }
  });

  it('keeps the count of posts sent in batches', async () => {
    const many = Array.from({ length: 60 }, (_, i): Item => ({
      id: i + 1,
      title: `Story ${i + 1}`,
      comments: Array.from({ length: i % 4 }, () => seen)
    }));
    const sent: SourcePost[] = [];
    const rest = await readWordPress(write('many.xml', wxr(many)), pages, (posts) => sent.push(...posts), undefined, true);
    expect(sent.length).toBeGreaterThan(0);
    expect([...sent, ...rest.posts].map((p) => p.comments)).toEqual(many.map((_, i) => i % 4 || undefined));
  });

  it('says a dump doesn’t tell how many there are rather than none, but an empty table is none', async () => {
    for (const how of ['none', 'no-approval'] as const) {
      const source = await ofDump(sql(paper, how));
      expect([how, source.commentsUnread, counts(source).some(([, n]) => n)]).toEqual([how, true, false]);
      expect(postImportPreview('r', planPostImport(state(), source, '2026-12-15')).readerComments).toEqual({ unknown: true });
    }
    // Rows that can't be read after good ones: none of them counts.
    const broken = sql(paper).replace(
      '-- Dump completed',
      "INSERT INTO `wp_comments` SET comment_post_ID=10, comment_approved='1';\n-- Dump completed"
    );
    // A row short of its columns is passed over the same way, and never stops the import.
    const short = sql(paper).replace(
      '-- Dump completed',
      "INSERT INTO `wp_comments` (comment_post_ID, comment_approved, comment_type) VALUES (10,'1'),(11,'1','comment');\n-- Dump completed"
    );
    // So is one whose statement ends in a version comment, which only some servers run.
    const gated = sql(paper).replace(
      '-- Dump completed',
      "INSERT INTO `wp_comments` (comment_post_ID, comment_approved, comment_type) VALUES (10,'1','comment') /*!80000 ON DUPLICATE KEY UPDATE comment_type='it;s' */;\n-- Dump completed"
    );
    for (const text of [broken, short, gated]) {
      expect(text).not.toBe(sql(paper));
      const source = await ofDump(text);
      expect([source.commentsUnread, source.posts.length, counts(source).some(([, n]) => n)]).toEqual([true, 5, false]);
    }
    const empty = await ofDump(sql(paper, 'empty'));
    expect([empty.commentsUnread, counts(empty).some(([, n]) => n)]).toEqual([undefined, false]);
    expect(postImportPreview('r', planPostImport(state(), empty, '2026-12-15')).readerComments).toBeUndefined();
  });

  it('counts them in the review by the posts and pages they were on, and names each to go back to', async () => {
    const plan = planPostImport(state(), await ofExport(paper), '2026-12-15');
    const items = commentedItems(postImportPreview('r', plan), never);
    expect(items).toEqual([
      { title: 'East Pier', comments: 2, kind: 'post' },
      { title: 'Harbour lights', comments: 1, kind: 'post' },
      { title: 'Letters', comments: 3, kind: 'page' }
    ]);
    expect(commentsCounted(items)).toBe('6 approved comments on 2 posts and 1 page');
    expect(
      commentThreads(selectPlan(plan, 'skip')).map((t) => [t.title, t.comments, t.oldPath, t.post?.entryId ?? t.page?.pageId])
    ).toEqual([
      ['East Pier', 2, '/east-pier/', plan.posts[0].entryId],
      ['Harbour lights', 1, '/harbour-lights/', plan.posts[1].entryId],
      ['Letters', 3, '/letters/', plan.pages[0].pageId]
    ]);
  });

  it('still names the Letters page when the collection’s index takes its place', async () => {
    const want = [
      ['East Pier', 2],
      ['Harbour lights', 1],
      ['Letters', 3]
    ];
    const named = await ofExport(paper, '20');
    const dumped = await ofDump(
      sql(paper, 'whole', [
        ['show_on_front', 'page'],
        ['page_on_front', '21'],
        ['page_for_posts', '20']
      ]).replace("'show_on_front','posts'", "'show_on_front','page'")
    );
    for (const source of [named, dumped]) {
      expect(source.pages!.map((p) => p.title)).not.toContain('Letters');
      const plan = planPostImport(state(), source, '2026-12-15');
      const items = commentedItems(postImportPreview('r', plan), never);
      expect(items.map((x) => [x.title, x.comments])).toEqual(want);
      const threads = commentThreads(selectPlan(plan, 'skip'));
      expect(threads.map((t) => [t.title, t.comments])).toEqual(want);
      expect(threads[2]).toEqual({ title: 'Letters', comments: 3, oldPath: '/letters/' });
    }
  });

  it('counts those of what this import brings: not a post skipped or kept, nor with only the settings chosen', async () => {
    const source = await ofExport(paper);
    const before = state();
    const after = applyOperations(
      before,
      planOperations(selectPlan(planPostImport(before, source, '2026-12-15'), 'skip'), new Map())
    ).state;
    const plan = planPostImport(after, await ofExport(paper), '2026-12-15');
    const preview = postImportPreview('r', plan);
    expect([commentedItems(preview, never), commentThreads(selectPlan(plan, 'skip'))]).toEqual([[], []]);
    const all = commentedItems(preview, { post: () => true, page: () => true });
    expect(commentsCounted(all)).toBe('6 approved comments on 2 posts and 1 page');
    expect(commentThreads(selectPlan(plan, 'update'))).toHaveLength(3);
    const keep = new Set([plan.posts[0].entryId]);
    expect(commentThreads(selectPlan(plan, 'update', keep)).map((t) => t.title)).toEqual(['Harbour lights', 'Letters']);
    // All kept: the old posts page's are not said either, in the review or the results.
    const indexed = planPostImport(after, await ofExport(paper, '20'), '2026-12-15');
    const every = [new Set(indexed.posts.map((p) => p.entryId)), new Set(indexed.pages.map((p) => p.pageId))] as const;
    expect(indexed.source.postsPageThread).toBeDefined();
    expect([commentedItems(postImportPreview('r', indexed), never), commentThreads(selectPlan(indexed, 'update', ...every))]).toEqual([
      [],
      []
    ]);
    // Nothing of the comments goes into the website.
    expect(JSON.stringify(after)).not.toMatch(/SECRET|secret@|192\.0\.2/);
    const settings = planPostImport(state(), await ofExport(paper, '20'), '2026-12-15', { content: false });
    expect([commentThreads(settings), postImportPreview('r', settings).readerComments]).toEqual([[], undefined]);
  });

  it('tells posts of one title apart by their query addresses', async () => {
    const items = [10, 11].map((id): Item => ({ id, title: 'Weekly update', comments: [seen] }));
    let i = 0;
    const text = wxr(items).replace(/https:\/\/old\.example\/weekly-update\//g, () => `https://old.example/?p=${items[i++].id}`);
    const plan = planPostImport(state(), await readWordPress(write('query.xml', text), pages, undefined, undefined, true), '2026-12-15');
    expect(commentThreads(selectPlan(plan, 'skip')).map((t) => threadLine({ ...t, was: t.oldPath }, 'https://old.example'))).toEqual(
      items.map((p) => `Weekly update: 1 approved comment not imported. https://old.example/?p=${p.id}`)
    );
  });

  it('copies each as a line with where it is on the old site', () => {
    const thread = { title: 'Letters', comments: 2, was: '/paper/letters/' };
    expect(threadLine(thread, 'https://old.example/paper')).toBe(
      'Letters: 2 approved comments not imported. https://old.example/paper/letters/'
    );
    expect(threadAddress(thread, undefined)).toBe('/paper/letters/');
    expect(threadAddress({ was: '//archive.example/?p=10' }, 'https://old.example/paper')).toBe(
      'https://old.example//archive.example/?p=10'
    );
    expect(threadLine({ title: 'Plain', comments: 1 }, 'https://old.example')).toBe('Plain: 1 approved comment not imported.');
    expect(threadItems([thread, { title: 'A', comments: 1, at: { kind: 'post', id: 'e', title: 'A' } }]).map((x) => x.kind)).toEqual([
      'page',
      'post'
    ]);
  });
});
