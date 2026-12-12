/**
 * An import's limits (#3652): 1,000 new posts and 200 new pages, with those already in the project counted apart, up
 * to as many again, so importing the same export or folder again brings what the first import left out.
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { identifyImport } from '../../src/main/import-kind';
import { readWordPress, readWxr } from '../../src/main/posts-import/wxr';
import { wordpressSource } from '../../src/main/posts-import/wordpress-source';
import { folderLookup } from '../../src/main/posts-import/pictures';
import { readMarkdownFolder } from '../../src/main/posts-import/folder';
import { readWpressBackup } from '../../src/main/posts-import/wpress-backup';
import { readDuplicator } from '../../src/main/posts-import/duplicator-read';
import { importedFolderId, importedPageId, type KnownPosts, type ParsedSource } from '../../src/main/posts-import/source';
import { siteFiles, wpress } from './fixtures/wpress';
import { duplicatorZip } from './duplicator-fixture';

const dirs: string[] = [];
const temp = () => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'so-limits-')));
  dirs.push(d);
  return d;
};
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

const SITE = 'https://big.example';
const known = (here: Partial<KnownPosts['here']>, ids: Record<string, string> = {}): KnownPosts => ({
  ids: { [SITE]: ids },
  paths: {},
  mount: '',
  here: { posts: {}, files: {}, ...here }
});
const range = (from: number, n: number) => Array.from({ length: n }, (_, i) => from + i);

const wxrOf = (items: string[]) =>
  `<?xml version="1.0"?><rss xmlns:wp="w" xmlns:content="c"><channel><link>${SITE}</link><wp:wxr_version>1.2</wp:wxr_version>${items.join('')}</channel></rss>`;
function exportOf(items: string[]): string {
  const file = join(temp(), 'export.xml');
  writeFileSync(file, wxrOf(items));
  return file;
}
/** The lines saying what the limits left out, of everything the review says was. */
const overflow = (source: ParsedSource) => source.skipped.filter((line) => line.includes(': an import brings at most'));
const item = (id: number, type: 'post' | 'page' = 'post', html = `<p>Text ${id}.</p>`) =>
  `<item><title>${type} ${id}</title><link>${SITE}/${type}-${id}/</link><content:encoded><![CDATA[${html}]]></content:encoded><wp:post_id>${id}</wp:post_id><wp:post_name>${type}-${id}</wp:post_name><wp:status>publish</wp:status><wp:post_type>${type}</wp:post_type></item>`;

describe('a WordPress export past the limits (#3652)', () => {
  it('counts the posts already in the collection apart from the new ones, and links to one it leaves out by its entry', async () => {
    // 2,001 posts here, then two new ones; the last links to a post here that the export reaches past its limit.
    const here = range(1, 2001);
    const file = exportOf([
      ...here.map((id) => item(id)),
      item(3001),
      item(3002, 'post', `<p><a href="${SITE}/post-1500/">Earlier</a></p>`)
    ]);
    const source = await readWordPress(
      file,
      {},
      undefined,
      known({ posts: { [SITE]: here.map(String) } }, Object.fromEntries(here.map((id) => [String(id), `e${id}`])))
    );
    expect(source.posts.map((p) => p.postId)).toEqual([...range(1, 1000), 3001, 3002].map(String));
    expect(source.skipped).toEqual(['1,001 more posts already in the project: an import updates at most 1,000.']);
    const linked = source.posts.find((p) => p.postId === '3002')!;
    expect(JSON.stringify(linked.body)).toContain('"type":"entry","target":"e1500"');
  });

  it('knows a page again by the ID its import gave it, and a post only in the collection imported into', async () => {
    const file = exportOf([...range(1, 1002).map((id) => item(id)), ...range(5001, 202).map((id) => item(id, 'page'))]);
    // Pages 5001-5002 are here (one through the Home page it filled); posts 1-2 are, but in another collection.
    const pages = {
      [importedPageId(SITE, '5001')]: { id: importedPageId(SITE, '5001'), route: '/page-5001/' },
      [importedPageId(SITE, '5002')]: { id: 'pg_home', route: '/' }
    };
    const source = await readWordPress(file, pages, undefined, known({}, { 1: 'e1', 2: 'e2' }), true);
    expect(source.pages!.map((p) => p.postId)).toEqual(range(5001, 202).map(String));
    expect(source.posts).toHaveLength(1000);
    expect(source.skipped).toEqual([
      '2 more posts: an import brings at most 1,000 new ones. Import the same export again afterwards to bring the rest.'
    ]);
  });
  it('updates at most 200 pages already here, and counts a post it leaves out once, its ID never taken by a copy or a page', async () => {
    const herePosts = range(1, 1001);
    const items = [
      ...herePosts.map((id) => item(id)),
      // Right after the post left out, one with no ID, whose key (`wp:1001`) is never taken by the one left out.
      `<item><title>No ID</title><link>${SITE}/no-id/</link><content:encoded><![CDATA[<p>Text.</p>]]></content:encoded><wp:status>publish</wp:status><wp:post_type>post</wp:post_type></item>`,
      // A copy of the post left out, and a page given its ID, then a new post linking to it by its ID.
      item(1001),
      item(1001, 'page'),
      item(3001, 'post', `<p><a href="${SITE}/?p=1001">By ID</a></p>`),
      ...range(5001, 202).map((id) => item(id, 'page'))
    ];
    const pages = Object.fromEntries(
      range(5001, 201).map((id) => [importedPageId(SITE, String(id)), { id: importedPageId(SITE, String(id)), route: `/page-${id}/` }])
    );
    const source = await readWordPress(
      exportOf(items),
      pages,
      undefined,
      known({ posts: { [SITE]: herePosts.map(String) } }, Object.fromEntries(herePosts.map((id) => [String(id), `e${id}`]))),
      true
    );
    expect(source.posts.map((p) => p.postId ?? p.title)).toEqual([...range(1, 1000).map(String), 'No ID', '3001']);
    expect(source.pages!.map((p) => p.postId)).toEqual([...range(5001, 200), 5202].map(String));
    expect(source.skipped).toEqual([
      '1 more post already in the project: an import updates at most 1,000.',
      '1 more page already in the project: an import updates at most 200.'
    ]);
    expect(JSON.stringify(source.posts.find((p) => p.postId === '3001')!.body)).toContain('"type":"entry","target":"e1001"');
  });

  it('promises nothing of importing again an export its posts can’t be known again by', async () => {
    const file = join(temp(), 'export.xml');
    writeFileSync(
      file,
      `<?xml version="1.0"?><rss xmlns:wp="w" xmlns:content="c"><channel><wp:wxr_version>1.2</wp:wxr_version>${range(1, 1001)
        .map((id) => item(id))
        .join('')}</channel></rss>`
    );
    const source = await readWordPress(file, {}, undefined, known({}));
    expect(source.posts).toHaveLength(1000);
    expect(source.skipped).toEqual(['1 more post: an import brings at most 1,000 new ones.']);
  });
});

describe('a WordPress backup past the limits (#3652)', () => {
  const site = (read: Awaited<ReturnType<typeof readWpressBackup>>): ParsedSource => {
    if ('sites' in read) throw new Error('read for its sites, not a site');
    return read;
  };

  it('says to import again whatever the site was read from, past either limit: an export, a dump or a backup (#5614)', async () => {
    // 1,001 posts and 201 pages, converted as each reader converts the site it read.
    const wp = readWxr(wxrOf([...range(1, 1001).map((id) => item(id)), ...range(2001, 201).map((id) => item(id, 'page'))]), 'site');
    const dir = temp();
    for (const readFrom of ['export', 'dump', 'backup'] as const) {
      const source = await wordpressSource(wp, { label: 'site', pictures: folderLookup(dir, dir), pages: {}, withPages: true, readFrom });
      expect(overflow(source), readFrom).toEqual([
        `1 more post: an import brings at most 1,000 new ones. Import the same ${readFrom} again afterwards to bring the rest.`,
        `1 more page: an import brings at most 200 new ones. Import the same ${readFrom} again afterwards to bring the rest.`
      ]);
      // Only a dump is said to be one.
      expect(source.dump, readFrom).toBe(readFrom === 'dump' ? true : undefined);
    }
  });

  it('says to import the same All-in-One WP Migration backup again, not an export (#5614)', async () => {
    // 202 pages: About us, Team and 200 more.
    const file = join(temp(), 'riverside.wpress');
    writeFileSync(file, wpress(siteFiles({}, { morePages: 200 })));
    const source = site(await readWpressBackup(file, {}, undefined, undefined, true));
    expect(source.pages).toHaveLength(200);
    expect(overflow(source)).toEqual([
      '2 more pages: an import brings at most 200 new ones. Import the same backup again afterwards to bring the rest.'
    ]);
    expect(source.dump).toBeUndefined();
  });

  it('says to import the same Duplicator backup again, not an export (#5614)', async () => {
    // 201 pages: About us and 200 more.
    const file = join(temp(), 'riverside_7d1b8c0e4f2a6e3d_20261201100000_archive.zip');
    writeFileSync(file, await duplicatorZip({ morePages: 200 }));
    const kind = await identifyImport(file);
    if (kind.kind !== 'wordpress' || !kind.backup) throw new Error(`not a backup: ${JSON.stringify(kind)}`);
    const source = site(await readDuplicator(file, {}, undefined, undefined, true, undefined, undefined, undefined, kind.backup.stamp));
    expect(source.pages).toHaveLength(200);
    expect(overflow(source)).toEqual([
      '1 more page: an import brings at most 200 new ones. Import the same backup again afterwards to bring the rest.'
    ]);
    expect(source.dump).toBeUndefined();
  });
});

describe('a Markdown folder past the limit (#3652)', () => {
  const folder = (files: string[]) => {
    const root = temp();
    for (const f of files) {
      mkdirSync(dirname(join(root, f)), { recursive: true });
      writeFileSync(join(root, f), `# ${f}\n\nText.`);
    }
    return root;
  };

  it('brings the files the first import left out, across every one of a Jekyll site’s posts folders', async () => {
    const name = (n: number) => `2020-01-01-p${String(n).padStart(4, '0')}.md`;
    const files = [
      '_config.yml',
      ...range(1, 600).map((n) => `_posts/${name(n)}`),
      ...range(601, 405).map((n) => `news/_posts/${name(n)}`)
    ];
    const root = folder(files);
    const first = await readMarkdownFolder(root, {});
    expect(first.posts).toHaveLength(1000);
    expect(first.skipped).toEqual([
      '5 more posts: an import brings at most 1,000 new ones. Import the same folder again afterwards to bring the rest.'
    ]);
    const imported = first.posts.map((p) => p.from);
    const again = await readMarkdownFolder(root, {}, undefined, undefined, known({ files: { [importedFolderId(root)]: imported } }));
    expect(again.posts.map((p) => p.from).filter((f) => !imported.includes(f))).toEqual(
      range(1001, 5).map((n) => `news/_posts/${name(n)}`)
    );
    expect(again.posts).toHaveLength(1005);
    expect(again.skipped).toEqual([]);
    // Another folder's files are not these.
    const other = await readMarkdownFolder(
      root,
      {},
      undefined,
      undefined,
      known({ files: { [importedFolderId(`${root}-other`)]: imported } })
    );
    expect(other.posts).toHaveLength(1000);
  });
});
