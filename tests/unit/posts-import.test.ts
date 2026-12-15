/**
 * Import posts (#399): a WordPress export and a folder of Markdown posts read into posts, planned into the project's
 * Posts collection (slugs, categories and tags, old addresses kept working, pictures found beside the export) and
 * applied as one batch the engine accepts.
 */
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { createHash } from 'node:crypto';
import type { ProjectState, RichSpan, RichText } from '@shared/types';
import { createStarterState, isUntouchedStarterPage } from '@catalogue/starters';
import { catalogueComponent } from '@catalogue/index';
import { applyOperations } from '@pipeline/apply';
import { pageRows } from '@shared/page-tree';
import { validateOperation } from '@shared/ops';
import { normalizeLink, normalizeRichText } from '@engine/values';
import { isImageBlock, linkToTarget, richTextToMarkdown } from '@shared/richtext';
import type { EditOperation } from '@shared/ops';
import { listedDocuments, siteHref } from '../../src/generator/llms';
import { generateSitemap } from '../../src/generator/sitemap';
import { generatePage } from '@generator/index';
import { generateRssFeed } from '../../src/generator/rss';
import { pageHeadings, pageIds } from '../../src/generator/checks';
import { articleLinks } from '../../src/renderer/src/lib/article-links';
import { constants as fsConstants, promises as fsp, realpathSync } from 'node:fs';
import { vi } from 'vitest';
import { validateState } from '@pipeline/validate';
import { publishedState } from '@engine/published-state';
import { generateHostRedirects } from '@generator/host-redirects';
import { MAX_ENTRY_CHARS } from '@engine/values';
import { resolveLink } from '../../src/generator/index';
import { runSeoAudit } from '@pipeline/seo-audit';
import { redirectRecords, resolveRedirects } from '@shared/redirects';
import { findEntry } from '@shared/collections';
import { updateLinkNotes } from '@shared/kept-page-notes';
import { readWordPress, wordpressDay } from '../../src/main/posts-import/wxr';
import { readMarkdownFolder } from '../../src/main/posts-import/folder';
import { entryMarkdown } from '@generator/entry-markdown';
import { parseXml } from '../../src/main/posts-import/xml';
import {
  checkPlan,
  importedPageId,
  knownPosts,
  planOperations,
  planPostImport,
  selectPlan,
  readerPages
} from '../../src/main/posts-import/plan';
import { todayDate } from '../../src/shared/dates';
import { POST_READ_PHASES } from '../../src/shared/api';
import { postImportPreview } from '../../src/main/posts-import/preview';
import { choiceDependent, compareChosen } from '../../src/main/posts-import/compare';
import {
  createSourceReader,
  PROGRESS_EVERY_MS,
  READ_IDLE_MS,
  ReadStopped,
  throttledProgress,
  type ReadProgress,
  type ReadReply,
  type ReadRequest,
  type ReaderHandle
} from '../../src/main/posts-import/client';
import { readFrontmatter } from '../../src/main/posts-import/markdown';
import { markdownToHtml } from '../../src/shared/markdown-html';
import { readContained, readContainedHead } from '../../src/main/posts-import/files';
import { leaveOutHeic, segmentsWithin } from '../../src/main/posts-import/media';
import { folderLookup } from '../../src/main/posts-import/pictures';
import { TEXT_LIMITS } from '@shared/text-limits';
import { BackupLocked, POSTS_PER_BATCH, type ParsedSource, type SourcePost } from '../../src/main/posts-import/source';

/** Why a picture looked for in the chosen folder is left out when it is not there, as the review has always said it. */
const NOT_IN_FOLDER = 'it is not in the chosen folder';
import { dropPlan, loadPlan, storePlan, sweepPlans } from '../../src/main/posts-import/review-store';
import { featuredLeftNote, isFeaturedLeftNote } from '@shared/post-import-notes';

const FIXTURES = join(__dirname, 'fixtures', 'posts-import');
const scratch = mkdtempSync(join(tmpdir(), 'posts-import-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function wordpressFolder(): string {
  const dir = mkdtempSync(join(scratch, 'wp-'));
  cpSync(join(FIXTURES, 'wordpress'), dir, { recursive: true });
  for (const f of ['uploads/2019/03/snow.jpg', 'uploads/2019/03/loaf.jpg', 'uploads/2019/04/tart.png']) {
    mkdirSync(join(dir, f, '..'), { recursive: true });
    writeFileSync(join(dir, f), `picture ${f}`);
  }
  return dir;
}

function markdownFolder(): string {
  const dir = mkdtempSync(join(scratch, 'md-'));
  cpSync(join(FIXTURES, 'markdown'), dir, { recursive: true });
  mkdirSync(join(dir, 'images'));
  writeFileSync(join(dir, 'images', 'oven.png'), 'png');
  writeFileSync(join(dir, 'winter-hours', 'snow.jpg'), 'jpg');
  return dir;
}

const site = (): ProjectState => createStarterState('business', 'Riverside Bakery', false);
const pages = (s: ProjectState) => Object.fromEntries(Object.values(s.pages).map((p) => [p.id, { id: p.id, route: p.route }]));
const text = (body: RichText) =>
  body.map((b) =>
    'spans' in b
      ? b.spans.map((s) => s.text).join('')
      : 'items' in b
        ? b.items.map((i) => i.map((s) => s.text).join('')).join(' | ')
        : 'rows' in b
          ? b.rows.map((r) => r.map((c) => c.map((s) => s.text).join('')).join(' · ')).join(' / ')
          : 'assetId' in b
            ? `[${b.assetId}]`
            : '---'
  );

/** Apply a plan as the commit does, each picture standing in as a library image of its own. */
let pictures = 0;
function commit(state: ProjectState, source: ParsedSource, existing: 'skip' | 'update' = 'skip') {
  const plan = selectPlan(planPostImport(state, source, '2026-11-24'), existing);
  expect(plan.problems).toEqual([]);
  const assets = plan.media.map((m) => ({
    id: `a_img${pictures}`,
    name: m.key,
    file: `static/assets/img${pictures}-1a2b3c4d.jpg`,
    mime: 'image/jpeg',
    bytes: 10,
    hash: `h${pictures++}`,
    kind: 'image' as const,
    createdAt: '2026-01-01T00:00:00.000Z'
  }));
  const ids = new Map(plan.media.map((m, i) => [m.key, assets[i].id]));
  const ops = planOperations(plan, ids, assets);
  // Every operation as the session checks it, and applies what that check gives back.
  const checked = ops.map((op) => {
    const v = validateOperation(op);
    expect(v).toMatchObject({ ok: true });
    return (v as { op: EditOperation }).op;
  });
  const { state: after } = applyOperations(state, checked);
  return { plan, after };
}

describe('reading a WordPress export', () => {
  it('reads posts, their dates, drafts, authors, categories, tags, text and pictures', async () => {
    const dir = wordpressFolder();
    const source = await readWordPress(join(dir, 'export.xml'), {});
    expect(source.kind).toBe('wordpress');
    expect(source.site).toBe('https://riverside.example');
    expect(source.posts.map((p) => [p.title, p.date, p.draft, p.slug, p.oldPath])).toEqual([
      ['Winter workshop & tasting', '2019-03-01', false, 'winter-workshop', '/2019/03/winter-workshop/'],
      ['Spring menu', '2019-04-02', false, 'spring-menu', '/2019/04/spring-menu/'],
      ['Summer plans', null, true, '', undefined]
    ]);
    const [winter, spring, summer] = source.posts;
    expect(winter.author).toBe('Sam Baker');
    expect(winter.excerpt).toBe('A hands-on bread workshop.');
    expect(winter.categories).toEqual([
      { label: 'News', slug: 'news' },
      { label: 'Workshops', slug: 'workshops' }
    ]);
    expect(winter.tags).toEqual([{ label: 'Bread', slug: 'bread' }]);
    expect(spring.categories).toEqual([{ label: 'News', slug: 'news' }]);
    expect(text(winter.body)).toEqual([
      'Join us for a bread-making workshop. Read about our spring menu too.',
      'What to bring',
      'An apron | A big appetite',
      'The best loaf in town.',
      '[m1]',
      'https://www.youtube.com/watch?v=abc123'
    ]);
    expect(winter.body[1]).toEqual({ type: 'h2', spans: [{ text: 'What to bring' }] });
    // A link to another post of the export goes to it, by its key.
    expect(winter.body[0]).toMatchObject({
      spans: expect.arrayContaining([{ text: 'spring menu', link: { type: 'entry', target: 'post:wp:13' } }])
    });
    expect(winter.notes).toEqual([
      'Removed a script.',
      'Left out an embedded frame or player (https://ads.example/banner).',
      'Kept an embedded video or post as a link to it.'
    ]);
    // Its gallery shows the one of its two pictures the export lists (the featured snow picture) and says the other is missing.
    expect(text(spring.body)).toEqual(['Our spring menu is here.\nIt has new pastries.', '[m3]', '[m2]', 'Click here for the workshop.']);
    expect(spring.body[1]).toEqual({ type: 'image', assetId: 'm3', alt: 'Rhubarb tart', caption: 'Rhubarb tart' });
    expect(spring.notes).toEqual([
      'Removed a script.',
      'Left out 1 of a gallery’s 2 pictures: the export does not include it. Export All content to bring pictures’ details along.',
      'Kept the words of a link whose address could not be kept.'
    ]);
    // A draft at the source needs no reason.
    expect(summer.draftReason).toBeUndefined();
    // Pictures: the original of a resized upload, the featured picture, and one not beside the export, which keeps its
    // address for the review to offer downloading (#2131); nothing is fetched while reading.
    expect(source.media).toEqual([
      {
        key: 'm1',
        ref: 'https://riverside.example/wp-content/uploads/2019/03/loaf-300x200.jpg',
        path: join(dir, 'uploads/2019/03/loaf.jpg'),
        stamp: expect.any(String)
      },
      {
        key: 'm2',
        ref: 'https://riverside.example/wp-content/uploads/2019/03/snow.jpg',
        path: join(dir, 'uploads/2019/03/snow.jpg'),
        stamp: expect.any(String)
      },
      {
        key: 'm3',
        ref: 'https://riverside.example/wp-content/uploads/2019/04/tart.png',
        path: join(dir, 'uploads/2019/04/tart.png'),
        stamp: expect.any(String)
      },
      {
        key: 'm4',
        ref: 'https://riverside.example/wp-content/uploads/2019/05/missing.jpg',
        problem: 'it is not in the chosen folder',
        notFound: true,
        download: 'https://riverside.example/wp-content/uploads/2019/05/missing.jpg',
        picture: 'url:https://riverside.example/wp-content/uploads/2019/05/missing.jpg'
      }
    ]);
    expect(winter.featured).toBe('m2');
    expect(source.skipped).toEqual([
      '1 page (“About us”): pages come in, as pages of the site, only with an import into the blog: File › Import… or Import… in Pages’ options, which bring the posts there too.',
      '1 post (“Old post”) in the trash or never started.'
    ]);
  });

  it('refuses a file that is not a WordPress export, or is damaged, with a reason', async () => {
    const dir = mkdtempSync(join(scratch, 'bad-'));
    writeFileSync(join(dir, 'feed.xml'), '<rss><channel><title>Not WordPress</title></channel></rss>');
    await expect(readWordPress(join(dir, 'feed.xml'), {})).rejects.toThrow(/is not a WordPress export\. In WordPress/);
    writeFileSync(join(dir, 'broken.xml'), '<rss><channel><wp:wxr_version>1.2</wp:wxr_version><item></channel></rss>');
    await expect(readWordPress(join(dir, 'broken.xml'), {})).rejects.toThrow(
      /broken\.xml is not a WordPress export that can be read: <item> is closed by <\/channel>/
    );
    writeFileSync(
      join(dir, 'lol.xml'),
      '<?xml version="1.0"?><!DOCTYPE r [<!ENTITY a "aaaaaaaaaa"><!ENTITY b "&a;&a;&a;&a;&a;&a;&a;&a;&a;&a;">]><rss>&b;</rss>'
    );
    await expect(readWordPress(join(dir, 'lol.xml'), {})).rejects.toThrow(/document type/);
  });

  it('reads the dates WordPress writes', () => {
    expect(wordpressDay('0000-00-00 00:00:00', '2019-03-01 10:00:00')).toBe('2019-03-01');
    expect(wordpressDay('', 'Fri, 01 Mar 2019 23:30:00 +0000')).toBe('2019-03-01');
    expect(wordpressDay('2019-02-30 00:00:00')).toBeNull();
  });
});

describe('reading a folder of Markdown posts', () => {
  it('reads each post file and each folder’s index.md, but not README or files starting with _', async () => {
    const dir = markdownFolder();
    const source = await readMarkdownFolder(dir, {});
    expect(source.posts.map((p) => [p.from, p.title, p.date, p.draft, p.slug])).toEqual([
      ['2019-05-01-open-day.md', 'Open day: meet the bakers', '2019-05-01', false, 'open-day'],
      ['bad-draft.md', 'Broken setting', '2019-06-01', true, 'bad-draft'],
      ['no-settings.md', 'A note without settings', null, true, 'no-settings'],
      ['winter-hours/index.md', 'Winter hours', '2019-01-10', true, 'winter-hours']
    ]);
    const [open, bad, note, winter] = source.posts;
    expect(open.categories.map((t) => t.label)).toEqual(['Events', 'News']);
    expect(open.tags.map((t) => t.label)).toEqual(['community', 'bread']);
    expect(open.credits).toEqual([{ name: 'Sam Baker' }]);
    expect(open.excerpt).toBe('Come and see how we bake.');
    expect(text(open.body)).toEqual([
      'We open our doors on Saturday. This paragraph runs over two lines.',
      'The schedule',
      'Tours at 10 | Tasting at 12',
      'Bring the family.',
      '[m1]',
      'See the winter hours and our site.'
    ]);
    expect(open.body[1].type).toBe('h2');
    expect(open.body[5]).toMatchObject({
      spans: expect.arrayContaining([{ text: 'the winter hours', link: { type: 'entry', target: 'post:md:winter-hours/index.md' } }])
    });
    expect(open.notes).toEqual(['Removed a script.', 'Left out an embedded frame or player (https://maps.example/embed).']);
    // The same picture as featured and in the text is one.
    expect(open.featured).toBe('m1');
    expect(bad.draftReason).toBe('its draft setting is not true or false');
    expect(note.draftReason).toBe('it has no publication date');
    // A link by the address another post of the folder ends in.
    expect(note.body[0]).toMatchObject({
      spans: expect.arrayContaining([{ text: 'link to the open day', link: { type: 'entry', target: 'post:md:2019-05-01-open-day.md' } }])
    });
    expect(winter.tags.map((t) => t.label)).toEqual(['hours']);
    expect(text(winter.body)).toEqual(['We close at four in winter.', '[m2]']);
    expect(source.media.map((m) => [m.key, m.ref, m.path])).toEqual([
      ['m1', 'images/oven.png', join(dir, 'images', 'oven.png')],
      ['m2', 'snow.jpg', join(dir, 'winter-hours', 'snow.jpg')]
    ]);
  });

  it("keeps a post Hugo's build options never render out of the published set, and a list-only one in it (#5705)", async () => {
    const posts: Record<string, string> = {
      'regular.md': '---\ntitle: Regular\ndate: 2024-03-01\n---\nText.',
      'yaml.md': '---\ntitle: Yaml never\ndate: 2024-03-01\nbuild:\n  render: never\n  list: never\n---\nMARKER-NORENDER',
      'yaml-alias.md': '---\ntitle: Yaml alias\ndate: 2024-03-01\n_build:\n  render: "never"\n---\nText.',
      'yaml-inline.md': '---\ntitle: Yaml inline\ndate: 2024-03-01\nbuild: { render: never }\n---\nText.',
      'yaml-false.md': '---\ntitle: Yaml false\ndate: 2024-03-01\nbuild:\n  render: false\n---\nText.',
      'list-only.md': '---\ntitle: List only\ndate: 2024-03-01\nbuild:\n  render: always\n  list: never\n---\nText.',
      'list-alone.md': '---\ntitle: List alone\ndate: 2024-03-01\nbuild:\n  list: never\n---\nText.',
      'toml-table.md': '+++\ntitle = "Toml table"\ndate = 2024-03-01\n[build]\nrender = "never"\nlist = "never"\n+++\nText.',
      'toml-dotted.md': '+++\ntitle = "Toml dotted"\ndate = 2024-03-01\nbuild.render = "never"\n+++\nText.',
      'toml-inline.md': '+++\ntitle = "Toml inline"\ndate = 2024-03-01\nbuild = { render = "never", list = "never" }\n+++\nText.',
      'toml-link.md': '+++\ntitle = "Toml link"\ndate = 2024-03-01\n[build]\nrender = "link"\n+++\nText.',
      'nested.md': '---\ntitle: Nested\ndate: 2024-03-01\nbuild:\n  metadata:\n    render: never\n  render: link\n---\nText.',
      'note.md': '---\ntitle: Note\ndate: 2024-03-01\nbuild: { list: never, note: "render: never, for reference" }\n---\nText.',
      'params.md': '+++\ntitle = "Params"\ndate = 2024-03-01\n[params]\nrender = "never"\n+++\nText.',
      'folded.md': '---\ntitle: Folded\ndate: 2024-03-01\nbuild:\n  render: >-\n    never\n---\nText.',
      'underscore.md': '---\ntitle: Underscore wins\ndate: 2024-03-01\nbuild:\n  render: always\n_build:\n  render: never\n---\nText.',
      'quoted-key.md': '+++\ntitle = "Quoted key"\ndate = 2024-03-01\n[build]\n"render" = "never"\n+++\nText.',
      'merge.md': '---\ntitle: Merged\ndate: 2024-03-01\nopts: &o\n  render: never\nbuild:\n  <<: *o\n---\nText.',
      'wide-int.md': '+++\ntitle = "Wide int"\ndate = 2024-03-01\nid = 9007199254740993\n[build]\nrender = "never"\n+++\nText.',
      'json.md': '{"title": "Json never", "date": "2024-03-01", "build": {"render": "never", "list": "never"}}\nText.'
    };
    const source = await readMarkdownFolder(mdFolder(posts), {});
    const by = Object.fromEntries(source.posts.map((p) => [p.title, p]));
    for (const t of [
      'Yaml never',
      'Yaml alias',
      'Yaml inline',
      'Yaml false',
      'Toml table',
      'Toml dotted',
      'Toml inline',
      'Json never',
      'Folded',
      'Underscore wins',
      'Quoted key'
    ]) {
      expect([t, by[t].draft]).toEqual([t, true]);
      expect(by[t].draftReason).toBe('its build setting says Hugo never renders it (render: never)');
      expect(by[t].notes.join(' ')).not.toContain('Left out its frontmatter');
    }
    expect(by['Wide int'].draft).toBe(true);
    for (const t of ['Regular', 'List only', 'List alone', 'Toml link', 'Nested', 'Note', 'Params'])
      expect([t, by[t].draft]).toEqual([t, false]);
  });

  it('holds Eleventy content with permalink: false as a draft, saying why, so it gets no page of its own (#5706)', async () => {
    const dir = mdFolder({
      'eleventy.config.js': 'export default function () {}\n',
      'content/posts/control.md': '---\ntitle: Control\ndate: 2025-06-01\npermalink: /news/control/\n---\nPublic story. MARKER-CONTROL',
      'content/posts/hidden.md': '---\ntitle: Not a page\ndate: 2025-06-02\npermalink: false\n---\nInternal story. MARKER-NO-PERMALINK',
      'content/posts/draft.md': '---\ntitle: Explicit draft\ndate: 2025-06-03\ndraft: true\n---\nDraft story.',
      'content/posts/both.md': '---\ntitle: Both\ndate: 2025-06-04\ndraft: true\npermalink: false\n---\nBoth story.',
      'content/posts/unpublished.md': '---\ntitle: Unpublished\ndate: 2025-06-05\npublished: false\n---\nJekyll draft.'
    });
    const source = await readMarkdownFolder(dir, {});
    const by = Object.fromEntries(source.posts.map((p) => [p.title, p]));
    const noPage = 'its permalink is false, so the old site gave it no page of its own';
    expect(['Control', 'Not a page', 'Explicit draft', 'Both', 'Unpublished'].map((t) => [t, by[t].draft, by[t].draftReason])).toEqual([
      ['Control', false, undefined],
      ['Not a page', true, noPage],
      ['Explicit draft', true, undefined],
      ['Both', true, noPage],
      ['Unpublished', true, undefined]
    ]);
    expect(by.Control.oldAddresses).toEqual(['/news/control/']);
    expect(by['Not a page'].oldAddresses).toBeUndefined();
    // The review says why before anything is imported.
    const plan = planPostImport(site(), source, '2026-11-24');
    expect(postImportPreview('r', plan).posts.find((p) => p.title === 'Not a page')).toMatchObject({ draft: true, draftReason: noPage });
    // The exported website has only the control post: no page, sitemap entry, feed item or llms.txt line for the rest.
    const { after } = commit(site(), source);
    const live = publishedState({ ...after, site: { ...after.site, baseUrl: 'https://example.com' } });
    expect(Object.values(live.collections.posts.entries).map((e) => e.title)).toEqual(['Control']);
    const sitemap = generateSitemap(live) ?? '';
    expect(sitemap).toContain('/blog/control/');
    expect(sitemap).not.toMatch(/not-a-page|hidden|both/);
    const rss = generateRssFeed(live) ?? '';
    expect(rss).toContain('MARKER-CONTROL');
    expect(rss).not.toContain('MARKER-NO-PERMALINK');
    const listed = JSON.stringify(listedDocuments(live));
    expect(listed).toContain('Control');
    expect(listed).not.toContain('Not a page');
  });

  it('publishes a Jekyll or Hugo post with permalink: false, which those generators give a page (#5706)', async () => {
    const post = '---\ntitle: Kept\ndate: 2025-06-02\npermalink: false\n---\nText.';
    const jekyll = await readMarkdownFolder(mdFolder({ '_config.yml': 'title: Site\n', '_posts/2025-06-02-kept.md': post }), {});
    const hugo = await readMarkdownFolder(mdFolder({ 'hugo.toml': 'title = "Site"\n', 'content/posts/kept.md': post }), {});
    expect([jekyll, hugo].map((s) => s.posts.map((p) => [p.title, p.draft, p.draftReason]))).toEqual([
      [['Kept', false, undefined]],
      [['Kept', false, undefined]]
    ]);
  });

  it("reads the dates Astro's blog starter writes, and other dates written in words, as the day they name (#3655)", async () => {
    const posts: Record<string, string> = {
      'a.md': "---\ntitle: First\npubDate: 'Jul 08 2022'\nupdatedDate: 'Jul 15 2022'\n---\nText.",
      'b.md': "---\ntitle: Second\npubDate: 'Jul 15 2022'\n---\nText.",
      'c.md': "---\ntitle: Third\npubDate: 'Jul 22 2022'\n---\nText.",
      'd.md': "---\ntitle: Fourth\npubDate: 'Jun 01 2022'\n---\nText.",
      'e.md': "---\ntitle: Fifth\npubDate: 'May 15 2022'\n---\nText.",
      'f.md': '---\ntitle: Comma\ndate: June 1, 2024\n---\nText.',
      'g.md': '---\ntitle: Day first\ndate: 1 June 2024 10:30\n---\nText.',
      'h.md': '---\ntitle: Stamp\ndate: 2024-06-01T10:00:00Z\n---\nText.',
      'i.md': '---\ntitle: Weekday\ndate: "Sat, 01 Jun 2024 23:30:00 -0800"\n---\nText.',
      'j.md': '---\ntitle: Bad day\ndate: Feb 30 2024\n---\nText.',
      'k.md': '---\ntitle: Spring\ndate: last spring\n---\nText.',
      'l.md': '---\ntitle: Marble\ndate: Marble 5 2024\n---\nText.',
      'm.md': '---\ntitle: Not a day\ndate: 2024-01-01\npublishDate: Not June 1, 2024\n---\nText.',
      'n.md': '---\ntitle: Bad clock\ndate: 2024-01-01\npublishDate: June 1, 2024 99:99 +2460\n---\nText.',
      'o.md': '---\ntitle: Word zone\ndate: 2024-01-01\npublishDate: June 1, 2024 10:30 TODO\n---\nText.',
      'p.md': '---\ntitle: Bad published\npublished: Feb 30 2024\n---\nText.',
      'q.md': '---\ntitle: Published day\npublished: Mar 3 2024\n---\nText.'
    };
    const dir = mdFolder(posts);
    const source = await readMarkdownFolder(dir, {});
    const by = Object.fromEntries(source.posts.map((p) => [p.title, p]));
    expect(['First', 'Second', 'Third', 'Fourth', 'Fifth'].map((t) => [by[t].date, by[t].draft])).toEqual([
      ['2022-07-08', false],
      ['2022-07-15', false],
      ['2022-07-22', false],
      ['2022-06-01', false],
      ['2022-05-15', false]
    ]);
    expect(by.First.updatedAt).toBe('2022-07-15');
    expect(['Comma', 'Day first', 'Stamp', 'Weekday'].map((t) => [by[t].date, by[t].draft])).toEqual([
      ['2024-06-01', false],
      ['2024-06-01', false],
      ['2024-06-01', false],
      ['2024-06-01', false]
    ]);
    expect(['Bad day', 'Spring', 'Marble'].map((t) => [by[t].date, by[t].draft])).toEqual([
      [null, true],
      [null, true],
      [null, true]
    ]);
    expect(['Not a day', 'Bad clock', 'Word zone'].map((t) => [by[t].draft, by[t].draftReason])).toEqual([
      [true, expect.stringContaining('is not a date')],
      [true, expect.stringContaining('is not a date')],
      [true, expect.stringContaining('is not a date')]
    ]);
    expect([by['Bad published'].draftReason, by['Published day'].date, by['Published day'].draft]).toEqual([
      'its published “Feb 30 2024” is not a date, such as 2024-03-01',
      '2024-03-03',
      false
    ]);
    expect(by.Spring.draftReason).toBe('its date “last spring” is not a date, such as 2024-03-01');
  });

  it('says what was wrong with a date it could not read, and warns of a file that is not UTF-8', async () => {
    const dir = mkdtempSync(join(scratch, 'md-dates-'));
    writeFileSync(join(dir, 'a-bad-day.md'), '---\ntitle: Bad day\ndate: 2024-02-30\n---\nText.');
    writeFileSync(join(dir, 'b-words.md'), '---\ntitle: Words\ndate: last spring\n---\nText.');
    writeFileSync(join(dir, 'c-none.md'), '---\ntitle: None\n---\nText.');
    writeFileSync(join(dir, 'd-jekyll.md'), '---\ntitle: Jekyll\npublished: true\n---\nText.');
    writeFileSync(join(dir, 'd-true.md'), '---\ntitle: Flagged\ndate: true\n---\nText.');
    // A date in the file's name still dates a post whose date setting can't be read.
    writeFileSync(join(dir, '2024-05-06-named.md'), '---\ntitle: Named\ndate: soon\n---\nText.');
    // "Café" in Windows-1252: é is the one byte 0xE9, which UTF-8 never has alone.
    writeFileSync(
      join(dir, 'e-latin.md'),
      Buffer.concat([Buffer.from('---\ntitle: Latin\ndate: 2024-01-01\n---\nCaf'), Buffer.from([0xe9]), Buffer.from('.')])
    );
    writeFileSync(join(dir, 'g-published.md'), '---\ntitle: Published\npublished: 2024-02-30\n---\nText.');
    // Beside a date that can be read, a published date that can't still keeps the post a draft.
    writeFileSync(join(dir, 'g2-both.md'), '---\ntitle: Both\ndate: 2024-03-01\npublished: 2024-02-30\n---\nText.');
    writeFileSync(join(dir, 'h-utf16.md'), Buffer.from('---\ntitle: Wide\ndate: 2024-01-03\n---\nText.', 'utf16le'));
    writeFileSync(join(dir, 'f-utf8.md'), '\ufeff---\ntitle: Plain\ndate: 2024-01-02\n---\nCafé.');
    const source = await readMarkdownFolder(dir, {});
    expect(source.posts.map((p) => [p.title, p.date, p.draft, p.draftReason])).toEqual([
      ['Named', '2024-05-06', false, undefined],
      ['Bad day', null, true, 'its date “2024-02-30” is not a date, such as 2024-03-01'],
      ['Words', null, true, 'its date “last spring” is not a date, such as 2024-03-01'],
      ['None', null, true, 'it has no publication date'],
      ['Jekyll', null, true, 'it has no publication date'],
      ['Flagged', null, true, 'its date “true” is not a date, such as 2024-03-01'],
      ['Latin', '2024-01-01', false, undefined],
      ['Plain', '2024-01-02', false, undefined],
      ['Published', null, true, 'its published “2024-02-30” is not a date, such as 2024-03-01'],
      ['Both', '2024-03-01', true, 'its published “2024-02-30” is not a date, such as 2024-03-01'],
      ['h utf16', null, true, 'it has no publication date']
    ]);
    expect(source.posts[10].notes).toEqual([expect.stringContaining('not saved as UTF-8')]);
    const [latin, plain] = source.posts.slice(6);
    expect(latin.notes).toEqual([expect.stringContaining('not saved as UTF-8')]);
    expect(text(latin.body)).toEqual(['Caf\ufffd.']);
    expect(plain.notes).toEqual([]);
    expect(text(plain.body)).toEqual(['Café.']);
  });

  it('names the frontmatter settings a post has no place for, and none it reads (#2790)', async () => {
    const source = await readMarkdownFolder(
      mdFolder({
        'a-hugo.md':
          '+++\ntitle = "Hugo gallery sample"\ndate = "2024-04-04"\ndraft = false\ncustom_owner = "ARCHIVE_OWNER_KEEP"\n+++\n{{< gallery >}}\n\nText',
        'b-jekyll.md':
          '---\nlayout: post\ntitle: Jekyll\ndate: 2024-04-05\ncustom_owner: ARCHIVE_OWNER_KEEP\nreviewers: [ann, bo]\nmeta:\n  owner: ann\n---\nText',
        // Every name the import reads a setting from, as one generator or another writes it.
        'c-mapped.md': [
          '---',
          'title: Mapped',
          'slug: mapped',
          'pubDate: 2024-04-06',
          'publishDate: 2024-04-06',
          'lastmod: 2024-04-07',
          'draft: false',
          'summary: A summary.',
          'heroImage: pic.jpg',
          'heroImage_alt: A picture',
          'author: Sam',
          'canonicalUrl: https://example.com/mapped/',
          'noindex: false',
          'category: News',
          'keywords: [a, b]',
          'redirect_from: [/old/]',
          'cover:',
          '  image: other.jpg',
          '---',
          'Text'
        ].join('\n'),
        'd-mdx.mdx': '---\ntitle: MDX\ndate: 2024-04-08\nseries: Spring\n---\nText',
        'e-json.md': '{"title": "JSON", "date": "2024-04-09", "params": {"x": 1}, "weight": 2}\nText'
      }),
      {}
    );
    const notes = Object.fromEntries(source.posts.map((p) => [p.title, p.notes.filter((n) => n.includes('frontmatter'))]));
    expect(notes).toEqual({
      'Hugo gallery sample': ['Left out its frontmatter setting “custom_owner”: a post has no place to keep it.'],
      Jekyll: ['Left out its frontmatter settings “layout”, “custom_owner”, “reviewers”, “meta”: a post has no place to keep them.'],
      Mapped: [],
      MDX: ['Left out its frontmatter setting “series”: a post has no place to keep it.'],
      JSON: ['Left out its frontmatter settings “weight”, “params”: a post has no place to keep them.']
    });
    // The shortcode's own note still stands beside it.
    expect(source.posts[0].notes.some((n) => n.includes('gallery'))).toBe(true);
    expect(source.posts.find((p) => p.title === 'Mapped')!.notes).toEqual([]);
  });

  it('passes over a TOML table and the settings in it, naming the table once (#2790)', async () => {
    const [post] = (
      await readMarkdownFolder(
        mdFolder({
          'a.md':
            '+++\ntitle = "Root"\ndate = "2024-04-04"\n[params]\ndraft = true\ntitle = "Not this"\nnote = """\n[fake]\n"""\n[params.social]\nx = 1\n[[credits]]\nname = "A"\n[[credits]]\nname = "B"\n+++\nText'
        }),
        {}
      )
    ).posts;
    expect([post.title, post.draft, post.notes]).toEqual([
      'Root',
      false,
      ['Left out its frontmatter settings “params”, “credits”: a post has no place to keep them.']
    ]);
    // A value never closed inside a table is the table's: the post's own settings still stand.
    const [open] = (
      await readMarkdownFolder(mdFolder({ 'b.md': '+++\ntitle = "Open"\ndate = "2024-04-04"\n[params]\nx = [1,\n+++\nText' }), {})
    ).posts;
    expect([open.title, open.draft, open.notes]).toEqual([
      'Open',
      false,
      ['Left out its frontmatter setting “params”: a post has no place to keep it.']
    ]);
  });

  it('counts the settings past the first ten, and says no more of one it could not read (#2790)', async () => {
    const long = 'x'.repeat(70);
    const custom = [long, ...Array.from({ length: 11 }, (_, n) => `k${n + 2}`)].map((k) => `${k}: v`).join('\n');
    const [post] = (
      await readMarkdownFolder(
        mdFolder({ 'a.md': `---\ntitle: A\ndate: 2024-04-04\ntwice: 1\nTwice: 2\nparams:\n  x: 1\nParams: other\n${custom}\n---\nText` }),
        {}
      )
    ).posts;
    const named = [`“${'x'.repeat(60)}…”`, ...Array.from({ length: 9 }, (_, n) => `“k${n + 2}”`)];
    expect(post.notes).toEqual([
      'Some of its settings could not be read (line 5: twice is given twice; line 8: params is given twice).',
      `Left out its frontmatter settings ${named.join(', ')}, and 2 more: a post has no place to keep them.`
    ]);
    // The same in JSON: a nested setting given twice is said once.
    const [json] = (
      await readMarkdownFolder(
        mdFolder({ 'a.md': '{"title": "J", "date": "2024-04-04", "params": {"x": 1}, "Params": "other"}\nText' }),
        {}
      )
    ).posts;
    expect(json.notes).toEqual(['Some of its settings could not be read (params is given twice).']);
  });

  it('never reads outside the chosen folder', async () => {
    const dir = markdownFolder();
    const outside = mkdtempSync(join(scratch, 'outside-'));
    writeFileSync(join(outside, 'secret.jpg'), 'secret');
    symlinkSync(join(outside, 'secret.jpg'), join(dir, 'images', 'linked.jpg'));
    symlinkSync(outside, join(dir, 'elsewhere'));
    writeFileSync(
      join(dir, 'escape.md'),
      `---\ntitle: Escape\ndate: 2019-01-01\n---\n![a](../${basename(outside)}/secret.jpg) ![b](images/linked.jpg) ![c](elsewhere/secret.jpg) ![d](%2e%2e/x.jpg) ![e](file:///etc/hosts) ![f](https://example.com/x.jpg)`
    );
    const source = await readMarkdownFolder(dir, {});
    const escape = source.posts.find((p) => p.title === 'Escape')!;
    const keys = escape.body.flatMap((b) => ('assetId' in b ? [b.assetId] : []));
    const media = source.media.filter((m) => keys.includes(m.key));
    expect(media.map((m) => [m.ref, m.path, m.problem])).toEqual([
      ['../' + basename(outside) + '/secret.jpg', undefined, 'its address leads outside the chosen folder'],
      ['images/linked.jpg', undefined, 'it is not in the chosen folder'],
      ['elsewhere/secret.jpg', undefined, 'it is not in the chosen folder'],
      ['%2e%2e/x.jpg', undefined, 'its address leads outside the chosen folder'],
      ['file:///etc/hosts', undefined, 'it is not a file in the chosen folder'],
      ['https://example.com/x.jpg', undefined, 'it is on the web (example.com), and only pictures in the chosen folder are imported']
    ]);
    // A file read for the import is the very file inside the folder, never one a link leads to.
    const real = (await import('node:fs')).realpathSync(dir);
    await expect(readContained(real, join(dir, 'images', 'linked.jpg'), 1000)).rejects.toThrow();
    await expect(readContained(real, join(dir, 'elsewhere', 'secret.jpg'), 1000)).rejects.toThrow(/outside the chosen folder/);
    expect((await readContained(real, join(dir, 'images', 'oven.png'), 1000)).toString()).toBe('png');
    // So is the start of one the review reads to tell a JPEG named .heic from a HEIC photo (#5603).
    await expect(readContainedHead(real, join(dir, 'images', 'linked.jpg'), 2)).rejects.toThrow(/link/);
    await expect(readContainedHead(real, join(dir, 'elsewhere', 'secret.jpg'), 2)).rejects.toThrow(/outside the chosen folder/);
    expect((await readContainedHead(real, join(dir, 'images', 'oven.png'), 2)).toString()).toBe('pn');
    expect((await readContainedHead(real, join(dir, 'images', 'oven.png'), 4096)).toString()).toBe('png');
  });

  it('reads references within the folder only', () => {
    expect(segmentsWithin(['posts'], '../images/a.jpg')).toEqual(['images', 'a.jpg']);
    expect(segmentsWithin([], '../a.jpg')).toBeNull();
    expect(segmentsWithin(['a'], 'b\\..\\..\\c')).toBeNull();
    expect(segmentsWithin([], 'a%2Fb.jpg')).toBeNull();
    expect(segmentsWithin([], 'C:/x.jpg')).toBeNull();
    expect(segmentsWithin(['a'], '/img/x%20y.jpg')).toEqual(['img', 'x y.jpg']);
  });

  it('reads YAML and TOML frontmatter, passing over what it does not need', () => {
    expect(
      readFrontmatter(
        "---\ntitle: 'It''s here'\ndraft: false\ntags: [a, \"b, c\"]\nlist:\n- x\n- y\nnested:\n  a: 1\nsummary: >\n  one\n  two\n---\nBody"
      ).data
    ).toEqual({ title: "It's here", draft: false, tags: ['a', 'b, c'], list: ['x', 'y'], summary: 'one two' });
    const twice = readFrontmatter('---\ntitle: a\ntitle: b\n---\n');
    expect(twice.problems).toEqual(['line 3: title is given twice']);
    expect([twice.data.title, twice.unreadable]).toEqual(['a', ['title']]);
    expect(readFrontmatter('---\nnote: |\n  one\n  two\n---\n').data.note).toBe('one\ntwo');
    expect(readFrontmatter('+++\ntitle = "T"\ndraft = true\n[params]\nx = 1\n+++\nB')).toEqual({
      data: { title: 'T', draft: true },
      problems: [],
      unreadable: [],
      skipped: ['params'],
      body: 'B'
    });
    expect(readFrontmatter('No settings').body).toBe('No settings');
  });

  it('reads lists written over several lines, with trailing commas and comments (#2181)', () => {
    const toml = readFrontmatter(
      '+++\ntags = [ # the topics\n  "hugo",\n  # another\n  "a ] # b", # said\n  \'c\',\n]\ncategories = [\n"News"]\ndraft = true\n+++\nB'
    );
    expect(toml).toEqual({
      data: { tags: ['hugo', 'a ] # b', 'c'], categories: ['News'], draft: true },
      problems: [],
      unreadable: [],
      body: 'B'
    });
    const yaml = readFrontmatter(
      '---\ntags: [\n  hugo,  # said\n  # another\n  "static, sites",\n  C#,\n  it\'s,\n]\nkeywords: [a,\n  b]\ndraft: true\n---\nB'
    );
    expect(yaml).toEqual({
      data: { tags: ['hugo', 'static, sites', 'C#', "it's"], keywords: ['a', 'b'], draft: true },
      problems: [],
      unreadable: [],
      body: 'B'
    });
  });

  it('reads TOML text written over several lines (#2181)', () => {
    const fm = readFrontmatter(
      '+++\nsummary = """\nA "quoted"\\tword, \\\n    run on.\n[not a table]\ndraft = false\n""" # said\nnote = \'\'\'\nC:\\new\n# kept\n\'\'\'\none = """in "quotes\\""""\ndraft = true\n+++\nB'
    );
    expect(fm).toEqual({
      data: {
        summary: 'A "quoted"\tword, run on.\n[not a table]\ndraft = false\n',
        note: 'C:\\new\n# kept\n',
        one: 'in "quotes"',
        draft: true
      },
      problems: [],
      unreadable: [],
      body: 'B'
    });
  });

  it('never takes a draft setting from inside, or loses one after, a value that is never closed (#2181)', () => {
    // A setting where an item should be, or the end of the settings: neither list is closed, whatever follows.
    for (const text of [
      '+++\ntags = [\n"a",\ndraft = false\n]\n+++\n',
      '+++\ntags = [[\ndraft = false\n]]\n+++\n',
      '+++\ntags = [\n"a",\n+++\n',
      '---\ntags: [a,\ndraft: false,\n---\n',
      '---\ntags: [a,\nother: value\n]\n---\n',
      '+++\ntags = {\ndraft = false\n]\n+++\n'
    ]) {
      const fm = readFrontmatter(text);
      expect([fm.data, fm.unreadable], text).toEqual([{}, ['tags', 'draft', 'published']]);
    }
    const words = readFrontmatter('+++\nsummary = """\ndraft = false\n+++\n');
    expect(words.data.draft).toBeUndefined();
    expect(words.unreadable).toEqual(expect.arrayContaining(['summary', 'draft']));
  });

  it('consumes a value over several lines that it does not keep (#2181)', () => {
    const dotted = readFrontmatter('+++\nparams.example = """\n[example]\ndraft = false\n"""\ndraft = true\n+++\n');
    expect([dotted.data, dotted.unreadable]).toEqual([{ draft: true }, ['params']]);
    const nested = readFrontmatter('+++\nmatrix = [\n  [1, 2],\n  ["]"],\n]\ndraft = true\n+++\n');
    expect([nested.data, nested.unreadable]).toEqual([{ draft: true }, ['matrix']]);
    const twice = readFrontmatter('+++\ntitle = "a"\ntitle = """\ndraft = false\n"""\n+++\n');
    expect([twice.data, twice.problems]).toEqual([{ title: 'a' }, ['line 3: title is given twice']]);
    expect(readFrontmatter('+++\nfour = """"a""""\nfive = \'\'\'b\'\'\'\'\'\n+++\n').data).toEqual({ four: '"a"', five: "b''" });
  });

  it('keeps the draft setting around quotes, tags and tables inside a value (#2181)', () => {
    for (const value of [
      '[\n  """\ndraft = false\n[example]\n""",\n]',
      '[\n  { label = "]" },\n  [1, 2],\n]',
      '{ lines = [\n  [1, 2],\n] }',
      '{ example = """\n[hidden]\n""" }',
      '{\n  a = 1,\n}'
    ]) {
      expect(readFrontmatter(`+++\nmeta = ${value}\ndraft = true\n+++\n`).data, value).toEqual({ draft: true });
    }
    expect(readFrontmatter('+++\nmeta = { outer."{key" = "text" }\ndraft = true\nother."}key" = 1\n+++\n').data).toEqual({ draft: true });
    expect(readFrontmatter('+++\nsummary = """a\u2028b\n[example]\n"""\ndraft = true\n+++\n').data.draft).toBe(true);
    expect(readFrontmatter('+++\ndraft = {}\n+++\n').unreadable).toEqual(['draft']);
    for (const name of ['1', '""', '"a\\"b"'])
      expect(readFrontmatter(`+++\n${name} = """\n[example]\n"""\ndraft = true\n+++\n`).data, name).toEqual({ draft: true });
    expect(readFrontmatter('+++\nsummary = """before \\""" after"""\ntags = [\n  "a",# ] said\n  "b",\n]# closing\n+++\n').data).toEqual({
      summary: 'before """ after',
      tags: ['a', 'b']
    });
    expect(readFrontmatter('---\ntags: ["a\\" ]", \'it\'\'s ] # fine\', !!str "c [ d"]\ndraft: true\ntail: g]\n---\n').data).toMatchObject({
      tags: ['a" ]', "it's ] # fine", 'c [ d'],
      draft: true
    });
    // An anchored item is not read, and its quoted bracket still is not the list's.
    expect(readFrontmatter('---\ntags: [&e "f ["]\ndraft: true\ntail: g]\n---\n').data).toEqual({ draft: true, tail: 'g]' });
    const odd = readFrontmatter('+++\npublished = """2025-04-12""" junk\n+++\n');
    expect([odd.data, odd.unreadable]).toEqual([{}, ['published']]);
  });

  it('reads a YAML list opening on the line after its name (#2181)', () => {
    const fm = readFrontmatter('---\ntags:\n  # said\n\n  [\n    hugo,\n    "static-sites",\n  ]\n  # labels\ndraft: true\n---\n');
    expect(fm).toEqual({ data: { tags: ['hugo', 'static-sites'], draft: true }, problems: [], unreadable: [], body: '' });
  });

  it('reads JavaScript front matter’s plain values without running it (#3657)', () => {
    // Declarations, without semicolons, after a pattern holding brackets and quotes; under either name for the language.
    for (const fence of ['---js', '---javascript', '--- js']) {
      expect(
        readFrontmatter(
          `${fence}\nconst re = /[),;}'"]/g\nexport const title = \`It's "here"\`\nlet date = new Date("2023-01-23"), draft = false\nvar tags = ["a", 'b', ""]\nconst order = -2\nconst nothing = null\n---\nBody`
        ),
        fence
      ).toEqual({
        data: { title: 'It\'s "here"', date: '2023-01-23', draft: false, tags: ['a', 'b'], order: '-2' },
        problems: ['its re is set by JavaScript the import can’t read'],
        unreadable: ['re'],
        script: ['re'],
        body: 'Body'
      });
    }
    // An object literal: a method, a value worked out, a nested one, a quoted name.
    expect(
      readFrontmatter(
        '---js\n// The post\n{\n  "title": "Object",\n  permalink(data) { data.page.x = 1; return "/x/"; },\n  date: `${2023}-01-01`,\n  eleventyNavigation: { key: "Home" },\n  draft: true,\n}\n---\n'
      )
    ).toEqual({
      data: { title: 'Object', draft: true },
      problems: ['its permalink is set by JavaScript the import can’t read', 'its date is set by JavaScript the import can’t read'],
      unreadable: ['permalink', 'date', 'eleventynavigation'],
      script: ['permalink', 'date'],
      skipped: ['eleventynavigation'],
      body: ''
    });
    // Code that gives a name a new value, or isn't a declaration, could change a `let` setting, a list, or the draft setting.
    const changing = [
      'let draft = false;\nconst tags = (draft = true, ["news"]);',
      'let draft = false;\nconst init = (() => { for (draft of [true]) {} })();',
      'let draft = false;\nif (ready()) callback();',
      'let draft = false;\nconst tags = ([draft] = [true], ["news"]);',
      '{ draft: false, ...more }',
      "{ draft: false, ['draft']: true }"
    ];
    for (const code of changing) {
      const fm = readFrontmatter(`---js\n${code}\n---\nBody`);
      expect([fm.data.draft, fm.unreadable.includes('draft'), fm.script?.includes('draft'), fm.problems.at(-1), fm.body], code).toEqual([
        undefined,
        true,
        true,
        'it runs JavaScript that could change its settings',
        'Body'
      ]);
    }
    const stale = readFrontmatter(
      '---js\nconst date = "2024-01-01";\nconst draft = false;\nlet title = "Before";\nconst tags = ["a"];\ntags[0] = "b";\ntitle = "After";\n---\n'
    );
    expect([stale.data, stale.script]).toEqual([
      { date: '2024-01-01', draft: false },
      ['title', 'tags', 'published', 'pubdate', 'publishdate', 'published_at']
    ]);
    // A setting declared without a value, or under another spelling, or by a pattern, is no surer.
    expect(
      readFrontmatter('---js\nlet date;\ndate = "2099-01-01";\nconst draft = false;\nconst published = true;\n---\n').script
    ).toContain('date');
    expect(readFrontmatter('---js\nconst { draft } = { draft: true };\nconst Draft = false;\n---\n').unreadable).toContain('draft');
    // Code that runs may change a list or a Date, even a const one, but not a const's plain text.
    const runs = readFrontmatter(
      '---js\nconst title = "T";\nconst tags = ["a"];\nconst date = new Date("2020-01-01");\nconst draft = false;\nconst first = (tags[0] = "b", date.setUTCFullYear(2099));\n---\n'
    );
    expect([runs.data, runs.script]).toEqual([
      { title: 'T', draft: false },
      ['first', 'tags', 'date', 'published', 'pubdate', 'publishdate', 'published_at']
    ]);
    // So may a getter run by taking a value apart, or a name worked out.
    for (const code of [
      'let draft = false;\nconst { title } = { get title() { draft = true; return "T"; } };',
      'let draft = false;\nconst o = { [key()]: 1 };',
      'let draft = false;\nconst x = delete globalThis.y;'
    ]) {
      expect(readFrontmatter(`---js\n${code}\n---\n`).unreadable, code).toContain('draft');
    }
    expect(readFrontmatter('---js\nconst tags = ["a"];\nconst f = () => { tags[0] = "b"; };\nconst x = f();\n---\n').unreadable).toContain(
      'tags'
    );
    // A spread may give again what was written beside it.
    expect(readFrontmatter('---js\n{ title: "T", published: true, ...more }\n---\n').unreadable).toEqual([
      'title',
      'published',
      'draft',
      'date',
      'pubdate',
      'publishdate',
      'published_at'
    ]);
    // Code that runs leaves a const's plain value sure.
    expect(
      readFrontmatter(
        '---js\nconst draft = false;\nconst title = String("T");\nconst permalink = (data) => { data.x = 1; return "/x/"; };\n---\n'
      ).data
    ).toEqual({ draft: false });
    // A function only defined never runs: what it would change stays sure.
    expect(
      readFrontmatter('---js\nlet draft = false;\nconst tags = ["a"];\nconst permalink = (data) => { draft = true; data.x = 1; };\n---\n')
        .data
    ).toEqual({ draft: false, tags: ['a'] });
    // Only the language's own `Date` and `undefined`, and a date JavaScript reads as one.
    expect(
      readFrontmatter(
        '---js\nconst undefined = true;\nconst draft = undefined;\nconst Date = class {};\nconst date = new Date("2024-01-01");\nconst publishDate = new globalThis.Date("2024-01-01oops");\n---\n'
      ).unreadable
    ).toEqual(expect.arrayContaining(['draft', 'date', 'publishdate']));
    for (const text of ['2026-12-15T00:30:00+14:00', '2026-12-13T23:30:00-12:00'])
      expect(readFrontmatter(`---js\nconst publishDate = new Date("${text}");\n---\n`).data, text).toEqual({ publishdate: text });
    for (const text of ['2024-01-01oops', '2099-02-30', '2099-02-30T10:00:00Z', 'January 1, 2099'])
      expect(readFrontmatter(`---js\nconst publishDate = new Date("${text}");\n---\n`).unreadable, text).toEqual(['publishdate']);
    expect(
      readFrontmatter('---js\nimport { flag as undefined } from "./settings.js";\nconst draft = undefined;\n---\n').unreadable
    ).toContain('draft');
    // An object, whole: a semicolon may end it, more code may not; a block of code after a comment is no object.
    expect(readFrontmatter('---js\n{ title: "T", draft: true };\n---\n').data).toEqual({ title: 'T', draft: true });
    expect(readFrontmatter('---js\n/* the post */ { title: "T", draft: true }; // said\n---\n').data).toEqual({ title: 'T', draft: true });
    expect(readFrontmatter('---js\n{ date: "2020-01-01", draft: false }); const draft = true; ({\n---\nBody')).toMatchObject({
      data: {},
      unreadable: ['draft', 'published'],
      body: 'Body'
    });
    expect(readFrontmatter('---js\n// a note\n{ let local = 1; }\nconst title = "After a block";\n---\n').data).toEqual({
      title: 'After a block'
    });
    expect(readFrontmatter('---js\n/* h */ { date: "2020-01-01" }; // note\u2028const draft = true\n---\n').data.draft).toBe(true);
    expect(readFrontmatter('---js\n{ date: "2020-01-01", date: new Date(2099, 0, 1) }\n---\n').script).toEqual(['date']);
    for (const text of ['2099-02-30', '2020-01-01T12:00:00Z '])
      expect(readFrontmatter(`---js\nconst date = new Date("${text}");\n---\n`).unreadable, text).toEqual(['date']);
    expect(readFrontmatter('---js\n{ date: "2020-01-01", date: null }\n---\n').unreadable).toEqual(['date']);
    expect(readFrontmatter(`---js\nconst tags = [${'"a",'.repeat(150000)}];\nconst x = f();\n---\n`).problems).not.toContain(
      'its settings are JavaScript the import can’t read'
    );
    // Plain text, a template or a pattern, beside a function only defined, runs nothing.
    expect(
      readFrontmatter(
        '---js\nconst title = `T`;\nconst re = /x/;\nlet tags = ["a"];\nconst permalink = (data) => { data.x = 1; tags = []; };\n---\n'
      ).data
    ).toEqual({ title: 'T', tags: ['a'] });
    // It ends at the first line opening with `---`, the rest of that line being text; an indented one is the code's.
    expect(readFrontmatter('---js\nconst title = "T";\n--- Lead paragraph\n\n---\n').body).toBe(' Lead paragraph\n\n---\n');
    expect(readFrontmatter('---js\nconst title = "T";\n---    [example]: /path\n').body).toBe('    [example]: /path\n');
    expect(readFrontmatter('---js\nconst summary = `one\n  ---\ntwo`;\n---\nBody')).toMatchObject({
      data: { summary: 'one\n  ---\ntwo' },
      body: 'Body'
    });
    // Nothing in it ever runs, and no depth of code stops the import.
    const g = globalThis as { spy3657?: () => string };
    let calls = 0;
    g.spy3657 = () => String(++calls);
    try {
      expect(readFrontmatter('---js\nconst title = globalThis.spy3657();\n---\n').unreadable).toContain('title');
      expect(readFrontmatter('---js\n{ title: globalThis.spy3657() }\n---\n').unreadable).toEqual(['title']);
      expect(calls).toBe(0);
    } finally {
      delete g.spy3657;
    }
    expect(readFrontmatter(`---js\nconst title = "T";\nconst deep = data${'.x'.repeat(20000)};\n---\nBody`)).toMatchObject({
      data: { title: 'T' },
      script: ['deep', 'draft', 'published', 'date', 'pubdate', 'publishdate', 'published_at'],
      body: 'Body'
    });
    const twice = readFrontmatter('---js\nconst title = "a";\nvar Title = "b";\n---\n');
    expect([twice.data, twice.unreadable, twice.problems]).toEqual([{}, ['title'], ['title is given twice']]);
    expect(readFrontmatter('---js\n{ title: null, Title: "ok" }\n---\n').data).toEqual({ title: 'ok' });
  });

  it('reads the Markdown posts use', () => {
    expect(
      markdownToHtml(
        'Para *em* and __strong__ and snake_case_name.\n\n- a\n  - nested\n- b\n\n```\n<b>code</b>\n```\n\n| A | B |\n|---|---|\n| 1 | 2 |'
      )
    ).toBe(
      '<p>Para <em>em</em> and <strong>strong</strong> and snake_case_name.</p>\n<ul><li>a\n<ul><li>nested</li></ul></li><li>b</li></ul>\n<pre>&lt;b&gt;code&lt;/b&gt;</pre>\n<table><thead><tr><th>A</th><th>B</th></tr></thead><tbody><tr><td>1</td><td>2</td></tr></tbody></table>'
    );
    expect(markdownToHtml('[ref link][r]\n\n[r]: https://example.com/r')).toBe('<p><a href="https://example.com/r">ref link</a></p>');
  });
});

describe('planning an import', () => {
  it('makes the Posts collection with the categories and tags, and keeps old addresses working', async () => {
    const source = await readWordPress(join(wordpressFolder(), 'export.xml'), {});
    const { plan, after } = commit(site(), source);
    expect(plan.collection).toEqual({ id: 'posts', name: 'Posts', route: '/blog/', create: true });
    const posts = after.collections.posts;
    // Each term remembers the WordPress term it was made of: the site and the slug (#6282).
    const of = (label: string, slug: string) => ({ label, wordpressSlug: source.siteKey ? `${source.siteKey} ${slug}` : slug });
    expect(posts.settings.taxonomies).toEqual({
      categories: { label: 'Categories', terms: { news: of('News', 'news'), workshops: of('Workshops', 'workshops') } },
      tags: { label: 'Tags', terms: { bread: of('Bread', 'bread') } }
    });
    const entries = Object.values(posts.entries);
    // The posts' WordPress user is an author profile of the site's directory (#4339), known by the site and their ID.
    const [samId] = Object.keys(after.authors!.authors);
    expect(after.authors!.authors[samId]).toEqual({
      id: samId,
      name: 'Sam Baker',
      slug: 'sam',
      retired: false,
      imported: { kind: 'wordpress', site: 'https://riverside.example', authorId: '1' }
    });
    const sam = [{ authorId: samId }];
    expect(entries.map((e) => [e.title, e.slug, e.publishedAt, e.draft, e.authors])).toEqual([
      ['Winter workshop & tasting', 'winter-workshop', '2019-03-01', false, sam],
      ['Spring menu', 'spring-menu', '2019-04-02', false, sam],
      ['Summer plans', 'summer-plans', '2026-11-24', true, sam]
    ]);
    const [winter, spring] = entries;
    expect(winter.terms).toEqual({ categories: ['news', 'workshops'], tags: ['bread'] });
    expect(winter.featuredImage).toBe('a_img1');
    expect(winter.excerpt).toBe('A hands-on bread workshop.');
    expect(winter.body.find((b) => b.type === 'image')).toEqual({
      type: 'image',
      assetId: 'a_img0',
      alt: 'A fresh loaf',
      caption: 'Fresh from the oven'
    });
    // Links between imported posts go to their entries, each way.
    expect(JSON.stringify(winter.body)).toContain(`{"type":"entry","target":"${spring.id}"}`);
    expect(JSON.stringify(spring.body)).toContain(`{"type":"entry","target":"${winter.id}"}`);
    // The posts' old addresses, then their categories', tag's and author's old archives, each sent to its new one, and
    // the old site's feed to the website's (#3660).
    expect(after.site.redirects).toEqual([
      { from: '/2019/03/winter-workshop/', entryId: winter.id },
      { from: '/2019/04/spring-menu/', entryId: spring.id },
      { from: '/category/news/', custom: true, to: '/blog/category/news/', archiveOf: 'posts' },
      { from: '/category/workshops/', custom: true, to: '/blog/category/workshops/', archiveOf: 'posts' },
      { from: '/tag/bread/', custom: true, to: '/blog/tag/bread/', archiveOf: 'posts' },
      { from: '/author/sam/', custom: true, to: '/blog/author/sam/', archiveOf: 'posts' },
      { from: '/feed/', custom: true, to: '/rss.xml' }
    ]);
    expect(resolveRedirects(after, 'website').live.flatMap((r) => ('to' in r.rule ? [[r.from, r.to]] : []))).toEqual([
      ['/category/news/', '/blog/category/news/'],
      ['/category/workshops/', '/blog/category/workshops/'],
      ['/tag/bread/', '/blog/tag/bread/'],
      ['/author/sam/', '/blog/author/sam/']
    ]);
    expect(validateState(after).filter((d) => d.severity === 'error')).toEqual([]);
    // The draft's missing picture is left out and said.
    expect(plan.missing).toEqual([
      {
        post: 'Summer plans',
        key: 'wp:14',
        picture: 'url:https://riverside.example/wp-content/uploads/2019/05/missing.jpg',
        ref: 'https://riverside.example/wp-content/uploads/2019/05/missing.jpg',
        problem: 'it is not in the chosen folder',
        notFound: true,
        download: 'https://riverside.example/wp-content/uploads/2019/05/missing.jpg'
      }
    ]);
    const preview = postImportPreview('r1', plan);
    // Offered for downloading, from the old site alone (#2131).
    expect(preview.downloads).toEqual({ offered: 1, hosts: ['riverside.example'], from: 'posts', downloaded: 0, failed: 0 });
    expect(preview).toMatchObject({
      id: 'r1',
      kind: 'wordpress',
      source: 'export.xml',
      pictures: 3,
      redirects: 2,
      // The author's archive keeps working. The export names no folder for its categories and tags, and no link shows
      // one, so theirs are WordPress's own: kept, but counted apart as unverified (#6294).
      archiveRedirects: {
        kept: 1,
        pending: 0,
        lost: [],
        unverified: [
          { grouping: 'categories', folder: '/category/', addresses: 2 },
          { grouping: 'tags', folder: '/tag/', addresses: 1 }
        ]
      },
      newTerms: { categories: ['News', 'Workshops'], tags: ['Bread'] },
      problems: []
    });
    expect(preview.posts[0]).toMatchObject({
      title: 'Winter workshop & tasting',
      route: '/blog/winter-workshop/',
      redirectFrom: '/2019/03/winter-workshop/',
      pictures: 2,
      categories: ['News', 'Workshops'],
      tags: ['Bread']
    });
    expect(preview.posts[2].notes).toContain('A picture it shows was not found in the chosen folder, so it was left out.');
  });

  it('numbers a slug that is taken, keeps the collection’s own terms, and skips an old address something holds', async () => {
    const source = await readWordPress(join(wordpressFolder(), 'export.xml'), {});
    const first = commit(site(), source).after;
    // Another site's posts with the same addresses, into a project that already has these and a page at one old address.
    const s = structuredClone(first);
    const other = {
      ...source,
      site: 'https://other.example',
      siteKey: 'https://other.example',
      posts: source.posts.map((p) => ({ ...p, oldPath: p.oldPath === '/2019/04/spring-menu/' ? '/about/' : p.oldPath }))
    };
    const { plan, after } = commit(s, other);
    expect(plan.collection.create).toBe(false);
    expect(plan.posts.some((p) => p.existing)).toBe(false);
    expect(plan.posts.map((p) => [p.slug, p.wantedSlug])).toEqual([
      ['winter-workshop-2', 'winter-workshop'],
      ['spring-menu-2', 'spring-menu'],
      ['summer-plans-2', 'summer-plans']
    ]);
    expect(plan.posts[0].notes).toContain(
      'Its old address (/2019/03/winter-workshop/) can’t keep working, because it is already the old address of “Winter workshop & tasting”.'
    );
    expect(plan.posts[1].notes).toContain('Its old address (/about/) can’t keep working, because it is the address of the page “About”.');
    expect(plan.taxonomies).toBeNull();
    expect(Object.keys(after.collections.posts.entries)).toHaveLength(6);
    expect(validateState(after).filter((d) => d.severity === 'error')).toEqual([]);
  });

  it('recognises the posts of an export imported before, its draft too, and skips them by default (#1519)', async () => {
    const dir = wordpressFolder();
    const { after: first } = commit(site(), await readWordPress(join(dir, 'export.xml'), {}));
    const entries = Object.values(first.collections.posts.entries);
    // Each entry remembers the WordPress post it came from, so a draft with no old address is known again too.
    expect(entries.map((e) => e.imported)).toEqual([
      // With the address each had on the old site, which a move before the first export keeps working (#3093).
      { kind: 'wordpress', site: 'https://riverside.example', postId: '12', address: '/2019/03/winter-workshop/' },
      { kind: 'wordpress', site: 'https://riverside.example', postId: '13', address: '/2019/04/spring-menu/' },
      { kind: 'wordpress', site: 'https://riverside.example', postId: '14' }
    ]);
    const plan = planPostImport(first, await readWordPress(join(dir, 'export.xml'), {}), '2026-11-24');
    expect(plan.problems).toEqual([]);
    expect(plan.posts.map((p) => [p.title, !!p.existing, p.entryId, p.route])).toEqual(
      entries.map((e) => [e.title, true, e.id, `/blog/${e.slug}/`])
    );
    expect(plan.posts.flatMap((p) => p.notes.filter((n) => /old address/.test(n)))).toEqual([]);
    expect(plan.posts.map((p) => p.wantedSlug)).toEqual([undefined, undefined, undefined]);
    const skip = selectPlan(plan, 'skip');
    expect(skip.posts).toEqual([]);
    expect(skip.media).toEqual([]);
    expect(skip.taxonomies).toBeNull();
    expect(planOperations(skip, new Map())).toEqual([]);
    // Both ways of importing are ones the engine takes.
    checkPlan(first, skip);
    expect(skip.problems).toEqual([]);
    const update = selectPlan(plan, 'update');
    checkPlan(first, update);
    expect(update.problems).toEqual([]);
    const preview = postImportPreview('r2', plan);
    expect(preview).toMatchObject({
      existing: 3,
      pictures: 0,
      missing: [],
      newTerms: { categories: [], tags: [] },
      redirects: 0,
      redirectsLost: 0,
      problems: []
    });
    expect(preview.posts.map((p) => p.existing)).toEqual([true, true, true]);
    expect(preview.update).toMatchObject({ pictures: 3, problems: [] });
  });

  it('knows a post or page with no ID or slug again by the ID its query address names (#5559)', async () => {
    // As WordPress's own theme-preview.xml writes them: no wp:post_id or wp:post_name, a `?p=` link and guid that
    // differ in their scheme, a page by its `?page_id=`.
    const noId = (title: string, link: string, guid: string, type = 'post') =>
      `<title>${title}</title><link>${link}</link><guid isPermaLink="false">${guid}</guid><wp:post_type>${type}</wp:post_type><wp:status>publish</wp:status><wp:post_date>2020-01-02 00:00:00</wp:post_date><content:encoded><![CDATA[<p>${title}.</p>]]></content:encoded>`;
    const file = wxr([
      noId('Worth a thousand words', 'https://old.example/?p=19', 'http://old.example/?p=19'),
      noId('Elements', '', 'http://old.example/?p=20'),
      noId('Visit us', 'https://old.example/?page_id=2', 'http://old.example/?page_id=2', 'page'),
      // Never by another site's guid, one another item gives as its own, or one two items both name.
      noId('Borrowed', '', 'https://wordpress.org/?p=31'),
      noId('Shadow', 'https://old.example/?p=41', ''),
      item(41, { title: 'Owner', 'wp:status': 'publish', 'wp:post_date': '2020-01-02 00:00:00' }),
      noId('Twin one', 'https://old.example/?p=50', ''),
      noId('Twin two', 'https://old.example/?p=50', ''),
      // Nor by an address under another folder, which may be another installation, or one naming an attachment or
      // another post type; a link before a guid, and the installation's address without its slash.
      noId('Shop', 'https://old.example/shop/?p=60', ''),
      noId('Gallery', 'https://old.example/?p=61&attachment_id=9', ''),
      noId('Book', 'https://old.example/?post_type=book&p=62', ''),
      noId('Linked', 'https://old.example?p=70', 'https://old.example/?p=71'),
      // One with no address at all, the twelfth post, takes no key a post's ID gives: never the key of post 12.
      noId('Nameless', '', ''),
      item(12, { title: 'First', 'wp:status': 'publish', 'wp:post_date': '2020-01-02 00:00:00' })
    ]);
    const read = (s: ProjectState) => readWordPress(file, readerPages(s), undefined, knownPosts(s), true);
    const source = await read(site());
    expect(source.posts.map((p) => [p.title, p.postId])).toEqual([
      ['Worth a thousand words', '19'],
      ['Elements', '20'],
      ['Borrowed', undefined],
      ['Shadow', undefined],
      ['Owner', '41'],
      ['Twin one', undefined],
      ['Twin two', undefined],
      ['Shop', undefined],
      ['Gallery', undefined],
      ['Book', undefined],
      ['Linked', '70'],
      ['Nameless', undefined],
      ['First', '12']
    ]);
    const first = selectPlan(planPostImport(site(), source, '2026-11-24'), 'skip');
    const again = 'Importing the same file again will add this post again, because the file gives it no ID.';
    expect(first.posts.map((p) => [p.title, p.notes.includes(again)])).toEqual([
      ['Worth a thousand words', false],
      ['Elements', false],
      ['Borrowed', true],
      ['Shadow', true],
      ['Owner', false],
      ['Twin one', true],
      ['Twin two', true],
      ['Shop', true],
      ['Gallery', true],
      ['Book', true],
      ['Linked', false],
      ['Nameless', true],
      ['First', false]
    ]);
    expect(first.posts.flatMap((p) => p.notes.filter((n) => /doesn’t say which website/.test(n)))).toEqual([]);
    const { after } = commit(site(), source);
    // Imported again and skipping what is here, only the posts with no ID come in a second time.
    const plan = planPostImport(after, await read(after), '2026-11-24');
    expect(plan.posts.filter((p) => !p.existing).map((p) => p.title)).toEqual([
      'Borrowed',
      'Shadow',
      'Twin one',
      'Twin two',
      'Shop',
      'Gallery',
      'Book',
      'Nameless'
    ]);
    expect(plan.pages.map((p) => [p.title, !!p.existing])).toEqual([['Visit us', true]]);
    expect(selectPlan(plan, 'skip').pages).toEqual([]);
  });

  it('recognises the posts of a Markdown folder imported before by their files, and skips or updates them (#2241)', async () => {
    const dir = markdownFolder();
    const { after: first } = commit(site(), await readMarkdownFolder(dir, pages(site())));
    const entries = Object.values(first.collections.posts.entries);
    expect(entries.length).toBeGreaterThan(0);
    const plan = planPostImport(first, await readMarkdownFolder(dir, pages(first)), '2026-11-24');
    expect(plan.problems).toEqual([]);
    // Every post is the entry it was imported as before, at its own address: none comes in again with a numbered slug.
    expect(plan.posts.map((p) => [p.title, !!p.existing, p.entryId, p.route])).toEqual(
      entries.map((e) => [e.title, true, e.id, `/blog/${e.slug}/`])
    );
    expect(plan.posts.map((p) => p.wantedSlug)).toEqual(entries.map(() => undefined));
    expect(postImportPreview('r2', plan)).toMatchObject({ kind: 'markdown', existing: entries.length, update: { posts: entries.length } });
    expect(selectPlan(plan, 'skip').posts).toEqual([]);
    // Updating puts each file over its own entry, and adds none.
    const { after } = commit(structuredClone(first), await readMarkdownFolder(dir, pages(first)), 'update');
    expect(Object.keys(after.collections.posts.entries).sort()).toEqual(entries.map((e) => e.id).sort());
    // No problem the first import didn't have (its link to a draft is the folder's own).
    const errors = (s: ProjectState) => validateState(s).filter((d) => d.severity === 'error');
    expect(errors(after)).toEqual(errors(first));
    // A post deleted from the project comes in again as new, beside the others known by their files.
    const gone = structuredClone(first);
    delete gone.collections.posts.entries[entries[0].id];
    const again = planPostImport(gone, await readMarkdownFolder(dir, pages(gone)), '2026-11-24');
    expect(again.posts.map((p) => [!!p.existing, p.entryId === entries[0].id])).toEqual(entries.map((e, i) => [i > 0, false]));
    expect(again.posts.slice(1).map((p) => p.entryId)).toEqual(entries.slice(1).map((e) => e.id));
  });

  it('knows a Markdown post by its file in that folder only, and puts a corrected file over its entry (#2241)', async () => {
    const latin = Buffer.concat([
      Buffer.from('---\ntitle: Latin notes\ndate: 2024-01-01\n---\nCaf'),
      Buffer.from([0xe9]),
      Buffer.from('.')
    ]);
    const files = {
      'content/posts/latin-notes.md': '',
      'content/posts/zero-copy-io.md': '---\ntitle: Zero-copy IO\ndate: 2024-01-02\n---\nFast.'
    };
    const dir = mdFolder(files);
    writeFileSync(join(dir, 'content/posts/latin-notes.md'), latin);
    const { after: first } = commit(site(), await readMarkdownFolder(dir, {}));
    const entries = Object.values(first.collections.posts.entries);
    // The folder is known by a digest of its real path, never the path itself.
    const folder = createHash('sha256').update(realpathSync(dir)).digest('hex').slice(0, 24);
    expect(entries.map((e) => [e.slug, e.imported])).toEqual([
      ['latin-notes', { kind: 'markdown', folder, file: 'content/posts/latin-notes.md' }],
      ['zero-copy-io', { kind: 'markdown', folder, file: 'content/posts/zero-copy-io.md' }]
    ]);
    // The same folder chosen through a link to it is the same folder.
    const alias = join(scratch, `alias-${basename(dir)}`);
    symlinkSync(dir, alias);
    expect(planPostImport(first, await readMarkdownFolder(alias, {}), '2026-11-24').posts.map((p) => p.entryId)).toEqual(
      entries.map((e) => e.id)
    );
    // Another folder with the same files is another source: its posts are new, beside the first folder's.
    const other = mdFolder(files);
    writeFileSync(join(other, 'content/posts/latin-notes.md'), latin);
    const elsewhere = planPostImport(first, await readMarkdownFolder(other, {}), '2026-11-24');
    expect(elsewhere.posts.map((p) => [!!p.existing, p.slug])).toEqual([
      [false, 'latin-notes-2'],
      [false, 'zero-copy-io-2']
    ]);
    // The file saved as UTF-8, as its note asks, and imported again, with a new title and slug: it is known by its file,
    // and put over its own entry, which keeps its address.
    writeFileSync(
      join(dir, 'content/posts/latin-notes.md'),
      '---\ntitle: Notes in Latin-1\nslug: notes-latin\ndate: 2024-01-01\n---\nCafé.'
    );
    const { after } = commit(structuredClone(first), await readMarkdownFolder(dir, {}), 'update');
    expect(Object.keys(after.collections.posts.entries)).toEqual(entries.map((e) => e.id));
    const fixed = after.collections.posts.entries[entries[0].id];
    expect([fixed.title, fixed.slug, text(fixed.body)]).toEqual(['Notes in Latin-1', 'latin-notes', ['Café.']]);
    // A file whose text can't be read this time never empties its entry.
    writeFileSync(
      join(dir, 'content/posts/zero-copy-io.md'),
      `---\ntitle: Zero-copy IO\ndate: 2024-01-02\n---\n${'[x][r] '.repeat(60_000)}\n\n[r]: https://example.org/${'a'.repeat(2000)}`
    );
    const plan = planPostImport(after, await readMarkdownFolder(dir, {}), '2026-11-24');
    expect(plan.posts.map((p) => [p.title, p.existing])).toEqual([
      ['Notes in Latin-1', { draft: false }],
      ['Zero-copy IO', { draft: false, unread: true }]
    ]);
    expect(selectPlan(plan, 'update').posts.map((p) => p.title)).toEqual(['Notes in Latin-1']);
  });

  it('takes only a folder digest and a relative path in it as where a Markdown post came from (#2241)', async () => {
    const create = (imported: unknown) =>
      validateOperation({ type: 'entry.create', collectionId: 'posts', entryId: 'en_mdpost1', title: 'Post', imported });
    const folder = '0123456789abcdef01234567';
    expect(create({ kind: 'markdown', folder, file: 'content/posts/a.md' })).toMatchObject({
      ok: true,
      op: { imported: { kind: 'markdown', folder, file: 'content/posts/a.md' } }
    });
    for (const bad of [
      { folder: 'nope', file: 'a.md' },
      { folder, file: '' },
      { folder, file: '../a.md' },
      { folder, file: '/a.md' },
      { folder, file: 'a\\b.md' },
      { folder, file: 'a//b.md' }
    ])
      expect(create({ kind: 'markdown', ...bad })).toMatchObject({ ok: false });
    // One damaged by hand is said, and a later import brings its file as a new post.
    const { after: state } = commit(
      site(),
      await readMarkdownFolder(mdFolder({ 'a.md': '---\ntitle: A\ndate: 2024-01-01\n---\nText' }), {})
    );
    expect(validateState(state).filter((d) => d.code === 'ENTRY_SOURCE_INVALID')).toEqual([]);
    const [entry] = Object.values(state.collections.posts.entries);
    (entry as { imported?: unknown }).imported = { kind: 'markdown', folder, file: '../a.md' };
    expect(
      validateState(state)
        .filter((d) => d.code === 'ENTRY_SOURCE_INVALID')
        .map((d) => d.site)
    ).toEqual(['imported']);
  });

  it('never puts a post whose text could not be read over the one already here', async () => {
    const dir = wordpressFolder();
    const { after: first } = commit(site(), await readWordPress(join(dir, 'export.xml'), {}));
    const source = await readWordPress(join(dir, 'export.xml'), {});
    Object.assign(source.posts[0], { unread: true, body: [] });
    const plan = planPostImport(first, source, '2026-11-24');
    // Its byline credits the profile the first import made (#4339), which updating keeps either way.
    expect(plan.posts[0].existing).toEqual({ draft: false, unread: true, keepCredits: true });
    expect(plan.posts[0].notes).toContain('Its text could not be read this time, so updating leaves the post already here as it is.');
    expect(selectPlan(plan, 'update').posts.map((p) => p.title)).toEqual(['Spring menu', 'Summer plans']);
  });

  it('updates from an export that leaves posts out: links to them go to their entries, a featured picture it lacks stays', async () => {
    const dir = wordpressFolder();
    const { after: first } = commit(site(), await readWordPress(join(dir, 'export.xml'), {}));
    const [winter, spring] = Object.values(first.collections.posts.entries);
    expect(winter.featuredImage).toBeDefined();
    // A later export with neither Spring menu nor the Snow day picture Winter's featured picture is.
    const xml = readFileSync(join(dir, 'export.xml'), 'utf8').replace(
      /<item>(?:(?!<\/item>)[\s\S])*<title><!\[CDATA\[(?:Spring menu|Snow day)\]\]><\/title>[\s\S]*?<\/item>/g,
      ''
    );
    writeFileSync(join(dir, 'later.xml'), xml);
    const source = await readWordPress(join(dir, 'later.xml'), {}, undefined, knownPosts(first));
    expect(source.posts.map((p) => p.title)).toEqual(['Winter workshop & tasting', 'Summer plans']);
    expect(source.posts[0].featuredLost).toBe(true);
    // Its link to Spring menu, which this export leaves out, goes to the entry it was imported as.
    expect(JSON.stringify(source.posts[0].body)).toContain(`{"type":"entry","target":"${spring.id}"}`);
    expect(source.posts[0].notes).not.toContain('A link still goes to the old site.');
    const { after } = commit(structuredClone(first), source, 'update');
    const w = after.collections.posts.entries[winter.id];
    expect(w.featuredImage).toBe(winter.featuredImage);
    expect(JSON.stringify(w.body)).toContain(`{"type":"entry","target":"${spring.id}"}`);
    expect(validateState(after).filter((d) => d.severity === 'error')).toEqual([]);
  });

  it('gives a post known by its ID its own entry, whatever an earlier row at its old address says', async () => {
    const dir = wordpressFolder();
    const { after: first } = commit(site(), await readWordPress(join(dir, 'export.xml'), {}));
    const winter = Object.values(first.collections.posts.entries)[0];
    const source = await readWordPress(join(dir, 'export.xml'), {});
    // A row with no ID at Winter's old address, read before Winter itself, which has moved.
    source.posts[0].oldPath = '/2019/03/winter-moved/';
    source.posts.unshift({
      key: 'wp:x',
      from: 'Stray',
      title: 'Stray',
      slug: 'stray',
      date: '2019-01-01',
      draft: false,
      categories: [],
      tags: [],
      body: [],
      oldPath: '/2019/03/winter-workshop/',
      notes: []
    });
    const plan = planPostImport(first, source, '2026-11-24');
    expect(plan.posts.map((p) => [p.title, p.existing ? p.entryId : null])).toEqual([
      ['Stray', null],
      ['Winter workshop & tasting', winter.id],
      ['Spring menu', expect.any(String)],
      ['Summer plans', expect.any(String)]
    ]);
  });

  it('never takes a post written in the project, at the address a WordPress post had, for that post', async () => {
    const s = site();
    const made = applyOperations(s, [
      { type: 'collection.create', collectionId: 'posts' },
      { type: 'entry.create', collectionId: 'posts', title: 'Our news', slug: 'news', draft: false }
    ]).state;
    const source = await readWordPress(join(wordpressFolder(), 'export.xml'), {});
    source.posts[0].oldPath = '/blog/news/';
    const plan = planPostImport(made, source, '2026-11-24');
    expect(plan.posts.some((p) => p.existing)).toBe(false);
  });

  it('keeps a post’s date when the export has none, takes a newer one, and warns of a link updating makes a draft', async () => {
    const dir = wordpressFolder();
    const { after: first } = commit(site(), await readWordPress(join(dir, 'export.xml'), {}));
    const [winter, spring] = Object.values(first.collections.posts.entries);
    const source = await readWordPress(join(dir, 'export.xml'), {});
    // Winter's date can't be read; Spring menu is a draft at the source now, with a new date.
    source.posts[0].date = null;
    Object.assign(source.posts[1], { draft: true, draftReason: 'it is a draft', date: '2019-04-09' });
    const plan = planPostImport(first, source, '2026-11-24');
    expect(plan.posts[0].date).toBe(winter.publishedAt);
    expect(plan.posts[0].dateAssigned).toBeUndefined();
    // Winter links to Spring menu, which stays published when skipped, and becomes a draft when updated: said once.
    expect(plan.posts[0].notes.filter((n) => n.includes('a draft'))).toEqual([
      'It links to “Spring menu”, which updating the posts already here makes a draft: publish that post, or change the link, before the website is exported.'
    ]);
    const { after } = commit(structuredClone(first), source, 'update');
    expect(after.collections.posts.entries[winter.id].publishedAt).toBe(winter.publishedAt);
    expect(after.collections.posts.entries[spring.id]).toMatchObject({ publishedAt: '2019-04-09', draft: true });
    // A saved date the engine would refuse is never written back.
    const damaged = structuredClone(first);
    damaged.collections.posts.entries[winter.id].publishedAt = 'someday';
    const again = await readWordPress(join(dir, 'export.xml'), {});
    again.posts[0].date = null;
    const ops = planOperations(selectPlan(planPostImport(damaged, again, '2026-11-24'), 'update'), new Map());
    expect(ops.find((o) => o.type === 'entry.update' && o.entryId === winter.id)).not.toHaveProperty('publishedAt');
  });

  it('names the post updating makes a draft by its entry, so keeping that post settles the note of a text the same as the export’s (#6316)', async () => {
    const dir = wordpressFolder();
    const { after: first } = commit(site(), await readWordPress(join(dir, 'export.xml'), {}));
    const [winter, spring] = Object.values(first.collections.posts.entries);
    const source = await readWordPress(join(dir, 'export.xml'), {});
    // Only Spring menu changes: a draft at the source now. Winter, which links to it, is as the export has it.
    Object.assign(source.posts[1], { draft: true, draftReason: 'its position was filled' });
    const plan = planPostImport(first, source, '2026-11-24');
    const updates =
      'It links to “Spring menu”, which updating the posts already here makes a draft: publish that post, or change the link, before the website is exported.';
    expect(plan.posts[0].notes).toContain(updates);
    expect(plan.draftPostLinkNotes).toEqual({
      [spring.id]: {
        updates,
        isDraft: 'It links to “Spring menu”, which is a draft: publish that post, or change the link, before the website is exported.'
      }
    });
    // The preview carries them, for the review to name Winter before the update and settle it as posts are kept.
    expect(updateLinkNotes(plan.draftPostLinkNotes)).toEqual(new Set([updates]));
    // Updated, Winter says so; with Spring menu kept as it is, it stays published, and the note goes.
    const winterIn = (x: ReturnType<typeof selectPlan>) => x.posts.find((p) => p.entryId === winter.id)!;
    expect(winterIn(selectPlan(plan, 'update')).notes).toContain(updates);
    expect(winterIn(selectPlan(plan, 'update', new Set([spring.id]))).notes).not.toContain(updates);
    // Keeping Winter itself leaves Spring menu updated: Winter is left out of the update, its link still to a draft.
    expect(selectPlan(plan, 'update', new Set([winter.id])).posts.some((p) => p.entryId === winter.id)).toBe(false);
  });

  it('says a post that is a draft here stays one when the update that would publish it keeps it (#6316)', async () => {
    const dir = wordpressFolder();
    const { after: first } = commit(site(), await readWordPress(join(dir, 'export.xml'), {}));
    const [winter, spring] = Object.values(first.collections.posts.entries);
    const s = structuredClone(first);
    s.collections.posts.entries[spring.id].draft = true;
    const plan = planPostImport(s, await readWordPress(join(dir, 'export.xml'), {}), '2026-11-24');
    const unless =
      'It links to “Spring menu”, which is a draft unless the posts already here are updated: publish that post, or change the link, before the website is exported.';
    const isDraft = 'It links to “Spring menu”, which is a draft: publish that post, or change the link, before the website is exported.';
    expect(plan.draftPostLinkNotes).toEqual({ [spring.id]: { unless, isDraft } });
    const winterIn = (x: ReturnType<typeof selectPlan>) => x.posts.find((p) => p.entryId === winter.id)!;
    expect(winterIn(selectPlan(plan, 'update')).notes).toContain(unless);
    const kept = winterIn(selectPlan(plan, 'update', new Set([spring.id]))).notes;
    expect([kept.includes(unless), kept.includes(isDraft)]).toEqual([false, true]);
    // Only a note updating brings lifts a text the same as the export's into the review's list to check.
    expect(updateLinkNotes(plan.draftPostLinkNotes).size).toBe(0);
  });

  it('gives a new post’s grouping the room a post already here would have taken', async () => {
    const dir = wordpressFolder();
    const { after: first } = commit(site(), await readWordPress(join(dir, 'export.xml'), {}));
    const s = structuredClone(first);
    const posts = s.collections.posts;
    // Nine groupings of its own, and neither categories nor tags: room for one more.
    posts.settings.taxonomies = Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`g${i}`, { label: `Group ${i}`, terms: {} }]));
    for (const e of Object.values(posts.entries)) e.terms = {};
    const source = await readWordPress(join(dir, 'export.xml'), {});
    source.posts.push({
      key: 'wp:20',
      postId: '20',
      from: 'Autumn',
      title: 'Autumn',
      slug: 'autumn',
      date: '2019-09-01',
      draft: false,
      categories: [],
      tags: [{ label: 'Fresh' }],
      body: [],
      notes: []
    });
    const plan = selectPlan(planPostImport(s, source, '2026-11-24'), 'skip');
    expect(plan.posts.map((p) => [p.title, p.terms])).toEqual([['Autumn', { tags: ['fresh'] }]]);
    expect(Object.keys(plan.taxonomies ?? {})).toContain('tags');
  });

  it('knows a post with no ID by an old address kept for a post of its site, never by one kept for a post written here', async () => {
    const dir = wordpressFolder();
    const { after: first } = commit(site(), await readWordPress(join(dir, 'export.xml'), {}));
    const winter = Object.values(first.collections.posts.entries)[0];
    const source = await readWordPress(join(dir, 'export.xml'), {});
    delete source.posts[0].postId;
    expect(planPostImport(first, source, '2026-11-24').posts[0]).toMatchObject({ existing: { draft: false }, entryId: winter.id });
    // An entry that does not say where it came from is never known again, by its old address or its own.
    const local = structuredClone(first);
    for (const e of Object.values(local.collections.posts.entries)) delete e.imported;
    expect(planPostImport(local, await readWordPress(join(dir, 'export.xml'), {}), '2026-11-24').posts.some((p) => p.existing)).toBe(false);
  });

  it('links to the posts an export leaves out by ID only within the site’s own installation, never by their address here', async () => {
    const dir = wordpressFolder();
    // The site lives under /a/ on its host.
    const at = (xml: string) =>
      xml.replace(
        '<wp:base_blog_url>https://riverside.example</wp:base_blog_url>',
        '<wp:base_blog_url>https://riverside.example/a</wp:base_blog_url>'
      );
    writeFileSync(join(dir, 'a.xml'), at(readFileSync(join(dir, 'export.xml'), 'utf8')));
    const { after: first } = commit(site(), await readWordPress(join(dir, 'a.xml'), {}));
    const spring = Object.values(first.collections.posts.entries)[1];
    const withLink = (href: string, state = first, site = at) => {
      const xml = site(readFileSync(join(dir, 'export.xml'), 'utf8'))
        .replace(/<item>(?:(?!<\/item>)[\s\S])*<title><!\[CDATA\[Spring menu\]\]><\/title>[\s\S]*?<\/item>/, '')
        .replace('https://riverside.example/2019/04/spring-menu/', href);
      writeFileSync(join(dir, 'later.xml'), xml);
      return readWordPress(join(dir, 'later.xml'), {}, undefined, knownPosts(state)).then((src) => JSON.stringify(src.posts[0].body));
    };
    const entry = `{"type":"entry","target":"${spring.id}"}`;
    expect(await withLink('https://riverside.example/a/?p=13')).toContain(entry);
    expect(await withLink('https://riverside.example/a/index.php?p=13')).toContain(entry);
    // Its query goes with it, as a link to a post the export brings keeps its own.
    expect(await withLink('https://riverside.example/a/?p=13&amp;utm_source=news')).toContain(
      `{"type":"entry","target":"${spring.id}","query":"?utm_source=news"}`
    );
    // Another installation on the same host, beside it or under it, has a post 13 of its own.
    expect(await withLink('https://riverside.example/b/?p=13')).not.toContain(entry);
    expect(await withLink('https://riverside.example/a/team/?p=13')).not.toContain(entry);
    // Its address here is no address of the old site: something else may have had it there.
    expect(await withLink(`https://riverside.example/a/blog/${spring.slug}/`)).not.toContain(entry);
    const root = commit(site(), await readWordPress(join(dir, 'export.xml'), {})).after;
    const rootSpring = Object.values(root.collections.posts.entries)[1];
    expect(await withLink(`https://riverside.example/blog/${rootSpring.slug}/`, root, (x) => x)).not.toContain(rootSpring.id);
  });

  it('brings only the new posts, linking them to the posts already here, or updates those in place', async () => {
    const dir = wordpressFolder();
    const { after: first } = commit(site(), await readWordPress(join(dir, 'export.xml'), {}));
    const [winter, spring, summer] = Object.values(first.collections.posts.entries);
    const later = async () => {
      const source = await readWordPress(join(dir, 'export.xml'), {});
      const [w] = source.posts;
      w.title = 'Winter workshop, revised';
      w.body = [{ type: 'p', spans: [{ text: 'New words.' }] }];
      w.tags = [];
      delete w.excerpt;
      // A post written since, linking to one imported before.
      source.posts.push({
        key: 'wp:20',
        postId: '20',
        from: 'Autumn',
        title: 'Autumn',
        slug: 'autumn',
        date: '2019-09-01',
        draft: false,
        categories: [{ label: 'Harvest' }],
        tags: [],
        body: [{ type: 'p', spans: [{ text: 'See ' }, { text: 'winter', link: { type: 'entry', target: 'post:wp:12' } }] }],
        oldPath: '/2019/09/autumn/',
        notes: []
      });
      return source;
    };

    const skipped = commit(structuredClone(first), await later());
    expect(skipped.plan.posts.map((p) => p.title)).toEqual(['Autumn']);
    let posts = skipped.after.collections.posts;
    expect(Object.keys(posts.entries)).toHaveLength(4);
    expect(posts.entries[winter.id]).toEqual(winter);
    const autumn = Object.values(posts.entries).find((e) => e.title === 'Autumn')!;
    expect(autumn.imported).toEqual({ kind: 'wordpress', site: 'https://riverside.example', postId: '20', address: '/2019/09/autumn/' });
    expect(JSON.stringify(autumn.body)).toContain(`{"type":"entry","target":"${winter.id}"}`);
    expect(skipped.plan.newTerms).toEqual({ categories: ['Harvest'], tags: [] });
    // The new post's old address alone: the old archive and feed addresses kept the first time are kept once.
    expect(skipped.after.site.redirects).toHaveLength(8);
    expect(skipped.plan.archiveRedirects).toEqual([]);
    expect(validateState(skipped.after).filter((d) => d.severity === 'error')).toEqual([]);

    const updated = commit(structuredClone(first), await later(), 'update');
    posts = updated.after.collections.posts;
    expect(Object.keys(posts.entries)).toHaveLength(4);
    const w = posts.entries[winter.id];
    // The source's own details change; the address, the old address and the draft stay SiteOrigin Studio's.
    expect([w.title, w.slug, w.draft, w.excerpt, w.terms, text(w.body)]).toEqual([
      'Winter workshop, revised',
      winter.slug,
      false,
      undefined,
      { categories: ['news', 'workshops'] },
      ['New words.']
    ]);
    expect(w.featuredImage).toBeDefined();
    expect(posts.entries[spring.id].slug).toBe(spring.slug);
    expect(posts.entries[summer.id].draft).toBe(true);
    expect(updated.after.site.redirects).toHaveLength(8);
    expect(validateState(updated.after).filter((d) => d.severity === 'error')).toEqual([]);
  });

  it('stops when the blog’s address is taken, with the reason', async () => {
    const s = site();
    const about = Object.values(s.pages).find((p) => p.route === '/about/')!;
    about.route = '/blog/';
    const source = await readWordPress(join(wordpressFolder(), 'export.xml'), {});
    expect(planPostImport(s, source).problems).toEqual([
      'The posts would go to /blog/, which is the address of the page “About”. Move that first, then import again.'
    ]);
  });

  it('plans a Markdown folder: drafts stay drafts, pictures shared by posts are one', async () => {
    const source = await readMarkdownFolder(markdownFolder(), pages(site()));
    const { plan, after } = commit(site(), source);
    const entries = Object.values(after.collections.posts.entries);
    expect(entries.map((e) => [e.title, e.slug, e.draft])).toEqual([
      ['Open day: meet the bakers', 'open-day', false],
      ['Broken setting', 'bad-draft', true],
      ['A note without settings', 'no-settings', true],
      ['Winter hours', 'winter-hours', true]
    ]);
    expect(after.collections.posts.settings.taxonomies.categories.terms).toEqual({ events: { label: 'Events' }, news: { label: 'News' } });
    expect(after.site.redirects).toBeUndefined();
    expect(plan.media.map((m) => m.ref)).toEqual(['images/oven.png', 'snow.jpg']);
    // The published open day links to a post that arrives as a draft: the review says so.
    expect(plan.posts[0].notes).toContain(
      'It links to “Winter hours”, which arrives as a draft: publish that post, or change the link, before the website is exported.'
    );
    // Project health says so too, as the one problem the import leaves: the website export stops on it.
    expect(
      validateState(after)
        .filter((d) => d.severity === 'error')
        .map((d) => d.code)
    ).toEqual(['LINK_TO_DRAFT']);
  });
});

describe('planning an import from a read it may spend', () => {
  const post = (key: string, over: Partial<SourcePost> = {}): SourcePost => ({
    key,
    from: key,
    title: key,
    slug: '',
    date: '2020-01-01',
    draft: false,
    categories: [],
    tags: [],
    body: [{ type: 'p', spans: [{ text: 'Words' }] }],
    notes: [],
    ...over
  });
  const src = (posts: SourcePost[]): ParsedSource => ({
    kind: 'markdown',
    label: 'posts',
    pictures: folderLookup('/x', '/x').origin,
    posts,
    media: [],
    skipped: []
  });
  /** A plan's JSON with each entry ID it made named by its post's key, so two plans of one source compare whole. */
  const byKey = (plan: ReturnType<typeof planPostImport>) => {
    let text = JSON.stringify(plan);
    for (const p of plan.posts) text = text.replaceAll(p.entryId, `entry:${p.key}`);
    // And each author profile it makes (#4339) by the WordPress user it is made from.
    for (const a of plan.authors ?? []) text = text.replaceAll(a.authorId, `author:${a.imported.authorId}`);
    return text;
  };

  it('marks a featured picture left out as one, through to the review, and says so in the note the review recognises (#5953)', () => {
    const plan = planPostImport(site(), src([post('a', { title: 'Pictured', featured: 'gone.jpg' })]), '2026-11-24');
    expect(plan.missing).toEqual([expect.objectContaining({ post: 'Pictured', ref: 'gone.jpg', featured: true })]);
    expect(postImportPreview('r', plan).missing).toEqual([
      { post: 'Pictured', ref: 'gone.jpg', problem: 'it was not found', featured: true }
    ]);
    const note = plan.posts[0].notes.find(isFeaturedLeftNote);
    expect(note).toBe(featuredLeftNote('gone.jpg', 'it was not found'));
  });

  it('makes the same plan whether or not it may let go of the posts’ text as read, and lets go of it only when told', async () => {
    for (const read of [
      () => readWordPress(join(wordpressFolder(), 'export.xml'), {}),
      () => readMarkdownFolder(markdownFolder(), pages(site()))
    ]) {
      const kept = await read();
      const spent = structuredClone(kept);
      const before = structuredClone(kept);
      const plain = planPostImport(site(), kept, '2026-11-24');
      const consumed = planPostImport(site(), spent, '2026-11-24', { consume: true });
      expect(byKey(consumed)).toBe(byKey(plain));
      expect(postImportPreview('r', consumed)).toEqual(postImportPreview('r', plain));
      // Without `consume` the read is the caller's still; with it, only its text is gone.
      expect(kept).toEqual(before);
      expect(spent.posts.map((p) => p.body)).toEqual(spent.posts.map(() => []));
      expect(spent.posts.map(({ body: _b, ...p }) => p)).toEqual(before.posts.map(({ body: _b, ...p }) => p));
    }
  });

  it('still tells a published post that it links to one arriving as a draft, from the text as read', () => {
    const big = 'w'.repeat(MAX_ENTRY_CHARS + 1);
    const link = (target: string) => ({
      type: 'p' as const,
      spans: [{ text: 'see', link: { type: 'entry' as const, target: `post:${target}` } }]
    });
    const posts = [
      post('a', { body: [link('b'), link('b'), link('c'), link('d')] }),
      post('b', { body: [{ type: 'p', spans: [{ text: big }] }] }),
      post('c', { draft: true }),
      post('d')
    ];
    const plain = planPostImport(site(), src(structuredClone(posts)), '2026-11-24');
    const consumed = planPostImport(site(), src(structuredClone(posts)), '2026-11-24', { consume: true });
    expect(consumed.posts[0].notes).toEqual(plain.posts[0].notes);
    // Each draft it links to named once, in the order linked; the published one not at all.
    expect(consumed.posts[0].notes.filter((n) => n.startsWith('It links to'))).toEqual(
      ['b', 'c'].map(
        (t) => `It links to “${t}”, which arrives as a draft: publish that post, or change the link, before the website is exported.`
      )
    );
  });
});

describe('the review kept on disk', () => {
  it('reads back exactly the plan the review was made from, and the import it makes is the same', async () => {
    const source = await readWordPress(join(wordpressFolder(), 'export.xml'), {});
    const plan = planPostImport(site(), source, '2026-11-24');
    const root = mkdtempSync(join(scratch, 'reviews-'));
    const stored = await storePlan(plan, root);
    expect(readdirSync(root)).toEqual([basename(stored.dir)]);
    // Only this app's user can read it (Windows keeps no such modes).
    if (process.platform !== 'win32') {
      expect(statSync(stored.dir).mode & 0o777).toBe(0o700);
      expect(statSync(stored.file).mode & 0o777).toBe(0o600);
    }
    const back = await loadPlan<typeof plan>(stored);
    expect(back).toStrictEqual(plan);
    const ids = new Map(plan.media.map((m) => [m.key, `a_${m.key}`]));
    expect(planOperations(back, ids)).toStrictEqual(planOperations(plan, ids));
    await dropPlan(stored);
    expect(readdirSync(root)).toEqual([]);
    // Gone already: fine.
    await dropPlan(stored);
  });

  it('refuses a plan whose file changed, grew, shrank or went, and leaves nothing when it cannot be written', async () => {
    const root = mkdtempSync(join(scratch, 'reviews-'));
    const plan = { posts: [{ title: 'A post’s “title”', body: [{ type: 'p', spans: [{ text: 'x'.repeat(5000) }] }] }] };
    const changed = await storePlan(plan, root);
    const bytes = readFileSync(changed.file);
    bytes[bytes.length - 1] ^= 1;
    writeFileSync(changed.file, bytes);
    await expect(loadPlan(changed)).rejects.toThrow('changed on disk');
    const grown = await storePlan(plan, root);
    writeFileSync(grown.file, Buffer.concat([readFileSync(grown.file), Buffer.from('more')]));
    await expect(loadPlan(grown)).rejects.toThrow('changed on disk');
    const shrunk = await storePlan(plan, root);
    writeFileSync(shrunk.file, readFileSync(shrunk.file).subarray(0, 10));
    await expect(loadPlan(shrunk)).rejects.toThrow('changed on disk');
    const gone = await storePlan(plan, root);
    rmSync(gone.dir, { recursive: true });
    await expect(loadPlan(gone)).rejects.toThrow();
    for (const s of [changed, grown, shrunk]) await dropPlan(s);
    expect(readdirSync(root)).toEqual([]);
    // A plan that can't be written (a function is no plan) leaves no folder behind, nor one whose file can't be.
    await expect(storePlan({ f: () => 1 }, root)).rejects.toThrow();
    expect(readdirSync(root)).toEqual([]);
    const full = vi.spyOn(fsp, 'writeFile').mockRejectedValueOnce(Object.assign(new Error('no space'), { code: 'ENOSPC' }));
    await expect(storePlan(plan, root)).rejects.toThrow('no space');
    full.mockRestore();
    expect(readdirSync(root)).toEqual([]);
  });

  it('sweeps what an earlier run left, and makes the folder it keeps plans in when there is none', async () => {
    const root = join(mkdtempSync(join(scratch, 'reviews-')), 'post-reviews');
    const a = await storePlan({ a: 1 }, root);
    const b = await storePlan({ b: 2 }, root);
    expect(readdirSync(root).sort()).toEqual([basename(a.dir), basename(b.dir)].sort());
    await sweepPlans(root);
    expect(readdirSync(root)).toEqual([]);
    // Nothing to sweep: fine.
    await sweepPlans(join(root, 'none'));
  });
});

describe('the import reader process', () => {
  function fakeWorker(answer: (m: ReadRequest, w: { reply: (r: ReadReply) => void; exit: () => void }) => void) {
    const spawned: Array<{ killed: boolean }> = [];
    const spawn = (): ReaderHandle => {
      const listeners: Record<string, Array<(x: unknown) => void>> = {};
      const state = { killed: false };
      spawned.push(state);
      const emit = (e: string, x?: unknown) => (listeners[e] ?? []).forEach((l) => l(x));
      return {
        postMessage: (m) => setTimeout(() => answer(m, { reply: (r) => emit('message', r), exit: () => emit('exit', 1) })),
        on: (e: string, l: (x: never) => void) => ((listeners[e] ??= []).push(l as (x: unknown) => void), undefined),
        kill: () => ((state.killed = true), true)
      } as ReaderHandle;
    };
    return { spawn, spawned };
  }
  const source: ParsedSource = {
    kind: 'markdown',
    label: 'posts',
    pictures: folderLookup('/x', '/x').origin,
    posts: [],
    media: [],
    skipped: []
  };

  it('answers with what the reader read, and ends the reader', async () => {
    const { spawn, spawned } = fakeWorker((m, w) => w.reply({ id: m.id, ok: true, source }));
    await expect(createSourceReader(spawn).read('markdown', '/x/posts', {})).resolves.toEqual(source);
    expect(spawned).toEqual([{ killed: true }]);
  });

  it('tells the reader a WordPress site is an All-in-One WP Migration backup, and which very file, only when it is one (#3703)', async () => {
    const sent: ReadRequest[] = [];
    const { spawn } = fakeWorker((m, w) => (sent.push(m), w.reply({ id: m.id, ok: true, source })));
    const backup = { format: 'wpress' as const, stamp: '1:2:3:4:5' };
    const reader = createSourceReader(spawn);
    await reader.read('wordpress', '/x/site.wpress', {}, undefined, true, undefined, { backup });
    await reader.read('wordpress', '/x/export.xml', {});
    expect(sent.map((m) => m.backup)).toEqual([backup, undefined]);
  });

  it('hands a backup’s password to the reader alone, and says only that the backup wants one or that it was wrong (#3709)', async () => {
    const sent: ReadRequest[] = [];
    const { spawn, spawned } = fakeWorker((m, w) => {
      sent.push(m);
      w.reply(
        m.password === 'right'
          ? { id: m.id, ok: true, source }
          : { id: m.id, ok: false, error: 'locked', locked: m.password === undefined ? 'required' : 'incorrect' }
      );
    });
    const backup = { format: 'wpress' as const, stamp: '1:2:3:4:5' };
    const reader = createSourceReader(spawn);
    await expect(reader.read('wordpress', '/x/site.wpress', {}, undefined, true, undefined, { backup })).rejects.toEqual(
      new BackupLocked(false)
    );
    await expect(reader.read('wordpress', '/x/site.wpress', {}, undefined, true, undefined, { backup, password: 'wrong' })).rejects.toThrow(
      expect.objectContaining({ wrong: true })
    );
    await expect(
      reader.read('wordpress', '/x/site.wpress', {}, undefined, true, undefined, { backup, password: 'right' })
    ).resolves.toEqual(source);
    // Only to a backup's reader: an export is never sent one.
    await reader.read('wordpress', '/x/export.xml', {}, undefined, true, undefined, { password: 'right' }).catch(() => undefined);
    expect(sent.map((m) => m.password)).toEqual([undefined, 'wrong', 'right', undefined]);
    expect(spawned.every((w) => w.killed)).toBe(true);
  });

  it('takes a network’s sites from a dump’s reader only for its first read, and sends the site chosen back (#4438)', async () => {
    const sites = [
      { id: '1', name: 'Riverside', address: 'https://riverside.example', main: true as const },
      { id: '2', name: 'Kitchen', address: 'https://riverside.example/kitchen' }
    ];
    const network = { base: 'wp_', schema: null, stamp: '1:2:3:4:5' };
    const sent: ReadRequest[] = [];
    const reply = (r: (m: ReadRequest) => ReadReply) => fakeWorker((m, w) => (sent.push(m), w.reply(r(m)))).spawn;
    const offering = reply((m) => ({ id: m.id, ok: true, sites, dump: network }));
    const read = (spawn: () => ReaderHandle, options: Parameters<ReturnType<typeof createSourceReader>['read']>[6]) =>
      createSourceReader(spawn).read('wordpress', '/x/network.sql', {}, undefined, true, undefined, options);
    await expect(read(offering, { dump: true })).resolves.toEqual({ sites, dump: network });
    // The site chosen goes to the reader as it was offered.
    const chosen = { ...network, site: '2' };
    await read(
      reply((m) => ({ id: m.id, ok: true, source })),
      { dump: chosen }
    );
    expect(sent.at(-1)!.dump).toEqual(chosen);
    // Never for the site chosen, a review read again, a backup, or a list without where its tables are.
    const refused = /could not be read/;
    await expect(read(offering, { dump: chosen })).rejects.toThrow(refused);
    await expect(read(offering, { dump: true, keeping: { from: { file: '/k', bytes: 1, sha256: 'a'.repeat(64) } } })).rejects.toThrow(
      refused
    );
    await expect(read(offering, { backup: { format: 'wpress', stamp: '1:2:3:4:5' } })).rejects.toThrow(refused);
    await expect(
      read(
        reply((m) => ({ id: m.id, ok: true, sites })),
        { dump: true }
      )
    ).rejects.toThrow(refused);
    await expect(
      read(
        reply((m) => ({ id: m.id, ok: true, sites, dump: { ...network, base: '' } })),
        { dump: true }
      )
    ).rejects.toThrow(refused);
    // Nor slipped into a read's answer.
    await expect(
      read(
        reply((m) => ({ id: m.id, ok: true, source: { ...source, sites, dump: network } as unknown as ParsedSource })),
        { dump: true }
      )
    ).rejects.toThrow(refused);
  });

  it('says why when the reader fails, crashes or stops making progress, and ends it', async () => {
    const failing = fakeWorker((m, w) => w.reply({ id: m.id, ok: false, error: 'export.xml is damaged.' }));
    await expect(createSourceReader(failing.spawn).read('wordpress', '/x/export.xml', {})).rejects.toThrow('export.xml is damaged.');
    const crashing = fakeWorker((_m, w) => w.exit());
    await expect(createSourceReader(crashing.spawn).read('wordpress', '/x/export.xml', {})).rejects.toThrow(/the reader stopped/);
    const slow = fakeWorker(() => undefined);
    await expect(createSourceReader(slow.spawn, { idleMs: 20 }).read('wordpress', '/x/export.xml', {})).rejects.toThrow(/made no progress/);
    expect([...failing.spawned, ...crashing.spawned, ...slow.spawned].every((s) => s.killed)).toBe(true);
  });

  it('ignores a late or foreign reply, and stop() ends a read in progress', async () => {
    const { spawn } = fakeWorker((m, w) => w.reply({ id: m.id + 1, ok: true, source }));
    const reader = createSourceReader(spawn, { idleMs: 5000 });
    const read = reader.read('wordpress', '/x/export.xml', {});
    setTimeout(() => reader.stop(), 10);
    await expect(read).rejects.toThrow('The import was stopped.');
  });

  it('puts the posts sent in batches before those in its answer, in order, and gives up on a read whose reader stops half way', async () => {
    const posts = Array.from({ length: 5 }, (_, i) => ({ key: `k${i}` }) as SourcePost);
    const batched = fakeWorker((m, w) => {
      w.reply({ id: m.id, posts: posts.slice(0, 2) });
      // Another read's batch is not this one's.
      w.reply({ id: m.id + 1, posts: [posts[4]] });
      w.reply({ id: m.id, posts: posts.slice(2, 4) });
      w.reply({ id: m.id, ok: true, source: { ...source, posts: [posts[4]] } });
    });
    const got = await createSourceReader(batched.spawn).read('wordpress', '/x/export.xml', {});
    if ('sites' in got) throw new Error('read for a network’s sites');
    expect(got.posts.map((p) => p.key)).toEqual(['k0', 'k1', 'k2', 'k3', 'k4']);
    expect({ ...got, posts: [] }).toEqual(source);
    const dying = fakeWorker((m, w) => {
      w.reply({ id: m.id, posts: posts.slice(0, 2) });
      w.exit();
    });
    await expect(createSourceReader(dying.spawn).read('wordpress', '/x/export.xml', {})).rejects.toThrow(/the reader stopped/);
    const garbled = fakeWorker((m, w) => w.reply({ id: m.id, posts: 'x' } as unknown as ReadReply));
    await expect(createSourceReader(garbled.spawn).read('wordpress', '/x/export.xml', {})).rejects.toThrow('export.xml could not be read.');
    expect([...dying.spawned, ...garbled.spawned].every((s) => s.killed)).toBe(true);
  });

  it('asks the reader what a read cost only when told to report it, answers first, and ends the reader once it has said', async () => {
    const asked: Array<boolean | undefined> = [];
    const stats = { ms: 12, peakRss: 64 * 2 ** 20 };
    const later: Array<() => void> = [];
    const { spawn, spawned } = fakeWorker((m, w) => {
      asked.push(m.stats);
      w.reply({ id: m.id, ok: true, source });
      if (m.stats) later.push(() => w.reply({ id: m.id, stats }));
    });
    await expect(createSourceReader(spawn).read('wordpress', '/x/export.xml', {})).resolves.toEqual(source);
    expect(spawned[0].killed).toBe(true);
    const reported: unknown[] = [];
    await expect(createSourceReader(spawn, { onStats: (s) => reported.push(s) }).read('wordpress', '/x/export.xml', {})).resolves.toEqual(
      source
    );
    // Answered, and left to say what the read cost: then ended.
    expect([reported, spawned[1].killed]).toEqual([[], false]);
    later[0]();
    expect([reported, spawned[1].killed]).toEqual([[stats], true]);
    expect(asked).toEqual([undefined, true]);
    // One that never says is ended all the same.
    const silent = fakeWorker((m, w) => w.reply({ id: m.id, ok: true, source }));
    await createSourceReader(silent.spawn, { onStats: () => undefined }).read('wordpress', '/x/export.xml', {});
    await new Promise((r) => setTimeout(r, 1100));
    expect(silent.spawned[0].killed).toBe(true);
  });
});

describe('the import reader process: a long read (#3691)', () => {
  afterEach(() => void vi.useRealTimers());
  /** A reader that does nothing until told: `reply` sends from it, and `killed` says whether it was ended. */
  function heldWorker() {
    const readers: Array<{ id: number; reply: (r: ReadReply) => void; killed: boolean }> = [];
    const spawn = (): ReaderHandle => {
      const listeners: Record<string, Array<(x: unknown) => void>> = {};
      const reader = { id: 0, reply: (r: ReadReply) => (listeners.message ?? []).forEach((l) => l(r)), killed: false };
      readers.push(reader);
      return {
        postMessage: (m) => void (reader.id = m.id),
        on: (e: string, l: (x: never) => void) => ((listeners[e] ??= []).push(l as (x: unknown) => void), undefined),
        kill: () => ((reader.killed = true), true)
      } as ReaderHandle;
    };
    return { spawn, readers };
  }
  const answer: ParsedSource = {
    kind: 'wordpress',
    label: 'export.xml',
    pictures: folderLookup('/x', '/x').origin,
    posts: [],
    media: [],
    skipped: []
  };

  it('lets a read that keeps reporting progress run past a minute, and passes each report on', async () => {
    vi.useFakeTimers();
    const { spawn, readers } = heldWorker();
    const seen: ReadProgress[] = [];
    const read = createSourceReader(spawn).read('wordpress', '/x/export.xml', {}, undefined, false, undefined, {
      onProgress: (p) => seen.push(p)
    });
    // Five minutes, a report every 30 seconds: never quiet for as long as the reader is given.
    for (let i = 1; i <= 10; i++) {
      await vi.advanceTimersByTimeAsync(30_000);
      readers[0].reply({ id: readers[0].id, progress: { phase: 'items', done: i, total: 10 } });
    }
    readers[0].reply({ id: readers[0].id, ok: true, source: answer });
    await expect(read).resolves.toEqual(answer);
    expect(seen).toEqual(Array.from({ length: 10 }, (_, i) => ({ phase: 'items', done: i + 1, total: 10 })));
    expect(readers[0].killed).toBe(true);
  });

  it('counts batches of posts and a new step as progress, and passes on only a report that is one', async () => {
    vi.useFakeTimers();
    const { spawn, readers } = heldWorker();
    const seen: ReadProgress[] = [];
    const read = createSourceReader(spawn).read('wordpress', '/x/export.xml', {}, undefined, false, undefined, {
      onProgress: (p) => seen.push(p)
    });
    await vi.advanceTimersByTimeAsync(READ_IDLE_MS - 1000);
    readers[0].reply({ id: readers[0].id, posts: [{ key: 'k0' } as SourcePost] });
    await vi.advanceTimersByTimeAsync(READ_IDLE_MS - 1000);
    // Garbled, another read's, or of no step the reader takes: none is passed on.
    readers[0].reply({ id: readers[0].id, progress: { phase: 'parse', done: -1 } } as unknown as ReadReply);
    readers[0].reply({ id: readers[0].id, progress: { phase: 'guess', done: 1 } } as unknown as ReadReply);
    readers[0].reply({ id: readers[0].id + 1, progress: { phase: 'parse', done: 1 } });
    // Past its total, it is all of it.
    readers[0].reply({ id: readers[0].id, progress: { phase: 'parse', done: 9, total: 4 } });
    await vi.advanceTimersByTimeAsync(READ_IDLE_MS - 1000);
    // A later step, from nothing done, is a step on: the wait starts again from it.
    readers[0].reply({ id: readers[0].id, progress: { phase: 'items', done: 0 } });
    await vi.advanceTimersByTimeAsync(READ_IDLE_MS - 1000);
    readers[0].reply({ id: readers[0].id, ok: true, source: answer });
    await expect(read).resolves.toMatchObject({ posts: [{ key: 'k0' }] });
    expect(seen).toEqual([
      { phase: 'parse', done: 4, total: 4 },
      { phase: 'items', done: 0 }
    ]);
  });

  it('ends a reader that keeps saying the same thing, less, or an earlier step, as one that has stopped', async () => {
    vi.useFakeTimers();
    const { spawn, readers } = heldWorker();
    const seen: ReadProgress[] = [];
    const read = createSourceReader(spawn).read('wordpress', '/x/export.xml', {}, undefined, false, undefined, {
      onProgress: (p) => seen.push(p)
    });
    const settled = expect(read).rejects.toThrow(/made no progress for 60 seconds/);
    for (let t = 0; t < 7; t++) {
      readers[0].reply({ id: readers[0].id, progress: { phase: 'parse', done: 50, total: 100 } });
      readers[0].reply({ id: readers[0].id, progress: { phase: 'parse', done: 40, total: 100 } });
      // Going back a step and on again is a loop, not progress.
      readers[0].reply({ id: readers[0].id, progress: { phase: 'file', done: 1 } });
      readers[0].reply({ id: readers[0].id, posts: [] });
      await vi.advanceTimersByTimeAsync(10_000);
    }
    await settled;
    expect(seen).toEqual([{ phase: 'parse', done: 50, total: 100 }]);
    expect(readers[0].killed).toBe(true);
  });

  it('ends a read whose reader stops reporting, saying so', async () => {
    vi.useFakeTimers();
    const { spawn, readers } = heldWorker();
    const read = createSourceReader(spawn).read('wordpress', '/x/export.xml', {});
    const settled = expect(read).rejects.toThrow(
      'export.xml stopped being read: the reader made no progress for 60 seconds, so it was ended. The file may be damaged.'
    );
    await vi.advanceTimersByTimeAsync(30_000);
    readers[0].reply({ id: readers[0].id, progress: { phase: 'file', done: 5 } });
    // Quiet from here on: a minute after its last report, not after it started.
    await vi.advanceTimersByTimeAsync(READ_IDLE_MS - 1);
    expect(readers[0].killed).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await settled;
    expect(readers[0].killed).toBe(true);
  });

  it('ends the reader when the read is cancelled, ignores it afterwards, and starts the next read afresh', async () => {
    const { spawn, readers } = heldWorker();
    const reader = createSourceReader(spawn);
    const abort = new AbortController();
    const seen: ReadProgress[] = [];
    const first = reader.read('wordpress', '/x/export.xml', {}, undefined, false, undefined, {
      signal: abort.signal,
      onProgress: (p) => seen.push(p)
    });
    readers[0].reply({ id: readers[0].id, progress: { phase: 'folder', done: 1 } });
    abort.abort();
    await expect(first).rejects.toBeInstanceOf(ReadStopped);
    expect(readers[0].killed).toBe(true);
    // What the ended reader still sends is no one's.
    readers[0].reply({ id: readers[0].id, progress: { phase: 'folder', done: 2 } });
    readers[0].reply({ id: readers[0].id, ok: true, source: answer });
    expect(seen).toEqual([{ phase: 'folder', done: 1 }]);
    // The next read has a reader of its own.
    const next = reader.read('wordpress', '/x/export.xml', {});
    expect(readers).toHaveLength(2);
    readers[1].reply({ id: readers[1].id, ok: true, source: answer });
    await expect(next).resolves.toEqual(answer);
    // A read asked for with its signal already aborted never starts a reader.
    await expect(
      reader.read('wordpress', '/x/export.xml', {}, undefined, false, undefined, { signal: abort.signal })
    ).rejects.toBeInstanceOf(ReadStopped);
    expect(readers).toHaveLength(2);
  });
});

/** A WordPress export of `items` (each an <item>'s inner XML), in a folder of its own. */
function wxr(items: string[], extra = ''): string {
  const dir = mkdtempSync(join(scratch, 'wxr-'));
  writeFileSync(
    join(dir, 'export.xml'),
    `<?xml version="1.0"?><rss xmlns:wp="w" xmlns:content="c" xmlns:dc="d" xmlns:excerpt="e"><channel><link>https://old.example</link><wp:wxr_version>1.2</wp:wxr_version>${extra}${items.map((i) => `<item>${i}</item>`).join('')}</channel></rss>`
  );
  return join(dir, 'export.xml');
}
const item = (id: number, fields: Record<string, string>, body = '') =>
  `<wp:post_id>${id}</wp:post_id><wp:post_type>post</wp:post_type>${Object.entries(fields)
    .map(([k, v]) => `<${k}><![CDATA[${v}]]></${k}>`)
    .join('')}<content:encoded><![CDATA[${body}]]></content:encoded>`;

const meta = (key: string, value: string) =>
  `<wp:postmeta><wp:meta_key>${key}</wp:meta_key><wp:meta_value><![CDATA[${value}]]></wp:meta_value></wp:postmeta>`;
const published = { title: 'Nitrate', 'wp:status': 'publish', 'wp:post_date': '2020-01-02 00:00:00' };
const sectionLinks = (state: ProjectState) => validateState(state).filter((d) => d.code === 'LINK_SECTION_MISSING');

describe('numbered lists a post parts with a picture (#5978)', () => {
  it('keep the numbers they have when the picture cannot come', async () => {
    const body = '<ol start="3"><li>Build</li></ol><img src="http://127.0.0.1/gone.png"><ol><li>Glaze</li></ol>';
    const source = await readWordPress(wxr([item(1, published, body)]), pages(site()), undefined, undefined, true);
    const { plan } = commit(site(), source);
    expect(plan.posts[0].body).toEqual([
      { type: 'ol', items: [[{ text: 'Build' }]], start: 3 },
      { type: 'ol', items: [[{ text: 'Glaze' }]], start: 1 }
    ]);
  });
});

describe('missing pictures on a local staging site (#2783)', () => {
  const entry = (id: number, type: string, title: string, img: string) =>
    `<item><title>${title}</title><link>http://127.0.0.1:49512/${title.toLowerCase()}/</link><content:encoded><![CDATA[<p>${title}.</p><img src="${img}" alt="${title}">]]></content:encoded><wp:post_id>${id}</wp:post_id><wp:status>publish</wp:status><wp:post_date>2020-01-02 00:00:00</wp:post_date><wp:post_type>${type}</wp:post_type></item>`;
  async function planOf(items: string[]) {
    const dir = mkdtempSync(join(scratch, 'wxr-'));
    writeFileSync(
      join(dir, 'export.xml'),
      `<?xml version="1.0"?><rss xmlns:wp="w" xmlns:content="c"><channel><link>http://127.0.0.1:49512</link><wp:wxr_version>1.2</wp:wxr_version>${items.join('')}</channel></rss>`
    );
    const state = site();
    const source = await readWordPress(join(dir, 'export.xml'), pages(state), undefined, undefined, true);
    return selectPlan(planPostImport(state, source, '2026-11-24'), 'skip');
  }
  const local = (host: string, offSite = false) =>
    offSite
      ? `it is on this computer or the local network (${host}), which is never downloaded from, and only pictures in the chosen folder are imported: add it in Assets`
      : `it is not in the chosen folder, and its old address (${host}) is on this computer or the local network, which is never downloaded from: copy it into the chosen folder at the path its address names (a WordPress site’s uploads folder can go there whole), or add it in Assets`;

  it('leaves a loopback picture out with why instead of offering it, and says when the pictures offered are a page’s', async () => {
    const plan = await planOf([
      entry(1, 'post', 'Kiln', 'http://127.0.0.1:49512/media/kiln-band.png'),
      entry(2, 'post', 'Shed', 'http://localhost/wp-content/uploads/shed.jpg'),
      entry(3, 'page', 'Visit', 'https://cdn.example/shop.jpg')
    ]);
    expect(plan.missing.map(({ post, ref, problem, download }) => ({ post, ref, problem, download }))).toEqual([
      {
        post: 'Visit',
        ref: 'https://cdn.example/shop.jpg',
        problem: 'it is on the web (cdn.example), and only pictures in the chosen folder are imported',
        download: 'https://cdn.example/shop.jpg'
      },
      { post: 'Kiln', ref: 'http://127.0.0.1:49512/media/kiln-band.png', problem: local('127.0.0.1:49512'), download: undefined },
      { post: 'Shed', ref: 'http://localhost/wp-content/uploads/shed.jpg', problem: local('localhost'), download: undefined }
    ]);
    const preview = postImportPreview('r1', plan);
    // Only the page’s picture, on the web, is offered; the review says it is a page’s.
    expect(preview.downloads).toEqual({ offered: 1, hosts: ['cdn.example'], from: 'pages', downloaded: 0, failed: 0 });
    expect(preview.missing.map((m) => [m.post, m.problem])).toEqual([
      ['Visit', 'it is on the web (cdn.example), and only pictures in the chosen folder are imported'],
      ['Kiln', local('127.0.0.1:49512')],
      ['Shed', local('localhost')]
    ]);
    expect(preview.posts.find((p) => p.title === 'Kiln')!.notes).toContain(
      `A picture it shows (http://127.0.0.1:49512/media/kiln-band.png) was left out: ${local('127.0.0.1:49512')}.`
    );
  });

  it('offers nothing when every missing picture is local, and says a picture a post and a page share is both’s', async () => {
    expect(
      postImportPreview(
        'r1',
        await planOf([
          entry(1, 'post', 'Kiln', 'http://127.0.0.1:49512/media/kiln-band.png'),
          entry(3, 'page', 'Visit', 'http://192.168.1.20/shop.jpg')
        ])
      ).downloads
    ).toBeUndefined();
    const shared = postImportPreview(
      'r1',
      await planOf([entry(1, 'post', 'Kiln', 'https://cdn.example/shop.jpg'), entry(3, 'page', 'Visit', 'https://cdn.example/shop.jpg')])
    );
    expect(shared.downloads).toEqual({ offered: 1, hosts: ['cdn.example'], from: 'both', downloaded: 0, failed: 0 });
    const each = postImportPreview(
      'r1',
      await planOf([entry(1, 'post', 'Kiln', 'https://cdn.example/kiln.jpg'), entry(3, 'page', 'Visit', 'https://cdn.example/shop.jpg')])
    );
    expect(each.downloads).toEqual({ offered: 2, hosts: ['cdn.example'], from: 'both', downloaded: 0, failed: 0 });
    const posts = postImportPreview(
      'r1',
      await planOf([entry(1, 'post', 'Kiln', 'https://cdn.example/kiln.jpg'), entry(3, 'page', 'Visit', 'http://localhost/shop.jpg')])
    );
    expect(posts.downloads).toEqual({ offered: 1, hosts: ['cdn.example'], from: 'posts', downloaded: 0, failed: 0 });
  });
});

describe('reading footnotes (#1505)', () => {
  it('brings a block-editor post’s footnotes in from its meta as a numbered list, and its numbers stop linking to anchors it lost', async () => {
    const body =
      '<!-- wp:paragraph --><p>Nitrate leaching peaked in October<sup data-fn="fn-14-a" class="fn"><a href="#fn-14-a" id="fn-14-a-link">1</a></sup> and fell by spring<sup data-fn="fn-14-b" class="fn"><a href="#fn-14-b" id="fn-14-b-link">2</a></sup>.</p><!-- /wp:paragraph -->\n<!-- wp:footnotes /-->';
    const notes = JSON.stringify([
      { id: 'fn-14-a', content: 'Measured at 30 cm with <em>suction lysimeters</em>.' },
      { id: 'fn-14-b', content: 'See <a href="https://journal.example/paper">the paper</a>.' }
    ]);
    const source = await readWordPress(wxr([item(14, published, body) + meta('footnotes', notes)]), {});
    const [post] = source.posts;
    expect(text(post.body)).toEqual([
      'Nitrate leaching peaked in October[1] and fell by spring[2].',
      'Footnotes',
      'Measured at 30 cm with suction lysimeters. | See the paper.'
    ]);
    expect(post.body[1]).toEqual({ type: 'h2', spans: [{ text: 'Footnotes' }] });
    expect(post.body[2]).toMatchObject({ type: 'ol' });
    // The numbers are words now: no link left to a place the post no longer has.
    expect(JSON.stringify(post.body[0])).not.toContain('anchor');
    // A link inside a note is kept.
    expect(JSON.stringify(post.body[2])).toContain('https://journal.example/paper');
    expect(post.notes).toEqual([
      'Its 2 footnotes are a numbered list under a Footnotes heading, and their numbers no longer link to them.'
    ]);
    const { after } = commit(site(), source);
    expect(sectionLinks(after)).toEqual([]);
  });

  it('puts the footnotes at the end when the post has no footnotes block, and says so when the export lost their text', async () => {
    const marker = '<p>Peaked<sup data-fn="fn-1" class="fn"><a href="#fn-1" id="fn-1-link">1</a></sup>.</p>';
    const kept = await readWordPress(
      wxr([
        item(1, published, `<!-- wp:paragraph -->${marker}<!-- /wp:paragraph -->`) +
          meta('footnotes', JSON.stringify([{ id: 'fn-1', content: 'A note.' }]))
      ]),
      {}
    );
    expect(text(kept.posts[0].body)).toEqual(['Peaked[1].', 'Footnotes', 'A note.']);
    expect(kept.posts[0].notes).toEqual(['Its footnote is under a Footnotes heading, and its number no longer links to it.']);
    for (const lost of ['', meta('footnotes', '[{"id":'), meta('footnotes', '[]')]) {
      const source = await readWordPress(
        wxr([item(2, published, `<!-- wp:paragraph -->${marker}<!-- /wp:paragraph --><!-- wp:footnotes /-->`) + lost]),
        {}
      );
      const [post] = source.posts;
      expect(text(post.body)).toEqual(['Peaked[1].']);
      expect(post.notes).toEqual(['The text of its footnote was not in the export: its number is left without a note.']);
      expect(sectionLinks(commit(site(), source).after)).toEqual([]);
    }
  });

  it('keeps the footnotes a list of their own when a list comes just before them, so their numbers stay theirs', async () => {
    const body = `<!-- wp:paragraph -->${'<p>Bring<sup data-fn="fn-a" class="fn"><a href="#fn-a" id="fn-a-link">1</a></sup>:</p>'}<!-- /wp:paragraph --><!-- wp:list {"ordered":true} --><ol><li>Boots</li><li>Gloves</li></ol><!-- /wp:list --><!-- wp:footnotes /-->`;
    const source = await readWordPress(
      wxr([item(4, published, body) + meta('footnotes', JSON.stringify([{ id: 'fn-a', content: 'Waterproof.' }]))]),
      {}
    );
    expect(text(source.posts[0].body)).toEqual(['Bring[1]:', 'Boots | Gloves', 'Footnotes', 'Waterproof.']);
  });

  it('puts the footnotes at the post’s end when it has a footnotes block, never for one its words or code only mention', async () => {
    const body = `<div title="<!-- wp:footnotes /-->"><p>Intro<sup data-fn="fn-a" class="fn"><a href="#fn-a" id="fn-a-link">1</a></sup>.</p></div><pre>Code <!-- wp:footnotes /--> shown</pre><!-- wp:footnotes /--><p>After.</p>`;
    const source = await readWordPress(
      wxr([item(5, published, `<!-- wp:paragraph -->${body}`) + meta('footnotes', JSON.stringify([{ id: 'fn-a', content: 'A note.' }]))]),
      {}
    );
    // A block of code keeps its spaces as written (#1880).
    expect(text(source.posts[0].body)).toEqual(['Intro[1].', 'Code  shown', 'After.', 'Footnotes', 'A note.']);
    // Only a real block shows them: a post that mentions one in code and never numbers its notes shows none.
    const code = await readWordPress(
      wxr([
        item(10, published, `<!-- wp:paragraph --><pre><!-- wp:footnotes /--></pre>`) +
          meta('footnotes', JSON.stringify([{ id: 'fn-a', content: 'A note.' }]))
      ]),
      {}
    );
    expect(text(code.posts[0].body)).toEqual([]);
    // A footnotes block inside a link, a list, or before a list: the notes are a list of their own, never linked or
    // numbered with another, as the entry keeps them.
    const inside = await readWordPress(
      wxr([
        item(
          8,
          published,
          `<!-- wp:paragraph --><p><a href="#contact">Reach us<!-- wp:footnotes /--></a></p><ol><li>One<!-- wp:footnotes /--></li></ol><p>Peaked<sup data-fn="fn-a"><a href="#fn-a">1</a></sup>.</p><!-- wp:footnotes /--><ol><li>Two</li></ol>`
        ) + meta('footnotes', JSON.stringify([{ id: 'fn-a', content: 'A note.' }]))
      ]),
      {}
    );
    const [post] = inside.posts;
    expect(text(post.body)).toEqual(['Reach us', 'One', 'Peaked[1].', 'Two', 'Footnotes', 'A note.']);
    expect(JSON.stringify(post.body.slice(4))).not.toContain('link');
    const { after } = commit(site(), inside);
    const [entry] = Object.values(after.collections.posts.entries);
    expect(text(entry.body).slice(-3)).toEqual(['Two', 'Footnotes', 'A note.']);
  });

  it('keeps one item per footnote, whatever a note holds, so each number still names its note', async () => {
    const marks = ['a', 'b', 'c'].map((id, i) => `<sup data-fn="fn-${id}" class="fn"><a href="#fn-${id}">${i + 1}</a></sup>`).join(' ');
    const notes = JSON.stringify([
      { id: 'fn-a', content: '<p>First.</p>\n<p>Second.</p>Third.' },
      { id: 'fn-b', content: '  ' },
      { id: 'fn-c', content: 'Watch [embed]https://video.example/1[/embed]' }
    ]);
    const source = await readWordPress(
      wxr([
        item(6, published, `<!-- wp:paragraph --><p>Claims ${marks}</p><!-- /wp:paragraph --><!-- wp:footnotes /-->`) +
          meta('footnotes', notes)
      ]),
      {}
    );
    const list = source.posts[0].body[2];
    expect(list).toMatchObject({ type: 'ol' });
    expect(text([list])).toEqual(['First.\nSecond.\nThird. | — | Watch\nhttps://video.example/1']);
    // A note's shortcodes are read as the post's are.
    expect(JSON.stringify(list)).toContain('"target":"https://video.example/1"');
  });

  it('reads a post’s numbers and places as its markup has them, never from its words', async () => {
    const body =
      '<!-- wp:paragraph --><p>Write id="contact" and data-fn="x" in the HTML<span name="contact"></span>. <a href="#contact">Contact us</a>. Peaked<sup data-fn=fn-1><a href=#fn-1>1</a></sup>, see <a href="#n2">[2]</a>.</p><!-- /wp:paragraph --><ol><li class="note"id="n2">Two.</li></ol>';
    const source = await readWordPress(wxr([item(7, published, body)]), {});
    const [post] = source.posts;
    expect(text(post.body)[0]).toBe('Write id="contact" and data-fn="x" in the HTML. Contact us. Peaked[1], see [2].');
    const links = JSON.stringify(post.body);
    expect(links).toContain('"target":"contact"');
    expect(links).not.toContain('fn-1');
    expect(links).not.toContain('n2');
    expect(post.notes).toEqual([
      'The text of its footnote was not in the export: its number is left without a note.',
      'A link to a place in the post itself (a note number, say) is plain words now: an imported post can’t link within itself.'
    ]);
    expect(sectionLinks(commit(site(), source).after).map((d) => d.message)).toEqual([expect.stringContaining('#contact')]);
    // A note the post never shows names no place of it.
    const unshown = await readWordPress(
      wxr([
        item(9, published, '<!-- wp:paragraph --><p><a href="#contact">Contact us</a></p>') +
          meta('footnotes', JSON.stringify([{ id: 'fn-z', content: '<span id="contact">Old.</span>' }]))
      ]),
      {}
    );
    expect(JSON.stringify(unshown.posts[0].body)).toContain('"target":"contact"');
    expect(unshown.posts[0].notes).toEqual([]);
  });

  it('keeps hand-written notes, and unlinks the numbers that went to places in the post itself', async () => {
    const body =
      '<p>Yields rose<sup id="ref1"><a href="#note1">[1]</a></sup>. <a href="#contact">Write to us</a>. <a href="javascript:alert(1)">Not this</a>. <a href="javascript:void(0)">Nor this</a>. <a href="#form">The form</a>.</p><form id="form"><input></form>\n\n<ol><li id="note1">From the 2019 survey. <a href="#ref1">↩</a></li></ol>';
    const source = await readWordPress(wxr([item(3, published, body)]), {});
    const [post] = source.posts;
    // A hand-written note's number is a superscript like any other (see scriptForm): only a block-editor footnote's reads "[1]".
    expect(text(post.body)).toEqual(['Yields rose^([1]). Write to us. Not this. Nor this. The form.', 'From the 2019 survey. ↩']);
    const links = JSON.stringify(post.body);
    expect(links).not.toContain('note1');
    expect(links).not.toContain('ref1');
    // A place the import leaves out (a form) is still one the post named.
    expect(links).not.toContain('"target":"form"');
    // A section the post never had (the site's own, perhaps) is still linked to.
    expect(links).toContain('"target":"contact"');
    // A link dropped for its address is still said as one.
    expect(post.notes).toEqual([
      'Left out a form field or button.',
      'A superscript or subscript became ordinary text on the line.',
      '3 links to places in the post itself (its note numbers, say) are plain words now: an imported post can’t link within itself.',
      'Kept the words of 2 links whose address could not be kept.'
    ]);
  });
});

describe('reading posts in batches', () => {
  it('hands a WordPress export’s posts over as it reads them: the same posts, in the same order, and the rest of the source the same', async () => {
    const file = wxr(
      Array.from({ length: 2 * POSTS_PER_BATCH + 20 }, (_, i) =>
        item(i + 1, { title: `Post ${i}`, 'wp:status': 'publish', 'wp:post_date': '2020-01-02 00:00:00' }, `<p>Text ${i}</p>`)
      ),
      '<item><wp:post_type>page</wp:post_type><title>About</title></item>'
    );
    const whole = await readWordPress(file, {});
    const batches: SourcePost[][] = [];
    const rest = await readWordPress(file, {}, (b) => batches.push(b));
    expect(batches.map((b) => b.length)).toEqual([POSTS_PER_BATCH, POSTS_PER_BATCH]);
    expect([...batches.flat(), ...rest.posts]).toEqual(whole.posts);
    expect({ ...rest, posts: [] }).toEqual({ ...whole, posts: [] });
    expect(whole.skipped).toEqual([
      '1 page (“About”): pages come in, as pages of the site, only with an import into the blog: File › Import… or Import… in Pages’ options, which bring the posts there too.'
    ]);
    // Asked for, the pages come whole in the answer, however the posts are handed over.
    const withPages = await readWordPress(file, {}, () => undefined, undefined, true);
    expect([withPages.pages!.map((p) => p.title), withPages.skipped]).toEqual([['About'], []]);
  });

  it('hands a Markdown folder’s posts over as it reads them, the same way', async () => {
    const dir = mkdtempSync(join(scratch, 'md-batches-'));
    for (let i = 0; i < POSTS_PER_BATCH + 7; i++)
      writeFileSync(
        join(dir, `post-${String(i).padStart(3, '0')}.md`),
        `---\ntitle: Post ${i}\ndate: 2020-01-02\n---\nText ${i} links to [the next](post-${String(i + 1).padStart(3, '0')}.md).\n`
      );
    const whole = await readMarkdownFolder(dir, {});
    const batches: SourcePost[][] = [];
    const rest = await readMarkdownFolder(dir, {}, (b) => batches.push(b));
    expect(batches.map((b) => b.length)).toEqual([POSTS_PER_BATCH]);
    expect([...batches.flat(), ...rest.posts]).toEqual(whole.posts);
    expect({ ...rest, posts: [] }).toEqual({ ...whole, posts: [] });
    expect(whole.posts).toHaveLength(POSTS_PER_BATCH + 7);
  });
});

describe('reading a WordPress export: statuses, dates and links', () => {
  it('keeps the old address of a post whose text could not be read, which arrives as a draft (#1501)', async () => {
    const source = await readWordPress(
      wxr([
        item(
          1,
          { title: 'Big', link: 'https://old.example/2020/01/big/', 'wp:status': 'publish', 'wp:post_date': '2020-01-02 00:00:00' },
          '<b></b>'.repeat(200_001)
        )
      ]),
      {}
    );
    expect(source.posts[0]).toMatchObject({
      title: 'Big',
      draft: true,
      draftReason: 'its text could not be read',
      oldPath: '/2020/01/big/'
    });
  });

  it('gives a post with no link no old address, never the Home page’s (#1501)', async () => {
    const source = await readWordPress(
      wxr([
        item(1, { title: 'Unlinked', link: ' ', 'wp:status': 'future', 'wp:post_date': '2030-01-02 00:00:00' }, '<p>Soon</p>'),
        item(2, { title: 'Bare', 'wp:status': 'draft' }, '<p>Later</p>')
      ]),
      {}
    );
    expect(source.posts.map((p) => [p.title, p.oldPath])).toEqual([
      ['Unlinked', undefined],
      ['Bare', undefined]
    ]);
  });
  it('keeps a post a draft when it was private, password-protected or has no date', async () => {
    const source = await readWordPress(
      wxr([
        item(1, { title: 'No date', 'wp:status': 'publish', 'wp:post_date': '0000-00-00 00:00:00' }),
        item(2, { title: 'Locked', 'wp:status': 'publish', 'wp:post_date': '2020-01-02 00:00:00', 'wp:post_password': 'secret' }),
        item(3, { title: 'Private', 'wp:status': 'private', 'wp:post_date': '2020-01-03 00:00:00' }),
        item(4, { title: 'Open', 'wp:status': 'publish', 'wp:post_date': '2020-01-04 00:00:00' })
      ]),
      {}
    );
    expect(source.posts.map((p) => [p.title, p.draft, p.draftReason])).toEqual([
      ['No date', true, 'it has no publication date'],
      ['Locked', true, 'it was password-protected'],
      ['Private', true, 'it was private'],
      ['Open', false, undefined]
    ]);
  });

  it('issue 3646: records only the posts published on the old site, and gives a status its own reason before a password', async () => {
    const source = await readWordPress(
      wxr([
        item(1, { title: 'Open', 'wp:status': 'publish', 'wp:post_date': '2020-01-01 00:00:00' }),
        item(2, { title: 'Locked', 'wp:status': 'publish', 'wp:post_date': '2020-01-02 00:00:00', 'wp:post_password': 'secret' }),
        item(3, { title: 'No date', 'wp:status': 'publish', 'wp:post_date': '0000-00-00 00:00:00' }),
        item(4, { title: 'Scheduled', 'wp:status': 'future', 'wp:post_date': '2999-01-04 00:00:00' }),
        item(5, { title: 'Scheduled locked', 'wp:status': 'future', 'wp:post_date': '2999-01-05 00:00:00', 'wp:post_password': 'secret' }),
        item(6, { title: 'Pending', 'wp:status': 'pending', 'wp:post_date': '2020-01-06 00:00:00' }),
        item(7, { title: 'Pending locked', 'wp:status': 'pending', 'wp:post_date': '2020-01-07 00:00:00', 'wp:post_password': 'secret' }),
        item(8, { title: 'Draft locked', 'wp:status': 'draft', 'wp:post_date': '2020-01-08 00:00:00', 'wp:post_password': 'secret' }),
        item(9, { title: 'Private', 'wp:status': 'private', 'wp:post_date': '2020-01-09 00:00:00' }),
        item(10, { title: 'Odd', 'wp:status': 'odd', 'wp:post_date': '2020-01-10 00:00:00', 'wp:post_password': 'secret' }),
        item(11, { title: 'Unread', 'wp:status': 'publish', 'wp:post_date': '2020-01-11 00:00:00' }, '<b></b>'.repeat(200_001))
      ]),
      {}
    );
    expect(source.posts.map((p) => [p.title, p.draft, p.draftReason, !!p.wasLive])).toEqual([
      ['Open', false, undefined, true],
      ['Locked', true, 'it was password-protected', true],
      ['No date', true, 'it has no publication date', true],
      ['Scheduled', true, 'it was scheduled, not yet published', false],
      ['Scheduled locked', true, 'it was scheduled, not yet published, and password-protected', false],
      ['Pending', true, 'it was waiting for review', false],
      ['Pending locked', true, 'it was waiting for review and password-protected', false],
      ['Draft locked', true, 'it was password-protected', false],
      ['Private', true, 'it was private', false],
      ['Odd', true, 'its status (odd) is not one the import knows, and it was password-protected', false],
      ['Unread', true, 'its text could not be read', true]
    ]);
    // The review hears which drafts were live: only those are said to have been published on the old site.
    const { plan } = commit(site(), source);
    expect(
      postImportPreview('r1', plan)
        .posts.filter((p) => p.wasLive)
        .map((p) => [p.title, p.draft])
    ).toEqual([
      ['Open', false],
      ['Locked', true],
      ['No date', true],
      ['Unread', true]
    ]);
  });

  it('refuses an export whose root is not an RSS feed', async () => {
    const dir = mkdtempSync(join(scratch, 'root-'));
    writeFileSync(join(dir, 'x.xml'), '<feed><channel><wp:wxr_version>1.2</wp:wxr_version></channel></feed>');
    await expect(readWordPress(join(dir, 'x.xml'), {})).rejects.toThrow(/is not a WordPress export\. In WordPress/);
  });

  it('reads the day an RSS date names, as the site wrote it', () => {
    expect(wordpressDay('', 'Thu, 01 Mar 2018 00:30:00 +0200')).toBe('2018-03-01');
  });

  it('reads links as the old site did: relative to the post, by ?p= only for a post, and keeping a section', async () => {
    const s = site();
    const about = Object.values(s.pages).find((p) => p.route === '/about/')!;
    const source = await readWordPress(
      wxr([
        item(
          10,
          { title: 'First', link: 'https://old.example/blog/2020/first/', 'wp:status': 'publish', 'wp:post_date': '2020-01-01 00:00:00' },
          '<p><a href="../second/">next</a> <a href="/?p=88">gone</a> <a href="/about/#team">team</a> <a href="https://old.example/?p=11">by id</a></p>'
        ),
        item(11, {
          title: 'Second',
          link: 'https://old.example/blog/2020/second/',
          'wp:status': 'publish',
          'wp:post_date': '2020-01-02 00:00:00'
        })
      ]),
      pages(s)
    );
    const links = source.posts[0].body
      .flatMap((b) => ('spans' in b ? b.spans : []))
      .filter((x) => x.link)
      .map((x) => [x.text, x.link]);
    expect(links).toEqual([
      ['next', { type: 'entry', target: 'post:wp:11' }],
      ['gone', { type: 'url', target: 'https://old.example/?p=88' }],
      ['team', { type: 'page', target: about.id, anchor: 'team' }],
      ['by id', { type: 'entry', target: 'post:wp:11' }]
    ]);
    // The review lists the link kept to the old site with the import's others, rather than counting it on the post.
    expect(source.posts[0].notes).toEqual([]);
    expect(postImportPreview('r', planPostImport(s, source, '2026-11-24')).oldSiteLinks).toEqual([
      { url: 'https://old.example/?p=88', posts: 1 }
    ]);
  });

  it('issue 1518: names the old site’s addresses the posts still link to, keeps an old category archive working, and Project health names the rest once the site is at that address', async () => {
    const s = site();
    const soil = '<category domain="category" nicename="soil-science"><![CDATA[Soil science]]></category>';
    const clay = '<category domain="category" nicename="clay"><![CDATA[Clay]]></category>';
    const post = (id: number, title: string, body: string, extra = soil, status = 'publish') =>
      item(id, { title, link: `https://old.example/2020/${id}/`, 'wp:status': status, 'wp:post_date': `2020-01-0${id} 00:00:00` }, body) +
      extra;
    const source = await readWordPress(
      wxr([
        // The category twice and a relative link to the team page: each address is counted once for the post.
        // A category WordPress called "page" is a category, not a later page of an archive.
        post(
          1,
          'First',
          '<p><a href="https://old.example/category/soil-science/">Soil</a>, <a href="/about/team/">the team</a>, <a href="/category/page/">pages</a> and <a href="https://old.example/category/soil-science/">soil again</a>.</p>',
          soil + '<category domain="category" nicename="page"><![CDATA[Page]]></category>'
        ),
        // A query WordPress reads nothing by leaves a post's address the post's; a link spelled otherwise than its
        // address is kept is never sent on from an address it doesn't ask for.
        post(
          2,
          'Second',
          '<p>Meet <a href="https://old.example/about/team/">the team</a>, read <a href="/2020/1/?m=spring&amp;s=">the first</a>, or <a href="/category/soil-science/page/2/">older soil posts</a> and <a href="/category/Soil-Science/">Soil</a>.</p>'
        ),
        // A category no imported post is filed under has no archive to send visitors to; one only a draft is filed
        // under has one once the draft is published. WordPress read a category by its query, whatever the path.
        post(
          3,
          'Third',
          '<p><a href="https://old.example/category/rain/">Rain</a>, <a href="/category/clay/">clay</a>, <a href="/?cat=8">a category</a> and <a href="https://other.example/about/team/">another site</a>.</p>',
          ''
        ),
        post(4, 'Fourth', '<p>Clay.</p>', clay, 'draft')
      ]),
      pages(s)
    );
    expect(source.posts.flatMap((p) => p.notes)).toEqual([]);
    const { plan, after } = commit(s, source);
    // The archives of the categories the import brings are the website's own now (#2278), so they are not listed.
    const rows = [
      { url: 'https://old.example/about/team/', posts: 2 },
      { url: 'https://old.example/?cat=8', posts: 1 },
      { url: 'https://old.example/category/Soil-Science/', posts: 1 },
      { url: 'https://old.example/category/rain/', posts: 1 },
      { url: 'https://old.example/category/soil-science/page/2/', posts: 1 }
    ];
    expect(postImportPreview('r', plan).oldSiteLinks).toEqual(rows);
    // Counted from the posts' text as planned, which a plan that spends the source's text still has.
    expect(planPostImport(s, structuredClone(source), '2026-11-24', { consume: true }).oldSiteLinks).toEqual(rows);
    // No post has anything left to check for its links.
    expect(postImportPreview('r', plan).posts.map((p) => p.notes)).toEqual([[], [], [], []]);
    const first = Object.values(after.collections.posts.entries).find((e) => e.title === 'First')!;
    const second = Object.values(after.collections.posts.entries).find((e) => e.title === 'Second')!;
    expect(JSON.stringify(second.body)).toContain(
      `{"text":"the first","link":{"type":"entry","target":"${first.id}","query":"?m=spring&s="}}`
    );
    // A category's archive on the website, wherever it is published: its own while a published post is filed under it,
    // else the collection's index (#2278).
    const linksOf = (title: string) =>
      Object.values(after.collections.posts.entries)
        .find((e) => e.title === title)!
        .body.flatMap((b) => ('spans' in b ? b.spans : []))
        .flatMap((sp) => (sp.link ? [[sp.text, sp.link]] : []));
    expect(linksOf('First')).toContainEqual([
      'Soil',
      { type: 'collection', target: 'posts', term: { taxonomy: 'categories', id: 'soil-science' } }
    ]);
    expect(linksOf('First')).toContainEqual([
      'pages',
      { type: 'collection', target: 'posts', term: { taxonomy: 'categories', id: 'page' } }
    ]);
    expect(linksOf('Third')).toContainEqual(['clay', { type: 'collection', target: 'posts' }]);
    expect(linksOf('Third')).toContainEqual(['Rain', { type: 'url', target: 'https://old.example/category/rain/' }]);
    expect(
      resolveLink({ type: 'collection', target: 'posts', term: { taxonomy: 'categories', id: 'soil-science' } }, { state: after } as never)
    ).toEqual({ href: '/blog/category/soil-science/' });
    expect(after.site.redirects?.filter((r) => 'to' in r)).toEqual([
      { from: '/category/soil-science/', custom: true, to: '/blog/category/soil-science/', archiveOf: 'posts' },
      { from: '/category/page/', custom: true, to: '/blog/category/page/', archiveOf: 'posts' },
      { from: '/category/clay/', custom: true, to: '/blog/category/clay/', archiveOf: 'posts' },
      { from: '/feed/', custom: true, to: '/rss.xml' }
    ]);
    expect(resolveRedirects(after, 'website').live.flatMap((r) => ('to' in r.rule ? [[r.from, r.to]] : []))).toEqual([
      ['/category/soil-science/', '/blog/category/soil-science/'],
      ['/category/page/', '/blog/category/page/']
    ]);
    // The category only a draft is filed under waits for its archive, with no warning (#2784).
    expect(resolveRedirects(after, 'website').problems).toContainEqual({
      kind: 'pending',
      from: '/category/clay/',
      to: '/blog/category/clay/'
    });
    expect(validateState(after).filter((d) => d.code === 'REDIRECT_PATH_MISSING')).toEqual([]);
    expect(validateState(after).filter((d) => d.severity === 'error')).toEqual([]);
    const own = (state: ProjectState) => runSeoAudit(state).filter((f) => f.code === 'SEO_LINK_OWN_MISSING');
    // While the site's address is elsewhere, the old site may still be up there.
    expect(own(after)).toEqual([]);
    expect(own(applyOperations(after, [{ type: 'site.update', baseUrl: 'https://new.example' }]).state)).toEqual([]);
    // At the old site's address, the links to what the website has no page at are Project health's, one per address:
    // the draft-only category's too, until a post filed under it is published.
    const moved = applyOperations(after, [{ type: 'site.update', baseUrl: 'https://old.example' }]).state;
    expect(own(moved).map((f) => [f.severity, f.message])).toEqual([
      [
        'warning',
        expect.stringMatching(
          /^“(First|Second)” and 1 other place link to https:\/\/old\.example\/about\/team\/, where the website has no page\.$/
        )
      ],
      ['warning', '“Third” links to https://old.example/?cat=8, where the website has no page.'],
      ['warning', '“Third” links to https://old.example/category/rain/, where the website has no page.'],
      ['warning', '“Second” links to https://old.example/category/soil-science/page/2/, where the website has no page.']
    ]);
    const fourth = Object.values(moved.collections.posts.entries).find((e) => e.title === 'Fourth')!;
    const published = applyOperations(moved, [{ type: 'entry.update', collectionId: 'posts', entryId: fourth.id, draft: false }]).state;
    expect(own(published).map((f) => f.site)).not.toContain('own-link|https://old.example/category/clay/');
    // The same import into a collection without category archives keeps no old category address.
    const flat = applyOperations(s, [{ type: 'collection.create', collectionId: 'posts' }]).state;
    flat.collections.posts.settings.termArchives = false;
    const unarchived = planPostImport(flat, source, '2026-11-24');
    expect(unarchived.archiveRedirects).toEqual([]);
    // Its links to the category go to the collection's index instead.
    expect(unarchived.oldSiteLinks.find((l) => l.url.endsWith('/category/soil-science/'))).toBeUndefined();
    expect(unarchived.posts[0].body.flatMap((b) => ('spans' in b ? b.spans : [])).find((sp) => sp.text === 'Soil')?.link).toEqual({
      type: 'collection',
      target: 'posts'
    });
    // Into a collection that already has the category under another ID, the old address goes to that one's archive.
    const named = applyOperations(s, [
      {
        type: 'collection.create',
        collectionId: 'posts',
        taxonomies: { categories: { label: 'Categories', terms: { soils: { label: 'Soil science' } } } }
      }
    ]).state;
    expect(planPostImport(named, source, '2026-11-24').archiveRedirects).toContainEqual({
      from: '/category/soil-science/',
      to: '/blog/category/soils/'
    });
  });

  it('compares a post already here by its text as updating writes it, its links to the old site’s archives sent on here (#5708)', async () => {
    const s = site();
    const cat = (slug: string) => `<category domain="category" nicename="${slug}"><![CDATA[${slug}]]></category>`;
    const file = wxr([
      item(
        1,
        { title: 'Rain', link: 'https://old.example/2020/1/', 'wp:status': 'publish', 'wp:post_date': '2020-01-01 00:00:00' },
        '<p>More in <a href="https://old.example/category/rain/">rain</a>.</p>'
      ) + cat('rain')
    ]);
    const { after: first } = commit(s, await readWordPress(file, pages(s)));
    const rain = Object.values(first.collections.posts.entries)[0];
    const rainLink = { type: 'collection', target: 'posts', term: { taxonomy: 'categories', id: 'rain' } };
    expect(rain.body.flatMap((b) => ('spans' in b ? b.spans : [])).find((sp) => sp.link)?.link).toEqual(rainLink);
    // The same export again: the link it keeps sending to the archive here is the same as the one the post has.
    const again = planPostImport(first, await readWordPress(file, pages(first)), '2026-11-24');
    expect(again.posts.map((p) => [!!p.existing, p.existing?.differs])).toEqual([[true, undefined]]);
    // The link set back to the old site's address here: updating would send it to the archive again, so it differs.
    const relinked = structuredClone(first);
    const block = relinked.collections.posts.entries[rain.id].body[0] as { spans: Array<{ link?: unknown }> };
    block.spans.find((sp) => sp.link)!.link = { type: 'url', target: 'https://old.example/category/rain/' };
    const back = planPostImport(relinked, await readWordPress(file, pages(relinked)), '2026-11-24');
    expect(back.posts[0].existing?.differs).toEqual(['text']);
    expect(back.posts[0].existing?.compare?.runs).toEqual([{ here: ['More in rain.'], incoming: ['More in rain.'], same: true }]);
  });

  it('says which posts updating changes otherwise once a post is kept, its archive left with no published post (#5708)', async () => {
    const s = site();
    const cat = (slug: string) => `<category domain="category" nicename="${slug}"><![CDATA[${slug}]]></category>`;
    const post = (id: number, title: string, body: string, extra: string) =>
      item(
        id,
        { title, link: `https://old.example/2020/${id}/`, 'wp:status': 'publish', 'wp:post_date': `2020-01-0${id} 00:00:00` },
        body
      ) + extra;
    const file = wxr([
      post(1, 'Hail', '<p>Ice.</p>', cat('hail')),
      post(2, 'Weather', '<p>See <a href="https://old.example/category/hail/">hail</a>.</p>', cat('rain'))
    ]);
    const { after: first } = commit(s, await readWordPress(file, pages(s)));
    const byTitle = (st: ProjectState, t: string) => Object.values(st.collections.posts.entries).find((e) => e.title === t)!;
    // Hail made a draft here: only updating it publishes the hail archive Weather links to.
    const here = structuredClone(first);
    here.collections.posts.entries[byTitle(first, 'Hail').id].draft = true;
    const plan = planPostImport(here, await readWordPress(file, pages(here)), '2026-11-24');
    const differs = Object.fromEntries(plan.posts.map((p) => [p.title, p.existing?.differs]));
    expect(differs).toEqual({ Hail: ['status'], Weather: undefined });
    // Updating them all leaves Weather as it is; keeping Hail a draft sends its link to the collection's index instead.
    const hail = byTitle(here, 'Hail').id;
    const weather = byTitle(here, 'Weather').id;
    const all = selectPlan(plan, 'update');
    // Weather links to the one archive whose being there hangs on what is kept.
    const dependent = choiceDependent(plan);
    expect([...dependent]).toEqual([weather]);
    expect(compareChosen(all, all, plan, here, dependent)).toEqual([]);
    expect(compareChosen(selectPlan(plan, 'update', new Set([hail])), all, plan, here, dependent)).toEqual([
      { key: weather, differs: ['text'], compare: { fields: [], runs: [{ here: ['See hail.'], incoming: ['See hail.'], same: true }] } }
    ]);
    // Weather kept too: as updating it alone, with Hail kept, would write it, its link would still go elsewhere.
    expect(compareChosen(selectPlan(plan, 'update', new Set([hail])), all, plan, here, new Set([weather]))).toHaveLength(1);
    expect(compareChosen(selectPlan(plan, 'update'), all, plan, here, new Set([weather]))).toEqual([]);
  });

  it('names only the old-site links of the posts an import brings, and keeps a category archive only a skipped post brings out', async () => {
    const s = site();
    const cat = (slug: string) => `<category domain="category" nicename="${slug}"><![CDATA[${slug}]]></category>`;
    const post = (id: number, title: string, body: string, extra: string) =>
      item(
        id,
        { title, link: `https://old.example/2020/${id}/`, 'wp:status': 'publish', 'wp:post_date': `2020-01-0${id} 00:00:00` },
        body
      ) + extra;
    const { after: first } = commit(
      s,
      await readWordPress(wxr([post(1, 'Old', '<p><a href="https://old.example/about/team/">The team</a>.</p>', cat('soil'))]), pages(s))
    );
    // Imported again, the post already here links to a category only it is filed under; a new post links to its own.
    const again = await readWordPress(
      wxr([
        post(
          1,
          'Old',
          '<p><a href="https://old.example/about/team/">The team</a> and <a href="https://old.example/category/rain/">rain</a>.</p>',
          cat('rain')
        ),
        post(
          2,
          'New',
          '<p><a href="https://old.example/category/clay/">Clay</a> and <a href="https://old.example/category/rain/">Rain</a>.</p>',
          cat('clay')
        )
      ]),
      pages(first)
    );
    const plan = planPostImport(first, again, '2026-11-24');
    expect(plan.posts.map((p) => [p.title, !!p.existing])).toEqual([
      ['Old', true],
      ['New', false]
    ]);
    // The links to the categories' archives go to the website's own (#2278): clay's, which a new post brings whichever
    // is chosen, and rain's, which is there only when the post already here is updated: skipping it, the index.
    const clayLink = { type: 'collection', target: 'posts', term: { taxonomy: 'categories', id: 'clay' } };
    const rainLink = { type: 'collection', target: 'posts', term: { taxonomy: 'categories', id: 'rain' } };
    const linksIn = (chosen: typeof plan, title: string) =>
      chosen.posts
        .find((p) => p.title === title)!
        .body.flatMap((b) => ('spans' in b ? b.spans : []))
        .flatMap((sp) => (sp.link ? [sp.link] : []));
    expect(linksIn(selectPlan(plan, 'skip'), 'New')).toEqual([clayLink, { type: 'collection', target: 'posts' }]);
    expect(linksIn(selectPlan(plan, 'update'), 'New')).toEqual([clayLink, rainLink]);
    expect(linksIn(selectPlan(plan, 'update'), 'Old')).toEqual([{ type: 'url', target: 'https://old.example/about/team/' }, rainLink]);
    const skip = selectPlan(plan, 'skip');
    expect(skip.oldSiteLinks).toEqual([]);
    expect(skip.archiveRedirects).toEqual([{ from: '/category/clay/', to: '/blog/category/clay/' }]);
    const update = selectPlan(plan, 'update');
    expect(update.oldSiteLinks).toEqual([{ url: 'https://old.example/about/team/', posts: 1 }]);
    expect(update.archiveRedirects).toEqual([
      { from: '/category/rain/', to: '/blog/category/rain/' },
      { from: '/category/clay/', to: '/blog/category/clay/' }
    ]);
    const preview = postImportPreview('r', plan);
    expect(preview.oldSiteLinks).toEqual(skip.oldSiteLinks);
    expect(preview.update?.oldSiteLinks).toEqual(update.oldSiteLinks);
    // Skipping, the archive only the skipped post's category would have had is never sent to.
    // (The first import kept the old address of its own category, soil.)
    expect(commit(first, again).after.site.redirects?.filter((r) => 'to' in r)).toEqual([
      { from: '/category/soil/', custom: true, to: '/blog/category/soil/', archiveOf: 'posts' },
      { from: '/feed/', custom: true, to: '/rss.xml' },
      { from: '/category/clay/', custom: true, to: '/blog/category/clay/', archiveOf: 'posts' }
    ]);
    expect(
      commit(first, again, 'update')
        .after.site.redirects?.filter((r) => 'to' in r)
        .map((r) => r.from)
        .sort()
    ).toEqual(['/category/clay/', '/category/rain/', '/category/soil/', '/feed/']);
  });

  it('keeps an old tag address with the letters its visitors have, rather than spelling them out (#2210, #5965)', async () => {
    const s = site();
    const term = (slug: string, label: string) => `<category domain="post_tag" nicename="${slug}"><![CDATA[${label}]]></category>`;
    const post =
      item(
        1,
        { title: 'Studio', link: 'https://old.example/2020/1/', 'wp:status': 'publish', 'wp:post_date': '2020-01-01 00:00:00' },
        '<p>No links.</p>'
      ) +
      term('%c5%93uvres', 'Œuvres') +
      term('oeuvres', 'Oeuvres plain') +
      term('%c3%a9t%c3%a9', 'Été');
    const { plan, after } = commit(s, await readWordPress(wxr([post]), pages(s)));
    // Each goes to its own tag: /tag/oeuvres/ to the numbered one, "Œuvres" having taken the plain ID.
    expect(plan.archiveRedirects).toEqual([
      { from: '/tag/œuvres/', to: '/blog/tag/oeuvres/' },
      { from: '/tag/oeuvres/', to: '/blog/tag/oeuvres-2/' },
      { from: '/tag/été/', to: '/blog/tag/ete/' }
    ]);
    expect(plan.archiveRedirectsLost).toEqual([]);
    expect(after.site.redirects!.map((r) => r.from)).toEqual(expect.arrayContaining(['/tag/œuvres/', '/tag/oeuvres/', '/tag/été/']));
  });

  it('issue 3881: keeps each author’s name and archive slug, and sends the old /author/<slug>/ addresses to the collection’s index', async () => {
    const s = site();
    const author = (login: string, name: string) =>
      `<wp:author><wp:author_login><![CDATA[${login}]]></wp:author_login><wp:author_display_name><![CDATA[${name}]]></wp:author_display_name></wp:author>`;
    const post = (id: number, title: string, creator: string, status = 'publish') =>
      item(
        id,
        {
          title,
          link: `https://old.example/2020/${id}/`,
          'wp:status': status,
          'wp:post_date': `2020-01-0${id} 00:00:00`,
          'dc:creator': creator
        },
        '<p>Text.</p>'
      );
    const source = await readWordPress(
      wxr(
        [
          post(1, 'First', 'Jane.Doe'),
          post(2, 'Second', 'jane.doe'),
          post(3, 'Third', 'sam_o'),
          post(4, 'Draft only', 'Lee Quinn', 'draft'),
          post(5, 'No author', '')
        ],
        author('Jane.Doe', 'Jane Doe') + author('sam_o', 'Sam O’Neil') + author('Lee Quinn', 'Lee Quinn')
      ),
      pages(s)
    );
    expect(source.posts.map((p) => [p.author, p.authorSlug])).toEqual([
      ['Jane Doe', 'jane-doe'],
      ['jane.doe', 'jane-doe'],
      ['Sam O’Neil', 'sam_o'],
      ['Lee Quinn', 'lee-quinn'],
      [undefined, undefined]
    ]);
    // WordPress strips an "@", and numbers the second of two logins that make one slug, so those are not guessed at.
    const odd = await readWordPress(
      wxr(
        [post(1, 'A', 'ada@studio'), post(2, 'B', 'x.y'), post(3, 'C', 'x-y')],
        author('ada@studio', 'Ada') + author('x.y', 'X Dot') + author('x-y', 'X Dash')
      ),
      pages(s)
    );
    expect(odd.posts.map((p) => p.authorSlug)).toEqual(['adastudio', undefined, undefined]);
    expect(planPostImport(s, odd, '2026-11-24').archiveRedirects.map((r) => r.from)).toEqual(['/author/adastudio/']);
    const plan = planPostImport(s, source, '2026-11-24');
    expect(plan.posts.map((p) => p.credits)).toEqual([
      [{ credit: 'Jane Doe' }],
      [{ credit: 'jane.doe' }],
      [{ credit: 'Sam O’Neil' }],
      [{ credit: 'Lee Quinn' }],
      undefined
    ]);
    // Each author's archive once, to the collection's index.
    expect(plan.archiveRedirects).toEqual([
      { from: '/author/jane-doe/', to: '/blog/' },
      // Kept as the old site had it (WordPress keeps the underscore), though no page here could have it.
      { from: '/author/sam_o/', to: '/blog/' },
      { from: '/author/lee-quinn/', to: '/blog/' }
    ]);
    expect(plan.archiveRedirectsLost).toEqual([]);
    expect(postImportPreview('r', plan).archiveRedirects).toMatchObject({ kept: 3, pending: 0, lost: [] });
    // A collection without archive pages has no index to send visitors to.
    const flat = applyOperations(s, [{ type: 'collection.create', collectionId: 'posts' }]).state;
    flat.collections.posts.settings.pages = { detail: true, archive: false };
    const noIndex = planPostImport(flat, source, '2026-11-24');
    expect(noIndex.archiveRedirects.filter((r) => r.from.startsWith('/author/'))).toEqual([]);
    expect(noIndex.archiveRedirectsLost.filter((r) => r.from === '/author/jane-doe/').map((r) => r.reason)).toEqual([
      'the Posts collection has no index page'
    ]);
  });

  it('issue 1512: keeps every category’s and tag’s old archive address working, counted apart while the export shows no folder', async () => {
    const s = applyOperations(site(), [{ type: 'page.create', pageId: 'pg_rye', title: 'Rye', route: '/tag/rye/' }]).state;
    const term = (domain: string, slug: string, label: string) =>
      `<category domain="${domain}" nicename="${slug}"><![CDATA[${label}]]></category>`;
    const post = (id: number, title: string, terms: string, status = 'publish') =>
      item(
        id,
        { title, link: `https://old.example/2020/${id}/`, 'wp:status': status, 'wp:post_date': `2020-01-0${id} 00:00:00` },
        '<p>No links.</p>'
      ) + terms;
    const source = await readWordPress(
      wxr([
        post(
          1,
          'Grazing paradox',
          term('category', 'soil-science', 'Soil science') +
            term('post_tag', 'nitrogen', 'Nitrogen') +
            term('post_tag', 'cover-crops', 'Cover crops')
        ),
        post(2, 'Rye notes', term('category', 'soil-science', 'Soil science') + term('post_tag', 'rye', 'Rye')),
        // A tag only a draft has: its archive comes once the draft is published.
        post(3, 'Later', term('post_tag', 'legumes', 'Legumes'), 'draft')
      ]),
      pages(s)
    );
    const { plan, after } = commit(s, source);
    expect(plan.archiveRedirects).toEqual([
      { from: '/category/soil-science/', to: '/blog/category/soil-science/' },
      { from: '/tag/nitrogen/', to: '/blog/tag/nitrogen/' },
      { from: '/tag/cover-crops/', to: '/blog/tag/cover-crops/' },
      { from: '/tag/legumes/', to: '/blog/tag/legumes/', pending: true }
    ]);
    // A page already at an old tag's address keeps it.
    expect(plan.archiveRedirectsLost).toEqual([{ from: '/tag/rye/', to: '/blog/tag/rye/', reason: 'it is the address of the page “Rye”' }]);
    // No post links to an archive, so their folders are WordPress's own, a guess: counted apart as unverified (#6294).
    expect(postImportPreview('r', plan)).toMatchObject({
      redirects: 3,
      redirectsPending: 1,
      archiveRedirects: {
        kept: 0,
        pending: 0,
        lost: [{ from: '/tag/rye/', reason: 'it is the address of the page “Rye”' }],
        unverified: [
          { grouping: 'categories', folder: '/category/', addresses: 1 },
          { grouping: 'tags', folder: '/tag/', addresses: 3 }
        ]
      }
    });
    const live = (state: ProjectState) => resolveRedirects(state, 'website').live.flatMap((r) => ('to' in r.rule ? [[r.from, r.to]] : []));
    expect(live(after)).toEqual([
      ['/category/soil-science/', '/blog/category/soil-science/'],
      ['/tag/nitrogen/', '/blog/tag/nitrogen/'],
      ['/tag/cover-crops/', '/blog/tag/cover-crops/']
    ]);
    expect(generateHostRedirects(publishedState(after))).toContain('/tag/nitrogen/ /blog/tag/nitrogen/ 301');
    expect(validateState(after).filter((d) => d.severity === 'error')).toEqual([]);
    // The draft's tag address waits for its archive, as the draft's own does: no warning, and not on the website (#2784).
    expect(resolveRedirects(after, 'website').problems).toContainEqual({
      kind: 'pending',
      from: '/tag/legumes/',
      to: '/blog/tag/legumes/'
    });
    expect(validateState(after).filter((d) => d.code === 'REDIRECT_PATH_MISSING')).toEqual([]);
    expect(generateHostRedirects(publishedState(after))).not.toContain('/tag/legumes/');
    // Published, the draft's tag has its archive, and its old address leads there.
    const later = Object.values(after.collections.posts.entries).find((e) => e.title === 'Later')!;
    const published = applyOperations(after, [{ type: 'entry.update', collectionId: 'posts', entryId: later.id, draft: false }]).state;
    expect(live(published)).toContainEqual(['/tag/legumes/', '/blog/tag/legumes/']);
    // Imported again, the addresses are kept already: none is added twice.
    expect(planPostImport(after, source, '2026-11-24').archiveRedirects).toEqual([]);
    // Without category and tag pages, none is kept, and the review says each can't be.
    const flat = applyOperations(s, [{ type: 'collection.create', collectionId: 'posts', termArchives: false }]).state;
    const unarchived = planPostImport(flat, source, '2026-11-24');
    expect(unarchived.archiveRedirects).toEqual([]);
    expect(unarchived.archiveRedirectsLost.map((l) => [l.from, l.reason])).toEqual(
      ['/category/soil-science/', '/tag/nitrogen/', '/tag/cover-crops/', '/tag/rye/', '/tag/legumes/'].map((from) => [
        from,
        'the Posts collection has no category and tag pages'
      ])
    );
    // A site installed under a path had its archives under it too.
    const under = await readWordPress(
      wxr(
        [post(1, 'Grazing paradox', term('post_tag', 'nitrogen', 'Nitrogen'))],
        '<wp:base_blog_url>https://old.example/news</wp:base_blog_url>'
      ),
      pages(s)
    );
    expect(planPostImport(s, under, '2026-11-24').archiveRedirects).toEqual([{ from: '/news/tag/nitrogen/', to: '/blog/tag/nitrogen/' }]);
    // A Markdown folder names no old site, so it has no archive addresses to keep.
    expect(planPostImport(s, { ...source, kind: 'markdown', site: undefined, siteKey: undefined }, '2026-11-24').archiveRedirects).toEqual(
      []
    );
  });

  it('issue 1512: keeps an old archive address with the collection when it moves before its post is published, and says which can’t be kept', async () => {
    const term = (domain: string, slug: string, label: string) =>
      `<category domain="${domain}" nicename="${slug}"><![CDATA[${label}]]></category>`;
    const post = (
      id: number,
      title: string,
      terms: string,
      status = 'publish',
      link = `https://old.example/2020/${id}/`,
      body = '<p>No links.</p>'
    ) => item(id, { title, link, 'wp:status': status, 'wp:post_date': `2020-01-0${id} 00:00:00` }, body) + terms;
    const s = applyOperations(site(), [{ type: 'redirect.add', from: '/tag/rye/', to: '/' }]).state;
    const source = await readWordPress(
      wxr([
        post(1, 'Rye', term('post_tag', 'rye', 'Rye') + term('post_tag', 'field_notes', 'Field notes') + term('post_tag', 'aux', 'Aux')),
        post(2, 'Later', term('post_tag', 'legumes', 'Legumes'), 'draft'),
        // A post whose own old address is a tag's: the post keeps it.
        post(3, 'Clover', term('post_tag', 'clover', 'Clover'), 'publish', 'https://old.example/tag/clover/')
      ]),
      pages(s)
    );
    const { plan, after } = commit(s, source);
    expect(plan.archiveRedirects).toEqual([
      { from: '/tag/field_notes/', to: '/blog/tag/field-notes/' },
      { from: '/tag/legumes/', to: '/blog/tag/legumes/', pending: true }
    ]);
    // One kept already for something else stays so, and one no system can make is said; the post's own is neither.
    expect(plan.archiveRedirectsLost.map((l) => [l.from, l.reason])).toEqual([
      ['/tag/rye/', 'it is already a redirect to /'],
      // Its archive takes an ID every system can make a folder of, but the old address can't be one.
      ['/tag/aux/', '"aux" can’t be part of an old address: Windows keeps the name for a device, so the website couldn’t be built there']
    ]);
    expect(after.collections.posts.settings.taxonomies.tags.terms['aux-2']).toEqual({
      label: 'Aux',
      wordpressSlug: source.siteKey ? `${source.siteKey} aux` : 'aux'
    });
    expect(after.site.redirects).toContainEqual({ from: '/tag/legumes/', custom: true, to: '/blog/tag/legumes/', archiveOf: 'posts' });
    expect(after.site.redirects).toContainEqual({
      from: '/tag/field_notes/',
      custom: true,
      to: '/blog/tag/field-notes/',
      archiveOf: 'posts'
    });
    // Moved before its draft is published, the old address goes with the collection, and works once it is.
    const moved = applyOperations(after, [{ type: 'collection.update', collectionId: 'posts', route: '/journal/' }]).state;
    expect(resolveRedirects(moved, 'website').problems).toContainEqual({
      kind: 'pending',
      from: '/tag/legumes/',
      to: '/journal/tag/legumes/'
    });
    expect(validateState(moved).filter((d) => d.code === 'REDIRECT_PATH_MISSING')).toEqual([]);
    const later = Object.values(moved.collections.posts.entries).find((e) => e.title === 'Later')!;
    const published = applyOperations(moved, [{ type: 'entry.update', collectionId: 'posts', entryId: later.id, draft: false }]).state;
    expect(resolveRedirects(published, 'website').live.find((r) => r.from === '/tag/legumes/')?.to).toBe('/journal/tag/legumes/');
    // An old address the engine keeps for a collection's archive must be one of its archive's.
    expect(() => applyOperations(after, [{ type: 'redirect.add', from: '/tag/oats/', to: '/about/', archiveOf: 'posts' }])).toThrow(
      /archive pages/
    );
    expect(() => applyOperations(after, [{ type: 'redirect.add', from: '/tag/oats/', to: '/blog/tag/oats/', archiveOf: 'nope' }])).toThrow(
      /does not exist/
    );
  });

  it('issue 1869: keeps old addresses under the folder the website is published in, never naming that folder twice', async () => {
    const term = (domain: string, slug: string, label: string) =>
      `<category domain="${domain}" nicename="${slug}"><![CDATA[${label}]]></category>`;
    const installed = '<wp:base_blog_url>https://old-poolside.example/reading/</wp:base_blog_url>';
    const export_item =
      item(
        1,
        {
          title: 'December reading list',
          link: 'https://old-poolside.example/reading/2025/12/december-reading-list/',
          'wp:status': 'publish',
          'wp:post_date': '2025-12-01 00:00:00'
        },
        '<p>See <a href="https://old-poolside.example/reading/category/events/programmes/">the programmes</a>.</p>'
      ) +
      term('category', 'programmes', 'Programmes') +
      term('post_tag', 'night-reading', 'Night reading');
    const export_ = wxr([export_item], installed);
    const at = (url: string) => applyOperations(site(), [{ type: 'site.update', baseUrl: url }]).state;

    // Published where the old site was: each old address is kept as the website's own, under its folder once.
    const s = at('https://old-poolside.example/reading');
    const { plan, after } = commit(s, await readWordPress(export_, pages(s)));
    expect(plan.posts[0]).toMatchObject({ redirectFrom: '/2025/12/december-reading-list/' });
    expect(plan.posts[0].lostAddress).toBeUndefined();
    expect(plan.archiveRedirects).toEqual([
      { from: '/category/programmes/', to: '/blog/category/programmes/' },
      { from: '/tag/night-reading/', to: '/blog/tag/night-reading/' },
      { from: '/category/events/programmes/', to: '/blog/category/programmes/' }
    ]);
    expect(plan.archiveRedirectsLost).toEqual([]);
    // The old address of a category under another is sent on too, and the post's link to it goes to the category's
    // archive on the website (#2278), so the review no longer lists it, skipping or updating.
    expect(plan.posts[0].body).toEqual([
      {
        type: 'p',
        spans: [
          { text: 'See ' },
          { text: 'the programmes', link: { type: 'collection', target: 'posts', term: { taxonomy: 'categories', id: 'programmes' } } },
          { text: '.' }
        ]
      }
    ]);
    expect(plan.oldSiteLinks).toEqual([]);
    expect(selectPlan(plan, 'skip').oldSiteLinks).toEqual([]);
    expect(selectPlan(plan, 'update').oldSiteLinks).toEqual([]);
    // The post's one link names a category under another the export doesn't define, so `events` may be the folder's
    // or a parent's: the folders are WordPress's own, and their addresses counted apart as unverified (#6294).
    expect(postImportPreview('r', plan)).toMatchObject({
      redirects: 1,
      redirectsLost: 0,
      archiveRedirects: {
        kept: 0,
        pending: 0,
        lost: [],
        unverified: [
          { grouping: 'categories', folder: '/reading/category/', addresses: 2 },
          { grouping: 'tags', folder: '/reading/tag/', addresses: 1 }
        ]
      }
    });
    const rules = generateHostRedirects(publishedState(after))!;
    const route = plan.posts[0].route;
    expect(rules).toContain(`/reading/2025/12/december-reading-list/ /reading${route} 301`);
    expect(rules).toContain('/reading/category/programmes/ /reading/blog/category/programmes/ 301');
    expect(rules).toContain('/reading/tag/night-reading/ /reading/blog/tag/night-reading/ 301');
    expect(rules).not.toContain('/reading/reading/');
    // Read again, the post is known by its old address, and links to it go to its entry.
    const known = knownPosts(after);
    expect(known).toMatchObject({
      paths: { '/2025/12/december-reading-list/': { site: 'https://old-poolside.example/reading' } },
      mount: '/reading'
    });
    expect(planPostImport(after, await readWordPress(export_, pages(after), undefined, known), '2026-11-24').archiveRedirects).toEqual([]);
    // A later export leaves the post out: links to it go to its entry, and links to a page of the website to that page.
    const entry = Object.values(after.collections.posts.entries)[0];
    const about = Object.values(after.pages).find((pg) => pg.route === '/about/')!;
    const linking = (links: string) =>
      item(
        2,
        {
          title: 'January reading list',
          link: 'https://old-poolside.example/reading/2026/01/january-reading-list/',
          'wp:status': 'publish',
          'wp:post_date': '2026-01-01 00:00:00'
        },
        `<p>${links}<a href="https://old-poolside.example/reading/category/workshops/">workshops</a> <a href="https://old-poolside.example/reading/category/events/workshops/">events</a></p>`
      ) + term('category', 'workshops', 'Workshops');
    const later = await readWordPress(
      wxr(
        [
          linking(
            '<a href="https://old-poolside.example/reading/2025/12/december-reading-list/">December</a> <a href="/reading/about/#team">team</a> <a href="/reading%2Fabout/">escaped</a> '
          )
        ],
        installed
      ),
      pages(after),
      undefined,
      known
    );
    expect(later.posts[0].body[0]).toMatchObject({
      spans: expect.arrayContaining([
        { text: 'December', link: { type: 'entry', target: entry.id } },
        { text: 'team', link: { type: 'page', target: about.id, anchor: 'team' } },
        // A part that reads as two once decoded is no address under the folder: kept as the old site's.
        { text: 'escaped', link: { type: 'url', target: 'https://old-poolside.example/reading%2Fabout/' } }
      ])
    });
    // With the earlier post read again alongside a new one, skipping or updating, every archive link the new post keeps
    // (the category's own, met twice, and the one under another) goes to the category's archive on the website.
    const again = planPostImport(
      after,
      await readWordPress(wxr([export_item, linking('')], installed), pages(after), undefined, known),
      '2026-11-24'
    );
    expect(again.posts.map((pp) => !!pp.existing)).toEqual([true, false]);
    const workshops = { type: 'collection', target: 'posts', term: { taxonomy: 'categories', id: 'workshops' } };
    expect(
      again.posts[1].body.flatMap((b) => ('spans' in b ? b.spans : [])).flatMap((sp) => (sp.link ? [[sp.text, sp.link]] : []))
    ).toEqual([
      ['workshops', workshops],
      ['events', workshops]
    ]);
    expect(selectPlan(again, 'skip').oldSiteLinks.filter((l) => l.url.includes('/category/'))).toEqual([]);
    expect(selectPlan(again, 'update').oldSiteLinks.filter((l) => l.url.includes('/category/'))).toEqual([]);

    // Published in another folder, the old addresses are outside the website: the review says none can be kept.
    const elsewhere = at('https://old-poolside.example/library');
    const away = planPostImport(elsewhere, await readWordPress(export_, pages(elsewhere)), '2026-11-24');
    expect(away.posts[0].redirectFrom).toBeUndefined();
    expect(away.posts[0].lostAddress).toBe('/reading/2025/12/december-reading-list/');
    expect(away.archiveRedirects).toEqual([]);
    expect(away.archiveRedirectsLost.map((l) => [l.from, l.reason])).toEqual(
      ['/reading/category/programmes/', '/reading/tag/night-reading/', '/reading/category/events/programmes/'].map((from) => [
        from,
        'it is outside /library/, where the website is published'
      ])
    );
    expect(away.posts[0].notes).toContain(
      'Its old address (/reading/2025/12/december-reading-list/) can’t keep working, because it is outside /library/, where the website is published.'
    );
    expect(postImportPreview('r', away)).toMatchObject({
      redirects: 0,
      redirectsLost: 1,
      archiveRedirects: { kept: 0, lost: expect.arrayContaining([{ from: '/reading/tag/night-reading/', reason: expect.any(String) }]) }
    });
    // The post's link to the category goes to its archive on the website all the same, in the folder it is in (#2278).
    expect(selectPlan(away, 'skip').oldSiteLinks).toEqual([]);
    expect(away.posts[0].body.flatMap((b) => ('spans' in b ? b.spans : [])).find((sp) => sp.link)?.link).toEqual({
      type: 'collection',
      target: 'posts',
      term: { taxonomy: 'categories', id: 'programmes' }
    });
    // Read again with a new post, skipping lists only the addresses the new post's terms can't keep.
    const { after: awayAfter } = commit(elsewhere, await readWordPress(export_, pages(elsewhere)));
    const awayAgain = planPostImport(
      awayAfter,
      await readWordPress(wxr([export_item, linking('')], installed), pages(awayAfter), undefined, knownPosts(awayAfter)),
      '2026-11-24'
    );
    expect(selectPlan(awayAgain, 'skip').archiveRedirectsLost.map((l) => l.from)).toEqual([
      '/reading/category/workshops/',
      '/reading/category/events/workshops/'
    ]);
    expect(selectPlan(awayAgain, 'update').archiveRedirectsLost.map((l) => l.from)).toHaveLength(5);
    // A linked archive address with a part that reads as two once decoded is no category's, and is never kept.
    const escaped = wxr([export_item.replace('/reading/category/events/programmes/', '/reading/category/events%2Fprogrammes/')], installed);
    const escapedPlan = planPostImport(s, await readWordPress(escaped, pages(s)), '2026-11-24');
    expect(escapedPlan.archiveRedirects.map((r) => r.from)).toEqual(['/category/programmes/', '/tag/night-reading/']);
    expect(escapedPlan.oldSiteLinks).toEqual([{ url: 'https://old-poolside.example/reading/category/events%2Fprogrammes/', posts: 1 }]);

    // A folder spelled with capitals is the website's own spelling: the addresses under it are kept all the same.
    const capital = applyOperations(site(), [{ type: 'site.update', baseUrl: 'https://old-poolside.example/Reading' }]).state;
    const capitalExport = wxr(
      [
        item(
          1,
          {
            title: 'December reading list',
            link: 'https://old-poolside.example/Reading/2025/12/december-reading-list/',
            'wp:status': 'publish',
            'wp:post_date': '2025-12-01 00:00:00'
          },
          '<p>See <a href="https://old-poolside.example/Reading/category/events/programmes/">the programmes</a>.</p>'
        ) + term('category', 'programmes', 'Programmes')
      ],
      '<wp:base_blog_url>https://old-poolside.example/Reading/</wp:base_blog_url>'
    );
    const capitalPlan = planPostImport(capital, await readWordPress(capitalExport, pages(capital)), '2026-11-24');
    expect(capitalPlan.posts[0].redirectFrom).toBe('/2025/12/december-reading-list/');
    expect(capitalPlan.archiveRedirects.map((r) => r.from)).toEqual(['/category/programmes/', '/category/events/programmes/']);
    expect(capitalPlan.archiveRedirectsLost).toEqual([]);

    // At the host's root, the old addresses are kept as they were.
    const root = at('https://old-poolside.example');
    const rooted = planPostImport(root, await readWordPress(export_, pages(root)), '2026-11-24');
    expect(rooted.posts[0].redirectFrom).toBe('/reading/2025/12/december-reading-list/');
    expect(rooted.archiveRedirects.map((r) => r.from)).toEqual([
      '/reading/category/programmes/',
      '/reading/tag/night-reading/',
      '/reading/category/events/programmes/'
    ]);
  });

  it('issue 1512: keeps the archive addresses of the terms each post keeps, inside the site’s installation, waiting as the posts imported leave them', async () => {
    const s = site();
    const term = (domain: string, slug: string, label: string) =>
      `<category domain="${domain}" nicename="${slug}"><![CDATA[${label}]]></category>`;
    const post = (id: number, title: string, terms: string, status = 'publish', body = '<p>No links.</p>') =>
      item(
        id,
        { title, link: `https://old.example/news/2020/${id}/`, 'wp:status': status, 'wp:post_date': `2020-01-0${id} 00:00:00` },
        body
      ) + terms;
    const installed = '<wp:base_blog_url>https://old.example/news</wp:base_blog_url>';
    // A draft with more tags than a post keeps: the last is not brought, so its address is not kept.
    const many = Array.from({ length: 51 }, (_, i) => term('post_tag', `t${i + 1}`, `Tag ${i + 1}`)).join('');
    const links =
      '<p><a href="https://old.example/news/category/farming/soil/">Soil</a> and <a href="https://old.example/category/soil/">another site’s</a>.</p>';
    const source = await readWordPress(
      wxr([post(1, 'Soil', term('category', 'soil', 'Soil'), 'publish', links), post(2, 'Many', many, 'draft')], installed),
      pages(s)
    );
    const plan = planPostImport(s, source, '2026-11-24');
    const froms = plan.archiveRedirects.map((r) => r.from);
    expect(froms.slice(0, 2)).toEqual(['/news/category/soil/', '/news/tag/t1/']);
    expect(froms).toHaveLength(52);
    expect(froms).not.toContain('/news/tag/t51/');
    // A category under another, as a post links to it, inside the installation; never another installation's.
    expect(froms.at(-1)).toBe('/news/category/farming/soil/');
    expect(froms).not.toContain('/category/soil/');

    // Imported again: one post already here gains a category a new draft has too, and links to its archive, which shows
    // the folder the old site served categories from (#6294).
    const { after: first } = commit(s, await readWordPress(wxr([post(1, 'Soil', '')], installed), pages(s)));
    const toLoam = '<p><a href="https://old.example/news/category/loam/">Loam</a>.</p>';
    const again = await readWordPress(
      wxr(
        [post(1, 'Soil', term('category', 'loam', 'Loam'), 'publish', toLoam), post(3, 'Draft', term('category', 'loam', 'Loam'), 'draft')],
        installed
      ),
      pages(first)
    );
    const both = planPostImport(first, again, '2026-11-24');
    const preview = postImportPreview('r', both);
    // Skipping, only the draft is filed under it, so its archive waits; updating, the published post is too.
    expect(preview.archiveRedirects).toEqual({ kept: 1, pending: 1, lost: [] });
    expect(preview.update?.archiveRedirects).toEqual({ kept: 1, pending: 0, lost: [] });
    // With nothing new to import, skipping keeps no address.
    const onlyOld = planPostImport(
      first,
      await readWordPress(wxr([post(1, 'Soil', term('category', 'loam', 'Loam'))], installed), pages(first)),
      '2026-11-24'
    );
    expect(selectPlan(onlyOld, 'skip').archiveRedirects).toEqual([]);
    expect(selectPlan(onlyOld, 'update').archiveRedirects).toEqual([{ from: '/news/category/loam/', to: '/blog/category/loam/' }]);
    // An installation at a path spelled in another script is read as routes spell it.
    const native = await readWordPress(
      wxr(
        [
          post(
            1,
            'Soil',
            term('category', 'soil', 'Soil'),
            'publish',
            '<p><a href="https://old.example/%E6%97%A5%E8%A8%98/category/farming/soil/">Soil</a>.</p>'
          )
        ],
        '<wp:base_blog_url>https://old.example/%E6%97%A5%E8%A8%98</wp:base_blog_url>'
      ),
      pages(s)
    );
    expect(planPostImport(s, native, '2026-11-24').archiveRedirects.map((r) => r.from)).toEqual([
      '/日記/category/soil/',
      '/日記/category/farming/soil/'
    ]);
  });

  it('keeps a nested WordPress category alias when the collection moves into the original installation path', async () => {
    const s = site();
    const old = '/news/category/farming/soil/';
    const regular = '/news/category/soil/';
    const post =
      item(
        1,
        { title: 'Tidal soil', link: 'https://old.example/news/2020/soil/', 'wp:status': 'publish', 'wp:post_date': '2020-01-01 00:00:00' },
        `<p><a href="https://old.example${old}">Soil</a>.</p>`
      ) + '<category domain="category" nicename="soil">Soil</category>';
    const source = await readWordPress(wxr([post], '<wp:base_blog_url>https://old.example/news</wp:base_blog_url>'), pages(s));
    const { after } = commit(s, source);
    const alias = (state: ProjectState) => resolveRedirects(state, 'website').live.find((rule) => rule.from === old)?.to;
    expect(alias(after)).toBe('/blog/category/soil/');

    const moved = applyOperations(after, [{ type: 'collection.update', collectionId: 'posts', route: '/news/' }]).state;
    expect(alias(moved)).toBe(regular);
    expect(moved.site.redirects?.some((rule) => rule.from === regular)).toBe(false);
    expect(() => applyOperations(moved, [{ type: 'redirect.add', from: '/news/category/other/place/', to: '/' }])).toThrow(/archive pages/);
    expect(() => applyOperations(moved, [{ type: 'redirect.update', from: old, to: '/' }])).toThrow(/archive folders/);

    const onward = applyOperations(moved, [{ type: 'collection.update', collectionId: 'posts', route: '/notes/' }]).state;
    expect(alias(onward)).toBe('/notes/category/soil/');
  });

  it('can import a nested WordPress category alias under an existing collection that uses the original installation path', async () => {
    const s = applyOperations(site(), [
      { type: 'collection.create', collectionId: 'posts', kind: 'editorial', name: 'Posts', route: '/news/' }
    ]).state;
    const old = '/news/category/farming/soil/';
    const post =
      item(
        1,
        { title: 'Tidal soil', link: 'https://old.example/news/2020/soil/', 'wp:status': 'publish', 'wp:post_date': '2020-01-01 00:00:00' },
        `<p><a href="https://old.example${old}">Soil</a>.</p>`
      ) + '<category domain="category" nicename="soil">Soil</category>';
    const source = await readWordPress(wxr([post], '<wp:base_blog_url>https://old.example/news</wp:base_blog_url>'), pages(s));
    const { plan, after } = commit(s, source);
    expect(plan.archiveRedirectsLost).toEqual([]);
    expect(resolveRedirects(after, 'website').live.find((rule) => rule.from === old)?.to).toBe('/news/category/soil/');
  });

  it('issue 1512: reads each old archive address once, as the website follows it, and names terms as before', async () => {
    const term = (domain: string, slug: string, label: string) =>
      `<category domain="${domain}" nicename="${slug}"><![CDATA[${label}]]></category>`;
    const post = (id: number, title: string, terms: string) =>
      item(
        id,
        { title, link: `https://old.example/2020/${id}/`, 'wp:status': 'publish', 'wp:post_date': `2020-01-0${id} 00:00:00` },
        '<p>No links.</p>'
      ) + terms;
    // An old address already leading on, through another, to the archive it would go to: it works, and is left so.
    const s = applyOperations(site(), [
      { type: 'redirect.add', from: '/old-rye/', to: '/blog/tag/rye/' },
      { type: 'redirect.add', from: '/tag/rye/', to: '/old-rye/' }
    ]).state;
    // Two terms whose WordPress IDs read as one address once folded: the first has it, with the posts that bring it.
    const source = await readWordPress(
      wxr([
        post(1, 'Bread', term('post_tag', 'rye', 'Rye')),
        post(2, 'Grain', term('post_tag', 'ｒｙｅ', 'Rye grain')),
        post(3, 'Tokyo', term('post_tag', 'constructor', '東京'))
      ]),
      pages(s)
    );
    const plan = planPostImport(s, source, '2026-11-24');
    expect(plan.archiveRedirectsLost).toEqual([]);
    expect(plan.archiveRedirects.map((r) => r.from)).not.toContain('/tag/rye/');
    // Without it, the address goes to the first term's archive, brought by its own post alone.
    const fresh = planPostImport(site(), source, '2026-11-24');
    expect(fresh.archiveRedirects.filter((r) => r.from === '/tag/rye/')).toEqual([{ from: '/tag/rye/', to: '/blog/tag/rye/' }]);
    // With the term whose archive it waits for, whichever posts already here are updated (#5708).
    // Its folder is WordPress's own, which no link shows (#6294).
    expect(fresh.archiveSources['/tag/rye/']).toEqual({ keys: ['wp:1'], life: 'tags\nrye', unverified: 'tags' });
    // A slug no ID can be falls back to the name, in its own script (#5733): only a device's name is numbered.
    expect(plan.newTermIds.tags).toEqual(['rye', 'rye-grain', '東京']);
    // A site installed at a path no route can spell has no archive addresses to keep.
    const odd = await readWordPress(
      wxr([post(1, 'Bread', term('post_tag', 'oats', 'Oats'))], '<wp:base_blog_url>https://old.example/a%2Fb</wp:base_blog_url>'),
      pages(s)
    );
    expect(planPostImport(s, odd, '2026-11-24')).toMatchObject({ archiveRedirects: [], archiveRedirectsLost: [] });
  });

  it('says when a featured picture is not in the export', async () => {
    const source = await readWordPress(
      wxr([
        item(1, { title: 'Pictured', 'wp:status': 'publish', 'wp:post_date': '2020-01-01 00:00:00' }, 'Text') +
          '<wp:postmeta><wp:meta_key>_thumbnail_id</wp:meta_key><wp:meta_value>99</wp:meta_value></wp:postmeta>'
      ]),
      {}
    );
    expect(source.posts[0].featured).toBeUndefined();
    expect(source.posts[0].notes).toContain(
      'Its featured picture was left out: the export does not include it. Export All content to bring pictures’ details along.'
    );
  });

  it('brings SVG drawings as pictures, which the import rebuilds as Assets does (#3876)', async () => {
    const path = wxr([
      item(
        1,
        { title: 'Logo', 'wp:status': 'publish', 'wp:post_date': '2020-01-01 00:00:00' },
        '<img src="https://old.example/wp-content/uploads/logo.svg" alt="Logo">'
      )
    ]);
    mkdirSync(join(path, '..', 'uploads'));
    writeFileSync(join(path, '..', 'uploads', 'logo.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
    const source = await readWordPress(path, {});
    expect(source.media).toHaveLength(1);
    expect(realpathSync(source.media[0].path!)).toBe(realpathSync(join(path, '..', 'uploads', 'logo.svg')));
    expect(source.media[0].problem).toBeUndefined();
  });
});

describe('reading a WordPress export: galleries (#1513)', () => {
  const attachment = (id: number, url: string, extra = '') =>
    `<wp:post_id>${id}</wp:post_id><wp:post_type>attachment</wp:post_type><wp:attachment_url><![CDATA[${url}]]></wp:attachment_url>${extra}`;
  const alt = (text: string) =>
    `<wp:postmeta><wp:meta_key>_wp_attachment_image_alt</wp:meta_key><wp:meta_value><![CDATA[${text}]]></wp:meta_value></wp:postmeta>`;
  const published = { title: 'Gallery', 'wp:status': 'publish', 'wp:post_date': '2018-01-02 00:00:00' };
  const withUploads = (path: string, files: string[]) => {
    for (const f of files) {
      mkdirSync(join(path, '..', 'wp-content/uploads/2018/01'), { recursive: true });
      writeFileSync(join(path, '..', 'wp-content/uploads/2018/01', f), `picture ${f}`);
    }
    return path;
  };

  it('brings a gallery’s pictures into the post, one after another, from the attachments the export lists', async () => {
    const path = withUploads(
      wxr([
        attachment(5000, 'https://site.example/wp-content/uploads/2018/01/g1-100.jpg', alt('First "pic" <b>')),
        attachment(5001, 'https://site.example/wp-content/uploads/2018/01/g2-100.jpg'),
        attachment(5002, 'https://site.example/wp-content/uploads/2018/01/g3-100.jpg'),
        item(
          1,
          published,
          'Before.\n\n[caption]<img src="https://site.example/wp-content/uploads/2018/01/g2-100.jpg" alt="Solo"> Solo[/caption]\n\n[gallery ids="5002,5000,5002,5001" columns="3"]\n\nAfter.'
        )
      ]),
      ['g1-100.jpg', 'g2-100.jpg', 'g3-100.jpg']
    );
    const source = await readWordPress(path, {});
    const [post] = source.posts;
    // In the order the gallery names them, not by ID.
    expect(text(post.body)).toEqual(['Before.', '[m1]', '[m2]', '[m3]', '[m1]', 'After.']);
    expect(post.body[1]).toEqual({ type: 'image', assetId: 'm1', alt: 'Solo', caption: 'Solo' });
    expect(post.body[3]).toEqual({ type: 'image', assetId: 'm3', alt: 'First "pic" <b>' });
    expect(post.body[4]).toEqual({ type: 'image', assetId: 'm1', alt: '' });
    const uploaded = (f: string) => join(path, '..', 'wp-content/uploads/2018/01', f);
    expect(source.media.map((m) => m.path)).toEqual([uploaded('g2-100.jpg'), uploaded('g3-100.jpg'), uploaded('g1-100.jpg')]);
    expect(post.notes).toEqual([]);
  });

  it('says how many of a gallery’s pictures were left out when the export does not list them', async () => {
    const path = withUploads(
      wxr([
        attachment(5000, 'https://site.example/wp-content/uploads/2018/01/g1-100.jpg'),
        item(1, published, '[gallery ids="5000, 5002"]\n\n[gallery include="7,8,9"]')
      ]),
      ['g1-100.jpg']
    );
    const [post] = (await readWordPress(path, {})).posts;
    expect(text(post.body)).toEqual(['[m1]']);
    expect(post.notes).toEqual([
      'Left out 4 pictures of 2 galleries (1 of 2, 3 of 3): the export does not include them. Export All content to bring pictures’ details along.'
    ]);
  });

  it('counts a picture two galleries go without once (#3647)', async () => {
    const path = withUploads(wxr([item(1, published, '[gallery ids="7,8"]\n\n[gallery ids="8"]')]), []);
    const [post] = (await readWordPress(path, {})).posts;
    expect(post.notes).toEqual([
      'Left out 2 pictures of 2 galleries (2 of 2, 1 of 1): the export does not include them. Export All content to bring pictures’ details along.'
    ]);
  });

  it('shows a gallery that names no pictures with the pictures attached to its post, in their order', async () => {
    const path = withUploads(
      wxr([
        attachment(
          5005,
          'https://site.example/wp-content/uploads/2018/01/g3-100.jpg',
          '<wp:post_parent>1</wp:post_parent><wp:menu_order>2</wp:menu_order>'
        ),
        attachment(
          5000,
          'https://site.example/wp-content/uploads/2018/01/g1-100.jpg',
          '<wp:post_parent>1</wp:post_parent><wp:menu_order>2</wp:menu_order>'
        ),
        attachment(
          5001,
          'https://site.example/wp-content/uploads/2018/01/g2-100.jpg',
          '<wp:post_parent>1</wp:post_parent><wp:menu_order>1</wp:menu_order>'
        ),
        attachment(
          5007,
          'https://site.example/wp-content/uploads/2018/01/g4%2Ejpg?download=menu.pdf',
          '<wp:post_parent>1</wp:post_parent><wp:menu_order>3</wp:menu_order>'
        ),
        attachment(
          5004,
          'https://site.example/wp-content/uploads/2018/01/menu.pdf',
          '<wp:post_parent>1</wp:post_parent><wp:post_mime_type>application/pdf</wp:post_mime_type>'
        ),
        attachment(5006, 'https://site.example/wp-content/uploads/2018/01/song.mp3', '<wp:post_parent>1</wp:post_parent>'),
        attachment(5003, 'https://site.example/wp-content/uploads/2018/01/other.jpg', '<wp:post_parent>2</wp:post_parent>'),
        item(1, published, '[gallery]'),
        item(2, { ...published, title: 'Empty' }, 'Text\n\n[gallery exclude="5003"]')
      ]),
      ['g1-100.jpg', 'g2-100.jpg', 'g3-100.jpg', 'g4.jpg']
    );
    const source = await readWordPress(path, {});
    const [one, two] = source.posts;
    // By menu order, then by ID; the document and the sound are no pictures of the gallery, and a picture's address
    // is judged by its file's name, not its query.
    expect(text(one.body)).toEqual(['[m1]', '[m2]', '[m3]', '[m4]']);
    expect(source.media.map((m) => m.ref.split('/').pop())).toEqual([
      'g2-100.jpg',
      'g1-100.jpg',
      'g3-100.jpg',
      'g4%2Ejpg?download=menu.pdf'
    ]);
    expect(one.notes).toEqual([]);
    expect(text(two.body)).toEqual(['Text']);
    expect(two.notes).toEqual(['Left out a gallery: the export lists no pictures for it.']);
  });

  it('keeps a picture’s description as written, ignores exclude beside ids, and caps what a post’s galleries bring', async () => {
    const many = Array.from({ length: 300 }, (_, i) =>
      attachment(6000 + i, `https://site.example/wp-content/uploads/2018/01/p${i}.jpg`, '<wp:post_parent>1</wp:post_parent>')
    );
    const path = withUploads(
      wxr([
        item(1, published, '[gallery ids="5000" exclude="5000"]\n\n[gallery]\n\n[gallery]'),
        attachment(5000, 'https://site.example/wp-content/uploads/2018/01/g1-100.jpg', alt('Band [audio] live')),
        ...many
      ]),
      ['g1-100.jpg']
    );
    const [post] = (await readWordPress(path, {})).posts;
    expect(post.body[0]).toEqual({ type: 'image', assetId: 'm1', alt: 'Band [audio] live' });
    expect(post.body).toHaveLength(500);
    expect(post.notes).toEqual(['Left out 101 gallery pictures past the first 500: a post brings at most 500 from its galleries.']);
  });

  it('reads a gallery’s attributes as WordPress does', async () => {
    const ids = Array.from({ length: 400 }, (_, i) => 10000 + i).join(',');
    const path = withUploads(
      wxr([
        attachment(7, 'https://site.example/wp-content/uploads/2018/01/g1-100.jpg'),
        attachment(8, 'https://site.example/wp-content/uploads/2018/01/g2-100.jpg'),
        attachment(9, 'https://site.example/wp-content/uploads/2018/01/g3-100.jpg'),
        ...Array.from({ length: 400 }, (_, i) => attachment(10000 + i, 'https://site.example/wp-content/uploads/2018/01/g1-100.jpg')),
        item(1, published, '[gallery title="examples ids=9" ids=\'7\']'),
        item(2, published, '[gallery ids=7,8/]'),
        item(3, published, '[gallery ids="" include=8]'),
        item(4, published, `[gallery ids="${ids}"]`),
        item(5, published, '[gallery ids="9,404"]'),
        item(6, published, '[gallery ids="404"]'),
        item(7, published, `[gallery ids="8" ids="7"${' '.repeat(11_000)}]`)
      ]),
      ['g1-100.jpg', 'g2-100.jpg', 'g3-100.jpg']
    );
    const source = await readWordPress(path, {});
    const refs = (p: SourcePost) =>
      p.body.map((b) =>
        source.media
          .find((m) => 'assetId' in b && m.key === b.assetId)
          ?.ref.split('/')
          .pop()
      );
    const [named, closed, included, long, half, gone, later] = source.posts;
    expect(refs(later)).toEqual(['g1-100.jpg']);
    expect(refs(named)).toEqual(['g1-100.jpg']);
    expect(refs(closed)).toEqual(['g1-100.jpg', 'g2-100.jpg']);
    expect(refs(included)).toEqual(['g2-100.jpg']);
    // A gallery naming hundreds of pictures is still one gallery.
    expect([long.body.length, long.notes]).toEqual([400, []]);
    expect(half.notes).toEqual([
      'Left out 1 of a gallery’s 2 pictures: the export does not include it. Export All content to bring pictures’ details along.'
    ]);
    expect(gone.notes).toEqual([
      'Left out a gallery’s picture: the export does not include it. Export All content to bring pictures’ details along.'
    ]);
  });
});

/** A folder of Markdown files, by name. */
function mdFolder(files: Record<string, string>): string {
  const dir = mkdtempSync(join(scratch, 'mdf-'));
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(join(dir, name, '..'), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
  return dir;
}

describe('reading Markdown posts: drafts, dates and text', () => {
  it('reads a quote of two paragraphs as one quote (#3644)', async () => {
    const source = await readMarkdownFolder(
      mdFolder({ 'quote.md': '---\ntitle: Quote\ndate: 2020-01-01\n---\n> First\n>\n> Second\n\nAfter.' }),
      {}
    );
    expect(source.posts[0].body).toEqual([
      { type: 'blockquote', spans: [{ text: 'First\nSecond' }] },
      { type: 'p', spans: [{ text: 'After.' }] }
    ]);
  });

  it('never publishes a post whose draft setting it could not read', async () => {
    const source = await readMarkdownFolder(
      mdFolder({
        'tagged.md': '---\ntitle: Tagged\ndate: 2020-01-01\ndraft: !!bool true\n---\nText',
        'nested.md': '---\ntitle: Nested\ndate: 2020-01-01\ndraft:\n  value: true\n---\nText',
        'twice.md': '---\ntitle: Twice\ndate: 2020-01-01\ndraft: false\ndraft: true\n---\nText',
        'plain.md': '---\ntitle: Plain\ndate: 2020-01-01\n---\nText',
        '_ignored.md': '---\ntitle: Ignored\n---\n'
      }),
      {}
    );
    expect(source.posts.map((p) => [p.title, p.draft, p.draftReason])).toEqual([
      ['Nested', true, 'its draft setting could not be read'],
      ['Plain', false, undefined],
      ['Tagged', true, undefined],
      ['Twice', true, 'its draft setting could not be read']
    ]);
  });

  it('takes the date its settings give over its name, and a name’s date only when the calendar has it', async () => {
    const source = await readMarkdownFolder(
      mdFolder({ '2023-02-30-notes.md': 'Notes', '2019-05-01-later.md': '---\ndate: 2019-06-02\n---\nText' }),
      {}
    );
    expect(source.posts.map((p) => [p.from, p.date, p.slug])).toEqual([
      ['2019-05-01-later.md', '2019-06-02', 'later'],
      ['2023-02-30-notes.md', null, 'notes']
    ]);
  });

  it('keeps code as written: an indented block, and a reference inside a fence', async () => {
    const html = markdownToHtml(
      'Intro\n\n    <a href="https://x.example/">not a link</a>\n\n```\n[ref]: https://sample.example/\n```\n\n[manual][ref]\n\n[ref]: https://real.example/'
    );
    expect(html).toContain('<pre>&lt;a href="https://x.example/"&gt;not a link&lt;/a&gt;</pre>');
    expect(html).toContain('<pre>[ref]: https://sample.example/</pre>');
    expect(html).toContain('<a href="https://real.example/">manual</a>');
  });

  it('reads a destination’s character references once', () => {
    const source = '[offers](https://example.org/?a=1&amp;b=2)';
    const blocks = htmlToRichTextFromMarkdown(source);
    expect(blocks[0]).toMatchObject({ spans: [{ text: 'offers', link: { type: 'url', target: 'https://example.org/?a=1&b=2' } }] });
  });

  it('stops a post whose references would grow it past what a post holds, and keeps it a draft', async () => {
    const long = `https://example.org/${'a'.repeat(2000)}`;
    const source = await readMarkdownFolder(
      mdFolder({ 'big.md': `---\ntitle: Big\ndate: 2020-01-01\n---\n${'[x][r] '.repeat(60_000)}\n\n[r]: ${long}` }),
      {}
    );
    expect(source.posts[0]).toMatchObject({ title: 'Big', draft: true, draftReason: 'its text could not be read', body: [] });
    expect(source.posts[0].notes[0]).toMatch(/^Its text could not be read: its text is too long to read\./);
  });

  it('reads hostile Markdown in one pass: unclosed marks, brackets and tags', () => {
    const t0 = performance.now();
    markdownToHtml('**a '.repeat(2500));
    markdownToHtml('['.repeat(200_000));
    markdownToHtml('<a b'.repeat(50_000));
    expect(performance.now() - t0).toBeLessThan(3000);
  });
});

import { htmlToRichText } from '@shared/html-reader';
import { linkFromTarget } from '@shared/richtext';
const htmlToRichTextFromMarkdown = (md: string) =>
  htmlToRichText(markdownToHtml(md), { image: () => null, link: (h, t) => linkFromTarget(h, {}, t) });

describe('reading only inside the chosen folder', () => {
  it('refuses a link to a file inside the folder, and a folder beside it that shares its name’s start', async () => {
    const dir = markdownFolder();
    const sibling = `${dir}-outside`;
    mkdirSync(sibling);
    writeFileSync(join(sibling, 'secret.jpg'), 'secret');
    symlinkSync(join(dir, 'images', 'oven.png'), join(dir, 'images', 'alias.png'));
    symlinkSync(sibling, join(dir, 'beside'));
    writeFileSync(join(dir, 'links.md'), `---\ntitle: Links\ndate: 2019-01-01\n---\n![a](images/alias.png) ![b](beside/secret.jpg)`);
    const source = await readMarkdownFolder(dir, {});
    const keys = source.posts.find((p) => p.title === 'Links')!.body.flatMap((b) => ('assetId' in b ? [b.assetId] : []));
    expect(source.media.filter((m) => keys.includes(m.key)).map((m) => [m.ref, m.path, m.problem])).toEqual([
      ['images/alias.png', undefined, 'it is not in the chosen folder'],
      ['beside/secret.jpg', undefined, 'it is not in the chosen folder']
    ]);
    const real = realpathSync(dir);
    await expect(readContained(real, join(dir, 'images', 'alias.png'), 1000)).rejects.toThrow();
  });

  it('refuses a link where opening a file follows one, as on Windows (no O_NOFOLLOW), and one swapped in after the check', async () => {
    const dir = markdownFolder();
    const real = realpathSync(dir);
    symlinkSync(join(dir, 'images', 'oven.png'), join(dir, 'images', 'alias.png'));
    writeFileSync(join(dir, 'images', 'other.png'), 'other');
    const open = fsp.open;
    let swap: string | null = null;
    const spy = vi.spyOn(fsp, 'open').mockImplementation(async (p, flags, mode) => {
      // The file at `swap` becomes a link to another file of the folder between the check and the open.
      if (swap && p === swap) {
        rmSync(swap);
        symlinkSync(join(dir, 'images', 'other.png'), swap);
      }
      return open(p, typeof flags === 'number' ? flags & ~(fsConstants.O_NOFOLLOW ?? 0) : flags, mode);
    });
    try {
      await expect(readContained(real, join(dir, 'images', 'alias.png'), 1000)).rejects.toThrow('it is a link, not a file.');
      expect((await readContained(real, join(dir, 'images', 'oven.png'), 1000)).toString()).toBe('png');
      swap = join(dir, 'images', 'oven.png');
      await expect(readContained(real, swap, 1000)).rejects.toThrow('it changed while it was being read.');
    } finally {
      spy.mockRestore();
    }
  });

  it('refuses a file that is not the one the folder holds at its path', async () => {
    const dir = markdownFolder();
    const real = realpathSync(dir);
    const stat = fsp.stat;
    const spy = vi.spyOn(fsp, 'stat').mockImplementation(async (p, o) => ({ ...(await stat(p, o as never)), ino: 1, dev: 1 }) as never);
    try {
      await expect(readContained(real, join(dir, 'images', 'oven.png'), 1000)).rejects.toThrow('it changed while it was being read.');
    } finally {
      spy.mockRestore();
    }
  });
});

describe('planning an import: limits, drafts and the review', () => {
  const post = (key: string, over: Partial<SourcePost> = {}): SourcePost => ({
    key,
    from: key,
    title: key,
    slug: '',
    date: '2020-01-01',
    draft: false,
    categories: [],
    tags: [],
    body: [{ type: 'p', spans: [{ text: 'Words' }] }],
    notes: [],
    ...over
  });
  const src = (posts: SourcePost[], media: ParsedSource['media'] = []): ParsedSource => ({
    kind: 'markdown',
    label: 'posts',
    pictures: folderLookup('/x', '/x').origin,
    posts,
    media,
    skipped: []
  });

  it('keeps a draft’s old address too, numbers two posts that want one slug, and reuses a term whatever its case', () => {
    const s = site();
    const first = commit(s, src([post('a', { slug: 'news', categories: [{ label: 'Local News' }] })])).after;
    const { plan, after } = commit(
      first,
      src([
        post('b', { slug: 'same', draft: true, oldPath: '/old-b/' }),
        post('c', { slug: 'same', categories: [{ label: 'local news' }] })
      ])
    );
    expect(plan.posts.map((p) => [p.slug, p.wantedSlug, p.redirectFrom])).toEqual([
      ['same', undefined, '/old-b/'],
      ['same-2', 'same', undefined]
    ]);
    const b = Object.values(after.collections.posts.entries).find((e) => e.slug === 'same')!;
    expect(b.draft).toBe(true);
    expect(after.site.redirects).toEqual([{ from: '/old-b/', entryId: b.id }]);
    const c = Object.values(after.collections.posts.entries).find((e) => e.slug === 'same-2')!;
    expect(c.terms.categories).toEqual(['local-news']);
    // Nothing new to the collection: the review still names the term.
    expect(plan.taxonomies).toBeNull();
    expect(postImportPreview('r', plan).posts[1].categories).toEqual(['Local News']);
  });

  it('brings a 20,000-word long read whole and published, with its pictures', () => {
    // 168 paragraphs of 20,040 words, 113,398 characters: a magazine's long read, as the report measured it.
    const words = Array.from({ length: 20_040 }, (_, i) => ['harbour', 'light', 'over', 'the', 'water', 'and', 'nets'][i % 7]);
    const paragraphs = Array.from({ length: 168 }, (_, i) =>
      words.slice(Math.floor((i * words.length) / 168), Math.floor(((i + 1) * words.length) / 168)).join(' ')
    );
    const pad = 113_398 - paragraphs.join('').length;
    paragraphs[0] = `${'w'.repeat(pad)} ${paragraphs[0]}`.slice(1);
    expect(paragraphs.join('').length).toBe(113_398);
    const media = [{ key: 'm1', ref: 'a.jpg', path: '/x/a.jpg' }];
    const body: RichText = [
      ...paragraphs.map((text) => ({ type: 'p' as const, spans: [{ text }] })),
      { type: 'image', assetId: 'm1', alt: 'The harbour at dusk', caption: 'The last boat in.' }
    ];
    const { plan, after } = commit(site(), src([post('long', { body, oldPath: '/2024/05/twenty-k/' })], media));
    expect(plan.posts[0]).toMatchObject({ draft: false, redirectFrom: '/2024/05/twenty-k/' });
    expect(plan.posts[0].draftReason).toBeUndefined();
    expect(plan.posts[0].notes.join(' ')).not.toMatch(/longer than a post holds/);
    expect(plan.posts[0].body).toHaveLength(169);
    expect(plan.media).toHaveLength(1);
    const entry = Object.values(after.collections.posts.entries).find((e) => e.title === 'long')!;
    expect(entry.draft).toBeFalsy();
    expect(text(entry.body!).slice(0, 168)).toEqual(paragraphs);
    // Published at its old address, as it was on the old site.
    expect(after.site.redirects).toEqual([{ from: '/2024/05/twenty-k/', entryId: entry.id }]);
    expect(entry.body!.at(-1)).toMatchObject({ type: 'image', caption: 'The last boat in.' });
  });

  it('keeps a post whose text had to be cut as a draft, importing only the pictures it still shows', () => {
    const big = 'x'.repeat(MAX_ENTRY_CHARS + 1);
    const media = [{ key: 'm1', ref: 'a.jpg', path: '/x/a.jpg' }];
    const plan = planPostImport(
      site(),
      src(
        [
          post('long', {
            body: [
              { type: 'p', spans: [{ text: big }] },
              { type: 'image', assetId: 'm1', alt: '' }
            ]
          })
        ],
        media
      ),
      '2026-11-24'
    );
    expect(plan.posts[0]).toMatchObject({ draft: true, draftReason: 'its text was longer than a post holds, so it was cut', body: [] });
    expect(plan.media).toEqual([]);
    expect(plan.problems).toEqual([]);
  });

  it('keeps every draft’s old address, which starts working once the post is published (#1501)', () => {
    const big = 'x'.repeat(MAX_ENTRY_CHARS + 1);
    const posts = [
      post('live', { slug: 'live', oldPath: '/2025/11/live/' }),
      post('scheduled', {
        slug: 'scheduled',
        draft: true,
        draftReason: 'it was scheduled',
        oldPath: '/2025/11/why-sorghum-in-a-dry-decade-2/'
      }),
      post('long', { slug: 'long', body: [{ type: 'p', spans: [{ text: big }] }], oldPath: '/2025/10/long-read/' })
    ];
    const { plan, after } = commit(site(), src(posts));
    expect(plan.posts.map((p) => [p.draft, p.redirectFrom, p.lostAddress])).toEqual([
      [false, '/2025/11/live/', undefined],
      [true, '/2025/11/why-sorghum-in-a-dry-decade-2/', undefined],
      [true, '/2025/10/long-read/', undefined]
    ]);
    // The review counts every address kept, and says how many wait for their post to be published.
    expect(postImportPreview('r', plan)).toMatchObject({ redirects: 3, redirectsPending: 2 });
    const id = (slug: string) => Object.values(after.collections.posts.entries).find((e) => e.slug === slug)!.id;
    expect(after.site.redirects).toEqual([
      { from: '/2025/11/live/', entryId: id('live') },
      { from: '/2025/11/why-sorghum-in-a-dry-decade-2/', entryId: id('scheduled') },
      { from: '/2025/10/long-read/', entryId: id('long') }
    ]);
    expect(validateState(after).filter((d) => d.severity === 'error')).toEqual([]);
    // The website sends visitors only to what it has: the drafts' old addresses wait for them.
    expect(publishedState(after).site.redirects).toEqual([{ from: '/2025/11/live/', entryId: id('live') }]);
    const { state: published } = applyOperations(after, [
      { type: 'entry.update', collectionId: 'posts', entryId: id('scheduled'), draft: false }
    ]);
    expect(publishedState(published).site.redirects).toEqual([
      { from: '/2025/11/live/', entryId: id('live') },
      { from: '/2025/11/why-sorghum-in-a-dry-decade-2/', entryId: id('scheduled') }
    ]);
  });

  it('says when a draft’s old address can’t be kept, as for a published post (#1501)', () => {
    const plan = planPostImport(
      site(),
      src([post('a', { slug: 'a', oldPath: '/same/' }), post('b', { slug: 'b', draft: true, oldPath: '/same/' })]),
      '2026-11-24'
    );
    expect(plan.posts.map((p) => [p.redirectFrom, p.lostAddress])).toEqual([
      [undefined, '/same/'],
      [undefined, '/same/']
    ]);
    expect(plan.posts[1].notes.join(' ')).toMatch(
      /Its old address \(\/same\/\) can’t keep working, because another imported post had it too/
    );
    expect(postImportPreview('r', plan)).toMatchObject({ redirects: 0, redirectsPending: 0, redirectsLost: 2 });
  });

  it('says what it shortened', () => {
    const media = [{ key: 'm1', ref: 'a.jpg', path: '/x/a.jpg' }];
    const plan = planPostImport(
      site(),
      src(
        [
          post('p', {
            author: 'A'.repeat(81),
            categories: [{ label: 'C'.repeat(81) }],
            body: [{ type: 'image', assetId: 'm1', alt: 'd'.repeat(301), caption: 'c'.repeat(301) }]
          })
        ],
        media
      ),
      '2026-11-24'
    );
    expect(plan.posts[0].notes).toEqual([
      'Its author’s name was shortened to 80 characters.',
      'A picture’s description or caption was shortened to 300 characters.',
      'A category or tag name was shortened to 80 characters.'
    ]);
    expect(plan.problems).toEqual([]);
  });

  it('stops on too many tags quickly, without adding past the limit', () => {
    const posts = Array.from({ length: 1000 }, (_, i) =>
      post(`p${i}`, { tags: Array.from({ length: 20 }, (_, k) => ({ label: `tag ${i}-${k}` })) })
    );
    const t0 = performance.now();
    const plan = planPostImport(site(), src(posts), '2026-11-24');
    expect(performance.now() - t0).toBeLessThan(5000);
    expect(plan.problems).toEqual(['The posts bring 20000 new tags, which would give the collection 20000: it can have at most 200.']);
  });

  it('says when the collection has no room for the posts’ tags', () => {
    const s = site();
    const taxonomies = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`g${i}`, { label: `Group ${i}` }]));
    const made = applyOperations(s, [{ type: 'collection.create', collectionId: 'posts', taxonomies } as never]).state;
    const plan = planPostImport(made, src([post('p', { tags: [{ label: 'Bread' }] })]), '2026-11-24');
    expect(plan.skipped).toEqual(['The posts’ tags: the Posts collection has as many groupings as it can, so it has no room for Tags.']);
    expect(plan.problems).toEqual([]);
  });

  it('keeps no old address at the new blog’s own address, without stopping the import', () => {
    const plan = planPostImport(site(), src([post('p', { slug: 'news', oldPath: '/blog/' })]), '2026-11-24');
    expect(plan.problems).toEqual([]);
    expect(plan.posts[0].notes).toContain(
      'Its old address (/blog/) can’t keep working, because it is the address of the Posts collection.'
    );
  });

  it('refuses at review what the session would refuse at commit', () => {
    const s = site();
    const made = applyOperations(s, [{ type: 'collection.create', collectionId: 'posts' } as never]).state;
    made.collections.posts.settings.taxonomies.categories.label = 'C'.repeat(61);
    const plan = planPostImport(made, src([post('p', { tags: [{ label: 'Bread' }] })]), '2026-11-24');
    expect(plan.problems[0]).toMatch(/^The posts can’t be imported: taxonomies\.categories\.label/);
    // Planned first and checked after, the same is found, once.
    const later = planPostImport(made, src([post('p', { tags: [{ label: 'Bread' }] })]), '2026-11-24', { check: false });
    expect(later.problems).toEqual([]);
    checkPlan(made, later);
    expect(later.problems).toEqual(plan.problems);
    checkPlan(made, later);
    expect(later.problems).toEqual(plan.problems);
    // Spending the plan's posts on the check finds the same.
    const spent = planPostImport(made, src([post('p', { tags: [{ label: 'Bread' }] })]), '2026-11-24', { check: false });
    checkPlan(made, spent, { spend: true });
    expect(spent.problems).toEqual(plan.problems);
    // And what only the engine refuses (a link to a page the project does not have), the same with or without a copy.
    const linking = () => src([post('p', { body: [{ type: 'p', spans: [{ text: 'see', link: { type: 'page', target: 'pg_gone' } }] }] })]);
    const byEngine = planPostImport(site(), linking(), '2026-11-24');
    expect(byEngine.problems).toEqual([expect.stringMatching(/^The posts can’t be imported: .*pg_gone/)]);
    const byEngineSpent = planPostImport(site(), linking(), '2026-11-24', { check: false });
    checkPlan(site(), byEngineSpent, { spend: true });
    expect(byEngineSpent.problems).toEqual(byEngine.problems);
  });

  it('applies operations it may keep exactly as copies of them, leaving the project it was given as it was', async () => {
    const source = await readWordPress(join(wordpressFolder(), 'export.xml'), {});
    // A project with its blog already made: a new collection's layout takes random IDs in each batch.
    const before = applyOperations(site(), [{ type: 'collection.create', collectionId: 'posts' } as never]).state;
    const frozen = structuredClone(before);
    const plan = planPostImport(before, source, '2026-11-24');
    const ids = new Map(plan.media.map((m) => [m.key, `a_${m.key}`]));
    const assets = plan.media.map((m) => ({
      id: `a_${m.key}`,
      name: m.key,
      file: `static/assets/${m.key}-1a2b3c4d.jpg`,
      mime: 'image/jpeg',
      bytes: 10,
      hash: m.key,
      kind: 'image' as const,
      createdAt: '2026-01-01T00:00:00.000Z'
    }));
    // The operations given are copied first, unless they are the batch's own.
    const clone = vi.spyOn(globalThis, 'structuredClone');
    const given = planOperations(plan, ids, assets);
    const copied = applyOperations(before, given);
    expect(clone.mock.calls.some(([v]) => v === given)).toBe(true);
    clone.mockClear();
    const mine = planOperations(plan, ids, assets);
    const owned = applyOperations(before, mine, { ownOperations: true });
    expect(clone.mock.calls.some(([v]) => v === mine)).toBe(false);
    clone.mockRestore();
    expect(owned.state).toEqual(copied.state);
    expect(owned.results).toEqual(copied.results);
    expect(before).toEqual(frozen);
    // A refused batch is refused the same.
    const bad = planOperations(plan, ids, assets).map((op) => (op.type === 'entry.create' ? { ...op, title: '' } : op));
    expect(() => applyOperations(before, bad, { ownOperations: true })).toThrow(/needs a title/);
    expect(before).toEqual(frozen);
  });

  it('counts one picture for one file, however it is referred to', () => {
    const media = [
      { key: 'm1', ref: 'photo.jpg', path: '/x/photo.jpg' },
      { key: 'm2', ref: './photo.jpg', path: '/x/photo.jpg' }
    ];
    const plan = planPostImport(
      site(),
      src(
        [
          post('p', {
            body: [
              { type: 'image', assetId: 'm1', alt: '' },
              { type: 'image', assetId: 'm2', alt: '' }
            ]
          })
        ],
        media
      ),
      '2026-11-24'
    );
    expect(postImportPreview('r', plan).pictures).toBe(1);
  });
});

describe('the import reader process: what it asks and how it stops', () => {
  it('sends the project’s pages, and stop() ends every read in progress', async () => {
    const sent: ReadRequest[] = [];
    let killed = 0;
    const spawn = (): ReaderHandle =>
      ({
        postMessage: (m: ReadRequest) => void sent.push(m),
        on: () => undefined,
        kill: () => (killed++, true)
      }) as unknown as ReaderHandle;
    const reader = createSourceReader(spawn, { idleMs: 5000 });
    const pagesMap = { pg_1: { id: 'pg_1', route: '/about/' } };
    const backup = { format: 'duplicator' as const, stamp: '1:2:3:4' };
    const zip = { member: 'export.xml', stamp: '5:6:7:8' };
    // A WordPress database dump is asked for as one, for the reader to read with its own reader (#3701).
    const reads = [
      reader.read('wordpress', '/x/a.xml', pagesMap),
      reader.read('markdown', '/x/posts', {}),
      reader.read('wordpress', '/x/site.sql.gz', {}, undefined, false, undefined, { dump: true }),
      reader.read('wordpress', '/x/site_archive.zip', {}, undefined, undefined, undefined, { backup }),
      reader.read('wordpress', '/x/riverside.zip', {}, undefined, undefined, undefined, { zip })
    ];
    expect(sent.map((m) => [m.kind, m.path, m.pages, m.dump])).toEqual([
      ['wordpress', '/x/a.xml', pagesMap, undefined],
      ['markdown', '/x/posts', {}, undefined],
      ['wordpress', '/x/site.sql.gz', {}, true],
      ['wordpress', '/x/site_archive.zip', {}, undefined],
      ['wordpress', '/x/riverside.zip', {}, undefined]
    ]);
    // A backup of the whole site (#3704) or an export packed in a ZIP file (#3702) is said to the reader as it is.
    expect(sent.map((m) => [m.backup, m.zip])).toEqual([
      [undefined, undefined],
      [undefined, undefined],
      [undefined, undefined],
      [backup, undefined],
      [undefined, zip]
    ]);
    reader.stop();
    for (const r of reads) await expect(r).rejects.toThrow('The import was stopped.');
    expect(killed).toBe(5);
  });
});

describe('second review: drafts, sizes and links read as written', () => {
  it('never publishes a post whose settings are indented, quoted or tagged as text', async () => {
    const source = await readMarkdownFolder(
      mdFolder({
        'indented.md': '---\n  title: Indented\n  date: 2020-01-01\n  published: false\n---\nText',
        'quoted.md': "+++\ntitle = 'Quoted'\ndate = 2020-01-01\n'draft' = true\n+++\nText",
        'text.md': '---\ntitle: Text\ndate: 2020-01-01\npublished: !!str true\n---\nText',
        'odd.md': '---\ntitle: Odd\ndate: 2020-01-01\n- draft: false\n---\nText'
      }),
      {}
    );
    expect(source.posts.map((p) => [p.title, p.draft])).toEqual([
      ['Indented', true],
      ['Odd', true],
      ['Quoted', true],
      ['Text', true]
    ]);
  });

  it('keeps the tags and summary written over several lines, and a draft after them a draft (#2181)', async () => {
    const source = await readMarkdownFolder(
      mdFolder({
        'hugo.md':
          '+++\ntitle = "Hugo"\ndate = 2025-04-12\nsummary = """\nA multi-line summary written in standard TOML.\n"""\ntags = [\n  "hugo",\n  "static-sites",\n]\n+++\nText',
        'kept.md': '+++\ntitle = "Kept"\ndate = 2025-04-11\nparams.example = """\n[example]\ndraft = false\n"""\ndraft = true\n+++\nText'
      }),
      {}
    );
    const [hugo, kept] = [...source.posts].sort((a, b) => a.title.localeCompare(b.title));
    expect(hugo).toMatchObject({
      title: 'Hugo',
      draft: false,
      excerpt: 'A multi-line summary written in standard TOML.',
      tags: [{ label: 'hugo' }, { label: 'static-sites' }],
      notes: []
    });
    expect([kept.title, kept.draft]).toEqual(['Kept', true]);
  });

  it('reads many settings it passes over in one pass', () => {
    const t0 = performance.now();
    readFrontmatter(`---\n${Array.from({ length: 30_000 }, (_, i) => `k${i}:\n  a: 1`).join('\n')}\n---\n`);
    expect(performance.now() - t0).toBeLessThan(3000);
  });

  it('keeps what an export names within what a post holds', async () => {
    const source = await readWordPress(
      wxr([
        item(
          1,
          { title: 'T'.repeat(50_000), 'wp:post_name': 's'.repeat(200_000), 'wp:status': 'publish', 'wp:post_date': '2020-01-01 00:00:00' },
          'Text'
        )
      ]),
      {}
    );
    expect([source.posts[0].title.length, source.posts[0].slug.length]).toEqual([1000, 400]);
    const t0 = performance.now();
    const plan = planPostImport(site(), source, '2026-11-24');
    expect(performance.now() - t0).toBeLessThan(2000);
    expect(plan.posts[0].notes).toContain('Its title was shortened to 200 characters.');
  });

  it('never links a ?p= address to the post it is read from', async () => {
    const source = await readWordPress(
      wxr([
        item(
          5,
          { title: 'Here', link: 'https://old.example/post/', 'wp:status': 'publish', 'wp:post_date': '2020-01-01 00:00:00' },
          '<p><a href="?p=88">gone</a></p>'
        )
      ]),
      {}
    );
    expect(source.posts[0].body[0]).toMatchObject({
      spans: [{ text: 'gone', link: { type: 'url', target: 'https://old.example/post/?p=88' } }]
    });
  });

  it('keeps a Markdown comment hidden and an address’s query as written', () => {
    expect(htmlToRichTextFromMarkdown('before <!-- <em>note</em> --> after')).toEqual([{ type: 'p', spans: [{ text: 'before after' }] }]);
    expect(htmlToRichTextFromMarkdown('[go](https://example.org/?a=1&copy=2)')[0]).toMatchObject({
      spans: [{ link: { target: 'https://example.org/?a=1&copy=2' } }]
    });
  });

  it('counts what a table’s references add against the post’s budget', () => {
    const long = `https://example.org/${'a'.repeat(2000)}`;
    expect(() => markdownToHtml(`| A |\n|---|\n${'| [x][r] |\n'.repeat(10_000)}\n[r]: ${long}`)).toThrow('its text is too long to read.');
  });

  it('tells a post that it links to one cut to fit, which arrives as a draft', () => {
    const src2: ParsedSource = {
      kind: 'markdown',
      label: 'posts',
      pictures: folderLookup('/x', '/x').origin,
      media: [],
      skipped: [],
      posts: [
        {
          key: 'a',
          from: 'a',
          title: 'A',
          slug: 'a',
          date: '2020-01-01',
          draft: false,
          categories: [],
          tags: [],
          notes: [],
          body: [{ type: 'p', spans: [{ text: 'See B', link: { type: 'entry', target: 'post:b' } }] }]
        },
        {
          key: 'b',
          from: 'b',
          title: 'B',
          slug: 'b',
          date: '2020-01-01',
          draft: false,
          categories: [],
          tags: [],
          notes: [],
          body: [{ type: 'p', spans: [{ text: 'x'.repeat(MAX_ENTRY_CHARS + 1) }] }]
        }
      ]
    };
    const plan = planPostImport(site(), src2, '2026-11-24');
    expect(plan.posts[0].notes).toContain(
      'It links to “B”, which arrives as a draft: publish that post, or change the link, before the website is exported.'
    );
  });
});

describe('last review: what a draft setting, an address or a name can hide', () => {
  it('keeps a post a draft whose setting is tagged as a number, quoted with escapes, or never closed', async () => {
    const source = await readMarkdownFolder(
      mdFolder({
        '2020-01-01-int.md': '---\ntitle: Int\ndraft: !!int false\n---\nText',
        '2020-01-01-escaped.md': '+++\ntitle = "Escaped"\n"\\u0064raft" = true\n+++\nText',
        '2020-01-01-open.md': '---\ntitle: Open\ndraft: true\nText with no end to its settings'
      }),
      {}
    );
    expect(source.posts.map((p) => [p.slug, p.draft])).toEqual([
      ['escaped', true],
      ['int', true],
      ['open', true]
    ]);
  });

  it('keeps no old address longer than a site’s addresses can be, and plans quickly', async () => {
    const path = `/${'a'.repeat(3_000_000)}/`;
    const source = await readWordPress(
      wxr([
        item(
          1,
          { title: 'Long', link: `https://old.example${path}`, 'wp:status': 'publish', 'wp:post_date': '2020-01-01 00:00:00' },
          'Text'
        )
      ]),
      {}
    );
    expect(source.posts[0].oldPath).toBeUndefined();
    const t0 = performance.now();
    planPostImport(site(), source, '2026-11-24');
    expect(performance.now() - t0).toBeLessThan(2000);
  });

  it('reads a Markdown tag whose quoted attribute holds markup as one tag', () => {
    expect(htmlToRichTextFromMarkdown('<span title="<img src=x.jpg>">words</span>')).toEqual([{ type: 'p', spans: [{ text: 'words' }] }]);
  });

  it('titles a post by its name when its first heading can’t be read, and reads the rest of the folder', async () => {
    const heading = `# ${`<http://x.example/${'&'.repeat(2000)}>`.repeat(900)}`;
    const source = await readMarkdownFolder(
      mdFolder({ 'huge-heading.md': `${heading}\n\nText`, 'fine.md': '---\ntitle: Fine\ndate: 2020-01-01\n---\nText' }),
      {}
    );
    expect(source.posts.map((p) => p.title)).toEqual(['Fine', 'huge heading']);
  });

  it('reads an excerpt whose words come after a lot of markup', async () => {
    const source = await readWordPress(
      wxr([
        item(
          1,
          {
            title: 'E',
            'wp:status': 'publish',
            'wp:post_date': '2020-01-01 00:00:00',
            'excerpt:encoded': `${'<span></span>'.repeat(3000)}The words.`
          },
          'Text'
        )
      ]),
      {}
    );
    expect(source.posts[0].excerpt).toBe('The words.');
  });

  it('takes a post’s excerpt from its teaser before a “more” marker when the export gives none (#2279)', async () => {
    const day = { 'wp:status': 'publish', 'wp:post_date': '2020-01-01 00:00:00' };
    const source = await readWordPress(
      wxr([
        // A classic post: the teaser, the marker (with its own link words), then the rest.
        item(
          1,
          { title: 'Classic', ...day },
          'Our <strong>winter</strong> menu is here.\n\n[caption id="a"]A loaf[/caption]\n<!--more Keep reading-->\nThe full menu.'
        ),
        // A block-editor post: WordPress wraps the classic marker in its More block.
        item(
          2,
          { title: 'Blocks', ...day },
          '<!-- wp:paragraph -->\n<p>Spring opening hours.</p>\n<!-- /wp:paragraph -->\n\n<!-- wp:more {"customText":"Hours"} -->\n<!--more Hours-->\n<!-- /wp:more -->\n\n<!-- wp:paragraph -->\n<p>Every day but Monday.</p>\n<!-- /wp:paragraph -->'
        ),
        // The export’s own excerpt comes first.
        item(3, { title: 'Written', ...day, 'excerpt:encoded': 'The written excerpt.' }, 'Teaser.<!--more-->Rest.'),
        // No marker, or nothing but markup before it: no excerpt.
        item(4, { title: 'Plain', ...day }, '<p>Just text.</p>'),
        item(5, { title: 'Picture', ...day }, '<p><img src="https://old.example/a.jpg"></p><!--more-->Rest.'),
        // A shortcode around the marker leaves no brackets in the teaser.
        item(6, { title: 'Boxed', ...day }, '[box]Lead.<!--more-->Rest.[/box]'),
        // WordPress's own marker only, as WordPress finds it: not a comment that mentions more, a More block's name in an
        // example or a marker never closed.
        item(
          7,
          { title: 'Aside', ...day },
          '<p>Text.</p><!-- more below --><pre><code>Example <!-- wp:more /--> code.</code></pre><!--more'
        ),
        item(
          8,
          { title: 'Example', ...day },
          '<p>Intro.</p><pre><code>Example <!-- wp:more /--> code.</code></pre><p>Still lead.</p><!--more-->Rest.'
        )
      ]),
      {}
    );
    expect(source.posts.map((p) => [p.title, p.excerpt])).toEqual([
      ['Classic', 'Our winter menu is here. A loaf'],
      ['Blocks', 'Spring opening hours.'],
      ['Written', 'The written excerpt.'],
      ['Plain', undefined],
      ['Picture', undefined],
      ['Boxed', 'Lead.'],
      ['Aside', undefined],
      ['Example', 'Intro. Example code. Still lead.']
    ]);
    // The marker takes nothing out of the post’s own text.
    expect(text(source.posts[0].body).join(' ')).toContain('The full menu.');
  });

  it('maps a link with a tracking query by its path, and reads no RSS date whose time is not one', async () => {
    const source = await readWordPress(
      wxr([
        item(
          10,
          { title: 'First', link: 'https://old.example/blog/first/', 'wp:status': 'publish', 'wp:post_date': '2020-01-01 00:00:00' },
          '<p><a href="https://old.example/blog/second/?utm_source=mail">next</a></p>'
        ),
        item(11, {
          title: 'Second',
          link: 'https://old.example/blog/second/',
          'wp:status': 'publish',
          pubDate: 'Thu, 02 Jan 2020 99:99:99 +0000'
        })
      ]),
      {}
    );
    expect(source.posts[0].body[0]).toMatchObject({ spans: [{ text: 'next', link: { type: 'entry', target: 'post:wp:11' } }] });
    expect(source.posts[1]).toMatchObject({ date: null, draft: true });
  });

  it('keeps two names that differ before 80 characters as two terms', () => {
    const base = 'word '.repeat(14);
    const plan = planPostImport(
      site(),
      {
        kind: 'markdown',
        label: 'p',
        pictures: folderLookup('/x', '/x').origin,
        media: [],
        skipped: [],
        posts: [
          {
            key: 'a',
            from: 'a',
            title: 'A',
            slug: 'a',
            date: '2020-01-01',
            draft: false,
            notes: [],
            tags: [],
            body: [],
            categories: [{ label: `${base}alphabetical` }, { label: `${base}alphanumeric` }]
          }
        ]
      },
      '2026-11-24'
    );
    expect(Object.keys(plan.termLabels.categories)).toHaveLength(2);
  });

  it('keeps a numeric reference without its semicolon as written in an address', () => {
    expect(htmlToRichTextFromMarkdown('[go](https://example.org/?q=&#65)')[0]).toMatchObject({
      spans: [{ link: { target: 'https://example.org/?q=&#65' } }]
    });
  });
});

describe('reading a static site folder (#1517)', () => {
  const pictures = (source: ParsedSource) =>
    source.media.map((m) => [
      m.ref,
      m.path && source.pictures.kind === 'folder' ? m.path.slice(source.pictures.root.length + 1) : undefined,
      m.problem
    ]);

  it('reads a Jekyll site’s _posts and finds its pictures at the site’s root', async () => {
    const dir = mdFolder({
      '_posts/2020-01-01-jekyll-post.md':
        '---\ntitle: Jekyll post\nimage: /assets/img/cover.jpg\n---\n![A cover](/assets/img/cover.jpg) ![Beside](beside.jpg) [Next](2020-02-01-later.md)',
      '_posts/2020-02-01-later.md': '---\ntitle: Later\n---\nText',
      '_posts/beside.jpg': 'jpg',
      'assets/img/cover.jpg': 'jpg',
      '_config.yml': 'title: A blog',
      'index.md': '---\nlayout: home\n---\nHome page',
      'about.md': '---\ntitle: About\n---\nAbout page'
    });
    const source = await readMarkdownFolder(dir, {});
    expect(source.posts.map((p) => [p.from, p.title, p.date])).toEqual([
      ['_posts/2020-01-01-jekyll-post.md', 'Jekyll post', '2020-01-01'],
      ['_posts/2020-02-01-later.md', 'Later', '2020-02-01']
    ]);
    const [post] = source.posts;
    expect(post.featured).toBe('m1');
    expect(pictures(source)).toEqual([
      ['/assets/img/cover.jpg', join('assets', 'img', 'cover.jpg'), undefined],
      ['beside.jpg', join('_posts', 'beside.jpg'), undefined]
    ]);
    expect(JSON.stringify(post.body)).toContain('"target":"post:md:_posts/2020-02-01-later.md"');
  });

  it('reads a Hugo site’s content/posts, page bundles included, and finds root pictures in static/', async () => {
    const dir = mdFolder({
      'content/posts/hugo-post.md': '---\ntitle: Hugo post\ndate: 2021-03-01\nimage: /images/cover.jpg\n---\nText',
      'content/posts/bundle/index.md': '---\ntitle: Bundle\ndate: 2021-04-01\n---\n![Here](here.jpg)',
      'content/posts/bundle/here.jpg': 'jpg',
      'hugo.toml': 'title = "A blog"',
      'index.md': 'Home page',
      'about.md': 'About page',
      'static/images/cover.jpg': 'jpg'
    });
    const source = await readMarkdownFolder(dir, {});
    expect(source.posts.map((p) => [p.from, p.slug])).toEqual([
      ['content/posts/bundle/index.md', 'bundle'],
      ['content/posts/hugo-post.md', 'hugo-post']
    ]);
    expect(pictures(source).sort()).toEqual([
      ['/images/cover.jpg', join('static', 'images', 'cover.jpg'), undefined],
      ['here.jpg', join('content', 'posts', 'bundle', 'here.jpg'), undefined]
    ]);
  });

  it('reads a site folder without settings from its posts folder when it has no posts of its own', async () => {
    const dir = mdFolder({
      '_posts/2020-01-01-jekyll-post.md': '---\nimage: /assets/img/cover.jpg\n---\n![A cover](/assets/img/inline.jpg)',
      'assets/img/cover.jpg': 'jpg',
      'assets/img/inline.jpg': 'jpg',
      'index.md': 'Home page'
    });
    const source = await readMarkdownFolder(dir, {});
    expect(source.posts.map((p) => p.from)).toEqual(['_posts/2020-01-01-jekyll-post.md']);
    expect(pictures(source)).toEqual([
      ['/assets/img/inline.jpg', join('assets', 'img', 'inline.jpg'), undefined],
      ['/assets/img/cover.jpg', join('assets', 'img', 'cover.jpg'), undefined]
    ]);
  });

  it('reads a folder of posts as its posts even when it also holds a posts folder', async () => {
    const dir = mdFolder({
      'spring.md': '---\ntitle: Spring\ndate: 2020-01-01\n---\nText',
      'summer/index.md': '---\ntitle: Summer\ndate: 2020-06-01\n---\nText',
      '_posts/2010-01-01-old.md': 'Old',
      'src/content/blog/example.md': 'Example',
      'config.toml/readme.txt': 'A folder, not a settings file'
    });
    const source = await readMarkdownFolder(dir, {});
    expect(source.posts.map((p) => p.from)).toEqual(['spring.md', 'summer/index.md']);
    // A bundle alone is posts of the folder's own too.
    rmSync(join(dir, 'spring.md'));
    expect((await readMarkdownFolder(dir, {})).posts.map((p) => p.from)).toEqual(['summer/index.md']);
  });

  it('never reads a posts folder a link leads to outside the chosen folder', async () => {
    const outside = mdFolder({ 'posts/secret.md': '---\ntitle: Secret\ndate: 2020-01-01\n---\nText' });
    const dir = mdFolder({ '_config.yml': 'title: A blog', 'mine.md': '---\ntitle: Mine\ndate: 2020-01-01\n---\nText' });
    symlinkSync(outside, join(dir, 'content'));
    const source = await readMarkdownFolder(dir, {});
    expect(source.posts.map((p) => p.from)).toEqual(['mine.md']);
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('says so when a site’s posts folder cannot be listed', async () => {
    const dir = mdFolder({ '_config.yml': 'title: A blog', 'index.md': 'Home page', '_posts/2020-01-01-a.md': 'A' });
    const { chmodSync } = await import('node:fs');
    chmodSync(join(dir, '_posts'), 0o000);
    try {
      const source = await readMarkdownFolder(dir, {});
      expect(source.posts.map((p) => p.from)).toEqual(['index.md']);
      expect(source.skipped).toEqual([expect.stringMatching(/^_posts: it could not be read/)]);
    } finally {
      chmodSync(join(dir, '_posts'), 0o755);
    }
  });

  it('still reads a folder of posts chosen on its own', async () => {
    const dir = mdFolder({ 'one.md': '---\ntitle: One\ndate: 2020-01-01\n---\nText', '_draft.md': 'Not a post' });
    const source = await readMarkdownFolder(dir, {});
    expect(source.posts.map((p) => p.from)).toEqual(['one.md']);
  });

  it('keeps every post of a Jekyll _drafts folder chosen on its own a draft (#5707)', async () => {
    const dir = mdFolder({
      '_config.yml': 'title: A blog',
      '_posts/2023-07-01-launch.md': '---\ntitle: Launch\n---\nText',
      '_drafts/opening.md': '---\ntitle: Draft dispatch\ndate: 2023-07-08\n---\nMARKER-JEKYLL-DRAFT',
      '_drafts/2023-07-09-dated-name.md': '---\ntitle: Named draft\n---\nText',
      '_drafts/undated.md': '---\ntitle: Undated draft\n---\nText',
      '_drafts/scheduled.md': '---\ntitle: Later draft\ndate: 2999-01-01\n---\nText',
      '_drafts/topic/inner.md': '---\ntitle: Inner draft\ndate: 2023-07-10\n---\nText'
    });
    const reason = 'it is in Jekyll’s _drafts folder';
    const drafts = await readMarkdownFolder(join(dir, '_drafts'), {});
    expect(drafts.posts.map((p) => [p.title, p.date, p.draft, p.draftReason])).toEqual([
      ['Named draft', '2023-07-09', true, reason],
      ['Draft dispatch', '2023-07-08', true, reason],
      ['Later draft', '2999-01-01', true, reason],
      ['Inner draft', '2023-07-10', true, reason],
      ['Undated draft', null, true, reason]
    ]);
    // A folder chosen inside it, and the folder reached through a link of another name.
    const inner = await readMarkdownFolder(join(dir, '_drafts', 'topic'), {});
    expect(inner.posts.map((p) => [p.title, p.draft, p.draftReason])).toEqual([['Inner draft', true, reason]]);
    symlinkSync(join(dir, '_drafts'), join(dir, 'unfinished'));
    const linked = await readMarkdownFolder(join(dir, 'unfinished'), {});
    expect(linked.posts.map((p) => [p.title, p.draft, p.draftReason])).toEqual(drafts.posts.map((p) => [p.title, true, reason]));
    // Spelled in another case, as a case-insensitive disk serves it to Jekyll.
    const upper = mdFolder({ '_Drafts/opening.md': '---\ntitle: Upper\ndate: 2023-07-08\n---\nText' });
    expect((await readMarkdownFolder(join(upper, '_Drafts'), {})).posts.map((p) => [p.draft, p.draftReason])).toEqual([[true, reason]]);
    // The site's own folder still reads its _posts as published, and leaves its drafts out.
    const site = await readMarkdownFolder(dir, {});
    expect(site.posts.map((p) => [p.from, p.date, p.draft, p.draftReason])).toEqual([
      ['_posts/2023-07-01-launch.md', '2023-07-01', false, undefined]
    ]);
  });

  it('keeps a site’s posts published when the site is kept in a folder named _drafts (#5707)', async () => {
    const dir = mdFolder({
      '_drafts/client/_config.yml': 'title: A blog',
      '_drafts/client/_posts/2023-07-01-launch.md': '---\ntitle: Launch\n---\nText'
    });
    const source = await readMarkdownFolder(join(dir, '_drafts', 'client'), {});
    expect(source.posts.map((p) => [p.title, p.draft])).toEqual([['Launch', false]]);
  });

  it('never reads a site’s _drafts as its posts through a posts folder linked to it (#5707)', async () => {
    const dir = mdFolder({
      '_config.yml': 'title: A blog',
      'about.md': '---\ntitle: About\n---\nAbout page',
      '_drafts/opening.md': '---\ntitle: Draft dispatch\ndate: 2023-07-08\n---\nText'
    });
    mkdirSync(join(dir, 'content'));
    symlinkSync(join(dir, '_drafts'), join(dir, 'content', 'posts'));
    const source = await readMarkdownFolder(dir, {});
    expect(source.posts.map((p) => p.title)).not.toContain('Draft dispatch');
  });
});

describe('what a link between imported posts says after its file (#1545)', () => {
  const dated = (title: string, body: string) => `---\ntitle: ${title}\ndate: 2024-01-01\n---\n${body}`;
  const spans = (body: RichText) => body.flatMap((b) => ('spans' in b ? b.spans : [])).filter((s) => s.link);

  it('keeps a query on the entry’s new address, and names a section it cannot carry', async () => {
    const source = await readMarkdownFolder(
      mdFolder({
        'first.md': dated('First', '[plain](./intake.md) [briefing](./intake.md?mode=briefing) [steps](./intake.md?step=1#next-steps)'),
        'intake.md': dated('Intake', '## Next steps\n\nText.')
      }),
      {}
    );
    const { plan, after } = commit(site(), source);
    const entries = Object.values(after.collections.posts.entries);
    const first = entries.find((e) => e.title === 'First')!;
    const hrefs = spans(first.body).map((s) => resolveLink(s.link, { state: after } as Parameters<typeof resolveLink>[1])?.href);
    expect(hrefs).toEqual(['/blog/intake/', '/blog/intake/?mode=briefing', '/blog/intake/?step=1']);
    const notes = plan.posts.find((p) => p.title === 'First')!.notes;
    expect(notes.filter((n) => n.includes('./intake.md?step=1#next-steps'))).toHaveLength(1);
    expect(notes.some((n) => n.includes('mode=briefing'))).toBe(false);
  });

  it('names each link that loses part of its address, as the post wrote it', async () => {
    const s = site();
    const about = Object.values(s.pages).find((p) => p.route === '/about/')!;
    const source = await readMarkdownFolder(
      mdFolder({
        'first.md': dated(
          'First',
          '[spaced](<./intake.md?file=a%2Fb&tag=(one)&tag=two words>) [by slug](/blog/intake/?x=1) [page](/about/?x=1#nowhere) [odd](/about/#1st) [here](#intro) [bad](#1st) [gone](./missing.md?x=1) [plain gone](./missing.md)'
        ),
        'intake.md': dated('Intake', 'Text.')
      }),
      pages(s)
    );
    expect(spans(source.posts[0].body).map((x) => x.link)).toEqual([
      { type: 'entry', target: 'post:md:intake.md', query: '?file=a%2Fb&tag=(one)&tag=two%20words' },
      { type: 'entry', target: 'post:md:intake.md', query: '?x=1' },
      { type: 'page', target: about.id, query: '?x=1', anchor: 'nowhere' },
      { type: 'page', target: about.id },
      { type: 'anchor', target: 'intro' }
    ]);
    const notes = commit(s, source).plan.posts[0].notes;
    for (const [href, count] of [
      // Its query goes with it (#6257): only the section it names is said, below.
      ['/about/?x=1#nowhere', 0],
      ['/about/#nowhere', 1],
      ['/about/#1st', 1],
      ['#intro', 1],
      ['#1st', 1],
      ['./missing.md?x=1', 1],
      ['intake.md', 0],
      ['/blog/intake/', 0]
    ] as const)
      expect(
        notes.filter((n) => n.startsWith(`The link “${href}”`)),
        href
      ).toHaveLength(count);
    // The link without a query or section is counted with the others whose address could not be kept, once.
    expect(notes).toContain('Kept the words of a link whose address could not be kept.');
  });

  it('says nothing of a section the page has, or of a mark the Markdown escapes', async () => {
    const s = site();
    const about = Object.values(s.pages).find((p) => p.route === '/about/')!;
    const section = [...pageIds(s, about.id)].at(-1)!;
    const source = await readMarkdownFolder(
      mdFolder({
        'first.md': dated('First', `[there](/about/#${section}) [both](./intake.md?a=1\\&b=2) [literal](./intake.md?c=&amp\\;d=3)`),
        'intake.md': dated('Intake', 'Text.')
      }),
      pages(s)
    );
    expect(spans(source.posts[0].body).map((x) => x.link)).toEqual([
      { type: 'page', target: about.id, anchor: section },
      { type: 'entry', target: 'post:md:intake.md', query: '?a=1&b=2' },
      { type: 'entry', target: 'post:md:intake.md', query: '?c=&amp;d=3' }
    ]);
    expect(commit(s, source).plan.posts[0].notes).toEqual([]);
  });

  it('links a Markdown file written from a folder above the post, the nearest one first (Eleventy input folder)', async () => {
    const source = await readMarkdownFolder(
      mdFolder({
        'content/blog/secondpost.md': dated(
          'Second',
          '[a](/blog/firstpost.md) [b](blog/thirdpost.md) [c](/content/blog/firstpost.md) [d](/nowhere.md)'
        ),
        'content/blog/firstpost.md': dated('First', 'Text.'),
        'content/blog/thirdpost.md': dated('Third', 'Text.')
      }),
      {}
    );
    const second = source.posts.find((p) => p.title === 'Second')!;
    expect(spans(second.body).map((x) => x.link)).toEqual([
      { type: 'entry', target: 'post:md:content/blog/firstpost.md' },
      { type: 'entry', target: 'post:md:content/blog/thirdpost.md' },
      { type: 'entry', target: 'post:md:content/blog/firstpost.md' }
    ]);
  });

  it("reads a link from the chosen folder first and a post's permalink before any folder above it", async () => {
    const source = await readMarkdownFolder(
      mdFolder({
        'target.md': dated('Root target', 'Text.'),
        'guides/target.md': dated('Guide target', 'Text.'),
        'guides/source.md': dated('Source', '[a](/target.md)'),
        'archive.md': dated('Archive', 'Text.').replace('---\n', '---\npermalink: /release.md\n'),
        'blog/release.md': dated('Blog release', 'Text.'),
        'blog/other.md': dated('Other', '[b](/release.md)')
      }),
      {}
    );
    const link = (title: string) => spans(source.posts.find((p) => p.title === title)!.body).map((x) => x.link);
    expect(link('Source')).toEqual([{ type: 'entry', target: 'post:md:target.md' }]);
    expect(link('Other')).toEqual([{ type: 'entry', target: 'post:md:archive.md' }]);
  });

  it('names no more than twenty links of one post, shortened, and counts the rest', async () => {
    const long = 'x'.repeat(300);
    const body = Array.from({ length: 23 }, (_, i) => `[l](./intake.md?${long}#s${i})`).join(' ');
    const source = await readMarkdownFolder(mdFolder({ 'first.md': dated('First', body), 'intake.md': dated('Intake', 'Text.') }), {});
    expect(source.posts[0].notes).toHaveLength(21);
    expect(source.posts[0].notes[0]).toContain(`“${`./intake.md?${long}`.slice(0, 200)}…”`);
    expect(source.posts[0].notes[20]).toBe('3 more links also need checking.');
  });

  it('keeps a WordPress link’s query, less the ID that found the post', async () => {
    const source = await readWordPress(
      wxr([
        item(
          10,
          { title: 'First', link: 'https://old.example/first/', 'wp:status': 'publish', 'wp:post_date': '2020-01-01 00:00:00' },
          '<a href="/second/?a=1&amp;a=%23&amp;b=">pretty</a> <a href="/?p=11&amp;utm_source=mail">by id</a> <a href="/?page_id=11">selector only</a> <a href="/?page_id=11&amp;view=compact&amp;?page_id=keep">page selector</a> <a href="/second/#more">section</a> <a href="https://elsewhere.example/?p=11#x">out</a>'
        ),
        item(11, { title: 'Second', link: 'https://old.example/second/', 'wp:status': 'publish', 'wp:post_date': '2020-01-02 00:00:00' })
      ]),
      {}
    );
    expect(spans(source.posts[0].body).map((x) => x.link)).toEqual([
      { type: 'entry', target: 'post:wp:11', query: '?a=1&a=%23&b=' },
      { type: 'entry', target: 'post:wp:11', query: '?utm_source=mail' },
      { type: 'entry', target: 'post:wp:11' },
      { type: 'entry', target: 'post:wp:11', query: '?view=compact&?page_id=keep' },
      { type: 'entry', target: 'post:wp:11' },
      { type: 'url', target: 'https://elsewhere.example/?p=11#x' }
    ]);
    expect(source.posts[0].notes.filter((n) => n.includes('“/second/#more”'))).toHaveLength(1);
    expect(source.posts[0].notes.filter((n) => n.startsWith('The link '))).toHaveLength(1);
  });

  it('keeps the query through the text form, the writer, a replaced post and the Markdown mirror', async () => {
    const source = await readMarkdownFolder(
      mdFolder({
        'first.md': dated('First', '[b](<./intake.md?file=a%2Fb&t=(1)>)'),
        'intake.md': dated('Intake', 'Text.'),
        'other.md': dated('Other', 'Text.')
      }),
      {}
    );
    const { after } = commit(site(), source);
    const [first, intake, other] = ['First', 'Intake', 'Other'].map((t) =>
      Object.values(after.collections.posts.entries).find((e) => e.title === t)!
    );
    const link = { type: 'entry', target: intake.id, query: '?file=a%2Fb&t=(1)' };
    expect(spans(first.body)[0].link).toEqual(link);

    const written = richTextToMarkdown(first.body, after.pages);
    expect(written).toContain(`(<entry:${intake.id}?file=a%2Fb&t=(1)>)`);
    expect(normalizeRichText(written, after, 'Body', undefined, { article: true })).toEqual(first.body);
    expect(articleLinks(after).link(linkToTarget(spans(first.body)[0].link!, after.pages), false, [])).toEqual(link);
    for (const query of ['x=1', '?x#y', 5]) expect(() => normalizeLink({ ...link, query }, after, 'Link')).toThrow(/query/);
    // A section after the query is the entry's (#6187); what could name no section leaves no entry named.
    expect(normalizeRichText(`[b](entry:${intake.id}?x#y)`, after, 'Body', undefined, { article: true })).toEqual([
      { type: 'p', spans: [{ text: 'b', link: { type: 'entry', target: intake.id, query: '?x', anchor: 'y' } }] }
    ]);
    expect(() => normalizeRichText(`[b](entry:${intake.id}?x#2y)`, after, 'Body', undefined, { article: true })).toThrow(/does not exist/);

    expect(siteHref(after, '/', `/blog/café/${link.query}`)).toBe(`./blog/caf%C3%A9/${link.query}`);
    expect(siteHref({ ...after, site: { ...after.site, baseUrl: 'https://example.com' } }, '/', `/blog/café/${link.query}`)).toBe(
      `https://example.com/blog/caf%C3%A9/${link.query}`
    );

    const replaced = (replacement: object) =>
      spans(
        applyOperations(after, [{ type: 'entry.remove', collectionId: 'posts', entryId: intake.id, ...replacement } as EditOperation]).state
          .collections.posts.entries[first.id].body
      )[0].link;
    expect(replaced({ replacementEntryId: other.id })).toEqual({ ...link, target: other.id });
    expect(replaced({ replacementPageId: after.site.homePageId })).toEqual({ type: 'page', target: after.site.homePageId });
  });
});

describe('importing posts into a collection other than Posts (#1917)', () => {
  /** The Business starter with Posts, then Notices: a second collection of articles at /notices/, and Courses, of records. */
  const twoCollections = () => {
    let s = site();
    s = applyOperations(s, [
      { type: 'collection.create', collectionId: 'posts' },
      {
        type: 'collection.create',
        collectionId: 'notices',
        name: 'Notices',
        kind: 'editorial',
        hasBody: true,
        pages: { detail: true, archive: true },
        route: '/notices/'
      },
      {
        type: 'collection.create',
        collectionId: 'courses',
        name: 'Courses',
        kind: 'structured',
        hasBody: false,
        pages: { detail: true, archive: true },
        route: '/courses/'
      }
    ] as EditOperation[]).state;
    return s;
  };

  it('plans a Markdown folder into the collection chosen, at its own address, leaving Posts as it is', async () => {
    const s = twoCollections();
    const source = await readMarkdownFolder(markdownFolder(), pages(s));
    const plan = planPostImport(s, source, '2026-11-24', { collectionId: 'notices' });
    expect(plan.problems).toEqual([]);
    expect(plan.collection).toEqual({ id: 'notices', name: 'Notices', route: '/notices/', create: false });
    expect(plan.posts.map((p) => p.route)).toEqual([
      '/notices/open-day/',
      '/notices/bad-draft/',
      '/notices/no-settings/',
      '/notices/winter-hours/'
    ]);
    expect(postImportPreview('r', plan).collection).toEqual({ id: 'notices', name: 'Notices', route: '/notices/', create: false });
    const ops = planOperations(plan, new Map(plan.media.map((m) => [m.key, 'a_x'])), []);
    expect(ops.some((o) => o.type === 'collection.create')).toBe(false);
    expect(ops.filter((o) => o.type === 'entry.create').every((o) => (o as { collectionId: string }).collectionId === 'notices')).toBe(
      true
    );
    const { state: after } = applyOperations(s, planOperations(plan, new Map(), []));
    expect(Object.values(after.collections.notices.entries).map((e) => e.title)).toEqual([
      'Open day: meet the bakers',
      'Broken setting',
      'A note without settings',
      'Winter hours'
    ]);
    expect(after.collections.notices.settings.taxonomies.categories.terms).toEqual({
      events: { label: 'Events' },
      news: { label: 'News' }
    });
    expect(Object.keys(after.collections.posts.entries)).toEqual([]);
  });

  it('knows a WordPress export imported into that collection again, and links to its posts there first', async () => {
    const s = twoCollections();
    const dir = wordpressFolder();
    const first = planPostImport(s, await readWordPress(join(dir, 'export.xml'), pages(s)), '2026-11-24', { collectionId: 'notices' });
    expect(first.problems).toEqual([]);
    const { state: after } = applyOperations(
      s,
      planOperations(
        first,
        new Map(first.media.map((m, i) => [m.key, `a_${i}`])),
        first.media.map((m, i) => ({
          id: `a_${i}`,
          name: m.key,
          file: `static/assets/n${i}-1a2b3c4d.jpg`,
          mime: 'image/jpeg',
          bytes: 1,
          hash: `n${i}`,
          kind: 'image' as const,
          createdAt: ''
        }))
      )
    );
    // Imported again into the same collection: every post is known; into Posts, every one is new there.
    const again = planPostImport(
      after,
      await readWordPress(join(dir, 'export.xml'), pages(after), undefined, knownPosts(after, 'notices')),
      '2026-11-24',
      { collectionId: 'notices' }
    );
    expect(again.posts.length).toBeGreaterThan(0);
    expect(again.posts.every((p) => p.existing)).toBe(true);
    expect(
      planPostImport(after, await readWordPress(join(dir, 'export.xml'), pages(after)), '2026-11-24').posts.some((p) => p.existing)
    ).toBe(false);
    // The posts imported before are linked to in whichever collection holds them.
    const ids = Object.values(knownPosts(after, 'posts').ids)[0];
    expect(Object.values(ids).every((id) => Object.hasOwn(after.collections.notices.entries, id))).toBe(true);
    // Imported into both, a post is linked to in the collection imported into, by its ID and by an old address alike,
    // whichever copy the address was kept for.
    const intoPosts = planPostImport(after, await readWordPress(join(dir, 'export.xml'), pages(after)), '2026-11-24', {
      collectionId: 'posts'
    });
    expect(intoPosts.problems).toEqual([]);
    const { state: both } = applyOperations(
      after,
      planOperations(intoPosts, new Map(intoPosts.media.map((m, i) => [m.key, `a_${i}`])), [])
    );
    for (const [into, other] of [
      ['posts', 'notices'],
      ['notices', 'posts']
    ] as const) {
      const known = knownPosts(both, into);
      const linked = [...Object.values(Object.values(known.ids)[0]), ...Object.values(known.paths).map((p) => p.entryId)];
      expect(Object.keys(known.paths).length).toBeGreaterThan(0);
      expect(
        linked.every((id) => Object.hasOwn(both.collections[into].entries, id) && !Object.hasOwn(both.collections[other].entries, id))
      ).toBe(true);
      // Each old address goes to the copy of the very post it was kept for.
      for (const [from, to] of Object.entries(known.paths)) {
        const kept = both.site.redirects!.find((r) => r.from.toLowerCase() === from)!;
        const owner = Object.values(both.collections)
          .flatMap((c) => Object.values(c.entries))
          .find((e) => e.id === kept.entryId)!;
        // The same post: its address on the old site is kept by the copy that has it working.
        const { address: _address, ...post } = owner.imported!;
        expect(both.collections[into].entries[to.entryId].imported).toMatchObject(post);
      }
    }
  });

  it('refuses a collection of articles without pages of its own, which would leave the posts no addresses', async () => {
    const s = twoCollections();
    s.collections.notices.settings.pages = { detail: false, archive: false };
    const source = await readMarkdownFolder(markdownFolder(), pages(s));
    expect(planPostImport(s, source, '2026-11-24', { collectionId: 'notices' }).problems).toEqual([
      'The Notices collection has no entry pages, so the posts would have no addresses. Turn its entry pages on, then import again.'
    ]);
  });

  it('refuses a collection of records, a synced one, and one no longer in the project, naming why', async () => {
    const s = twoCollections();
    const source = await readMarkdownFolder(markdownFolder(), pages(s));
    expect(planPostImport(s, structuredClone(source), '2026-11-24', { collectionId: 'courses' }).problems).toEqual([
      'The Courses collection holds records rather than articles, so posts can’t be imported into it. Import them into a collection of articles.'
    ]);
    const synced = structuredClone(s);
    synced.collections.notices.settings.sourceId = 'feed';
    expect(planPostImport(synced, structuredClone(source), '2026-11-24', { collectionId: 'notices' }).problems).toEqual([
      'The Notices collection is synced from an external source, which writes its entries. Detach it to a local collection, then import again.'
    ]);
    expect(planPostImport(s, structuredClone(source), '2026-11-24', { collectionId: 'gone' }).problems).toEqual([
      'That collection is no longer in the project. Choose Import… in the collection to import into.'
    ]);
    // Named, even Posts must be there; only the import asked for with no collection makes it.
    const none = site();
    expect(planPostImport(none, structuredClone(source), '2026-11-24', { collectionId: 'posts' }).problems).toEqual([
      'That collection is no longer in the project. Choose Import… in the collection to import into.'
    ]);
    expect(planPostImport(none, structuredClone(source), '2026-11-24', { collectionId: null }).collection).toEqual({
      id: 'posts',
      name: 'Posts',
      route: '/blog/',
      create: true
    });
    // Articles with no text of their own have nowhere to put the posts' text.
    const bodiless = structuredClone(s);
    bodiless.collections.notices.settings.hasBody = false;
    expect(planPostImport(bodiless, structuredClone(source), '2026-11-24', { collectionId: 'notices' }).problems).toEqual([
      'Entries of the Notices collection have no text of their own, so the posts’ text would have nowhere to go. Turn on entry text in its settings, then import again.'
    ]);
  });
});

describe('importing a WordPress export’s pages (#1847)', () => {
  const page = (id: number, fields: Record<string, string>, body = '') =>
    `<wp:post_id>${id}</wp:post_id><wp:post_type>page</wp:post_type>${Object.entries(fields)
      .map(([k, v]) => `<${k}><![CDATA[${v}]]></${k}>`)
      .join('')}<content:encoded><![CDATA[${body}]]></content:encoded>`;
  const live = (title: string, slug: string, link: string) => ({ title, 'wp:post_name': slug, link, 'wp:status': 'publish' });
  const at = (state: ProjectState, route: string) => Object.values(state.pages).find((p) => p.route === route);
  /** A page's sections, top to bottom, as their component and texts. */
  const sectionsOf = (state: ProjectState, route: string) => {
    const p = at(state, route)!;
    return p.rootIds
      .map((id) => p.nodes[id])
      .map((n) =>
        n.kind === 'instance'
          ? [
              state.components[n.definitionId].componentId,
              n.props.heading ?? null,
              Array.isArray(n.props.body) ? text(n.props.body as RichText) : null
            ]
          : [n.kind]
      );
  };
  const read = (file: string, s: ProjectState) => readWordPress(file, readerPages(s), undefined, knownPosts(s), true);
  const isListBlockLike = (b: RichText[number]): b is Extract<RichText[number], { items: unknown }> => 'items' in b;

  it('brings the issue’s pages in at their old addresses, and a post’s link to one goes to it', async () => {
    const s = site();
    const source = await read(
      wxr([
        item(
          1,
          {
            title: 'Spring open day',
            link: 'https://old.example/2020/spring/',
            'wp:status': 'publish',
            'wp:post_date': '2020-03-01 00:00:00'
          },
          '<p>Join us. <a href="https://old.example/membership/">Become a member</a>.</p>'
        ),
        item(
          2,
          { title: 'Summer fair', link: 'https://old.example/2020/summer/', 'wp:status': 'publish', 'wp:post_date': '2020-06-01 00:00:00' },
          '<p>Stalls and music.</p>'
        ),
        item(3, { title: 'Autumn plans', link: 'https://old.example/?p=3', 'wp:status': 'draft' }, '<p>Coming soon.</p>'),
        page(
          20,
          live('Membership', 'membership', 'https://old.example/membership/'),
          '<h2>Join</h2><p>Members get <strong>early</strong> tickets. See the <a href="/accessibility/">access guide</a>.</p>'
        ),
        page(
          21,
          live('Accessibility', 'accessibility', 'https://old.example/accessibility/'),
          '<p>Step-free entrance.</p><ul><li>Ramps</li><li>Lifts</li></ul>'
        ),
        page(22, live('Programme archive', 'programme-archive', 'https://old.example/programme-archive/'), '<p>Past programmes.</p>')
      ]),
      s
    );
    expect(source.skipped).toEqual([]);
    expect(source.pages!.map((p) => [p.key, p.title, p.oldPath, p.draft])).toEqual([
      ['wp:20', 'Membership', '/membership/', false],
      ['wp:21', 'Accessibility', '/accessibility/', false],
      ['wp:22', 'Programme archive', '/programme-archive/', false]
    ]);
    const { plan, after } = commit(s, source);
    const membership = at(after, '/membership/')!;
    const access = at(after, '/accessibility/')!;
    expect(membership.id).toBe(importedPageId('https://old.example', '20'));
    // The same WordPress ID on another site, or another installation on the same host, is another page.
    expect(
      new Set([
        membership.id,
        importedPageId('https://other.example', '20'),
        importedPageId('https://old.example/news', '20'),
        importedPageId('https://old.example', '21')
      ]).size
    ).toBe(4);
    expect([membership.title, membership.draft, access.title, at(after, '/programme-archive/')?.title]).toEqual([
      'Membership',
      undefined,
      'Accessibility',
      'Programme archive'
    ]);
    // The title in the page's introduction, the text below it, its section heading the text section's (#2773).
    expect(sectionsOf(after, '/membership/')).toEqual([
      ['intro.page', 'Membership', null],
      ['content.text', 'Join', ['Members get early tickets. See the access guide.']]
    ]);
    const body = (at(after, '/membership/')!.nodes[membership.rootIds[1]] as unknown as { props: { body: RichText } }).props.body;
    expect(body[0]).toMatchObject({ type: 'p' });
    expect(JSON.stringify(body)).toContain(`{"type":"page","target":"${access.id}"}`);
    expect(sectionsOf(after, '/accessibility/')[1]).toEqual(['content.text', '', ['Step-free entrance.', 'Ramps | Lifts']]);
    // The post links to the page, not the old site's address; the draft is still a draft.
    const entries = Object.values(after.collections.posts.entries);
    const spring = entries.find((e) => e.title === 'Spring open day')!;
    expect(JSON.stringify(spring.body)).toContain(`{"type":"page","target":"${membership.id}"}`);
    expect(entries.find((e) => e.title === 'Autumn plans')!.draft).toBe(true);
    expect(plan.oldSiteLinks).toEqual([]);
    // Each page is at its own old address: nothing to send on, and nothing lost.
    expect((after.site.redirects ?? []).filter((r) => 'pageId' in r && r.pageId)).toEqual([]);
    expect(validateState(after).filter((d) => d.severity === 'error')).toEqual([]);
    const preview = postImportPreview('r', plan);
    expect(preview.pages.map((p) => [p.title, p.route, p.draft, p.notes])).toEqual([
      ['Membership', '/membership/', false, []],
      ['Accessibility', '/accessibility/', false, []],
      ['Programme archive', '/programme-archive/', false, []]
    ]);
    expect(preview.pageAddresses).toEqual({ kept: 3, pending: 0, lost: 0 });
    // The website links the post to the page's new address.
    const link = spring.body.flatMap((b) => ('spans' in b ? b.spans : [])).find((x) => x.link?.type === 'page')!.link;
    expect(resolveLink(link, { state: publishedState(after) } as Parameters<typeof resolveLink>[1])?.href).toBe('/membership/');
  });

  it('heads a text section with each of a page’s section headings, so its outline goes Heading 1, 2, 3 with no level skipped (#2773)', async () => {
    const s = site();
    const source = await read(
      wxr([
        page(
          30,
          live('Classes', 'classes', 'https://old.example/classes/'),
          '<p>Our classes.</p><h2>Wheel <em>basics</em></h2><p>Centring the clay.</p><h3>Tools</h3><p>A sponge.</p><h2>Glazing</h2><p>Colours.</p><h3>Firing</h3><p>The kiln.</p>'
        )
      ]),
      s
    );
    const { after } = commit(s, source);
    expect(sectionsOf(after, '/classes/')).toEqual([
      ['intro.page', 'Classes', null],
      ['content.text', '', ['Our classes.']],
      ['content.text', 'Wheel basics', ['Centring the clay.', 'Tools', 'A sponge.']],
      ['content.text', 'Glazing', ['Colours.', 'Firing', 'The kiln.']]
    ]);
    const { outline, review } = pageHeadings(after, at(after, '/classes/')!.id, { shell: false });
    expect(outline.map((h) => [h.level, h.text])).toEqual([
      [1, 'Classes'],
      [2, 'Wheel basics'],
      [3, 'Tools'],
      [2, 'Glazing'],
      [3, 'Firing']
    ]);
    expect(review.skips).toEqual([]);
  });

  it('cuts no text for its section headings: past the sections a page is given they go on under the one before, and a long one is shortened (#2773)', async () => {
    const s = site();
    const groups = Array.from({ length: 10 }, (_, i) => `<h2>Part ${i}</h2><p>Words ${i}.</p>`).join('');
    const long = 'Long '.repeat(600).trim();
    const source = await read(
      wxr([
        page(31, live('Parts', 'parts', 'https://old.example/parts/'), groups),
        page(32, live('Long', 'long', 'https://old.example/long/'), `<h2>${long}</h2><p>Under it.</p>`),
        page(35, live('Book', 'book', 'https://old.example/book/'), '<h2><a href="https://shop.example/">Book now</a></h2><p>Seats.</p>')
      ]),
      s
    );
    const { plan, after } = commit(s, source);
    // The eight text sections a page is given, each headed: the last two parts go on in the last section.
    expect(sectionsOf(after, '/parts/').slice(1)).toEqual([
      ...Array.from({ length: 7 }, (_, i) => ['content.text', `Part ${i}`, [`Words ${i}.`]]),
      ['content.text', 'Part 7', ['Words 7.', 'Part 8', 'Words 8.', 'Part 9', 'Words 9.']]
    ]);
    expect([plan.pages[0].draft, plan.pages[0].notes]).toEqual([false, []]);
    expect(pageHeadings(after, at(after, '/parts/')!.id, { shell: false }).review.skips).toEqual([]);
    const max = (catalogueComponent(after.site.themeId, 'content.text')!.properties.heading as { maxLength?: number }).maxLength ?? 2000;
    const [, headed] = sectionsOf(after, '/long/');
    expect([(headed[1] as string).length <= max, (headed[1] as string).endsWith('…'), headed[2]]).toEqual([true, true, ['Under it.']]);
    expect(plan.pages[1].notes).toEqual([`A heading in its text was shortened to the ${max} characters a section’s heading takes.`]);
    // A heading's link can't come with it, and is said.
    expect(sectionsOf(after, '/book/')[1]).toEqual(['content.text', 'Book now', ['Seats.']]);
    expect(plan.pages[2].notes).toEqual(['A heading in its text lost its link: a section’s heading holds words alone.']);
    expect(validateState(after).filter((d) => d.severity === 'error')).toEqual([]);
  });

  it('keeps a section heading as a heading of the next level where the site’s text section has no heading of its own (#2773)', async () => {
    const s = site();
    const def = catalogueComponent(s.site.themeId, 'content.text')!;
    const { heading: _heading, ...properties } = (s.components[def.id] ?? def).properties;
    s.components[def.id] = { ...(s.components[def.id] ?? def), properties };
    const { plan, after } = commit(
      s,
      await read(wxr([page(34, live('Plain', 'plain', 'https://old.example/plain/'), '<p>Intro.</p><h2>Details</h2><p>Words.</p>')]), s)
    );
    expect(plan.pageText).not.toHaveProperty('heading');
    expect(sectionsOf(after, '/plain/').slice(1)).toEqual([['content.text', null, ['Intro.', 'Details', 'Words.']]]);
    expect(
      (at(after, '/plain/')!.nodes[at(after, '/plain/')!.rootIds[1]] as unknown as { props: { body: RichText } }).props.body.map(
        (b) => b.type
      )
    ).toEqual(['p', 'h3', 'p']);
  });

  it('updating a page puts the source’s section headings over its text sections’ headings, and takes away one the source no longer has (#2773)', async () => {
    const s = site();
    const { after: first } = commit(
      s,
      await read(wxr([page(33, live('Studio', 'studio', 'https://old.example/studio/'), '<h2>Visit</h2><p>Open daily.</p>')]), s)
    );
    expect(sectionsOf(first, '/studio/')[1]).toEqual(['content.text', 'Visit', ['Open daily.']]);
    const { after: renamed } = commit(
      first,
      await read(wxr([page(33, live('Studio', 'studio', 'https://old.example/studio/'), '<h2>Come by</h2><p>Open daily.</p>')]), first),
      'update'
    );
    expect(sectionsOf(renamed, '/studio/')[1]).toEqual(['content.text', 'Come by', ['Open daily.']]);
    const { after } = commit(
      renamed,
      await read(wxr([page(33, live('Studio', 'studio', 'https://old.example/studio/'), '<p>Open daily.</p>')]), renamed),
      'update'
    );
    expect(sectionsOf(after, '/studio/').slice(1)).toEqual([['content.text', '', ['Open daily.']]]);
  });

  it('gives a page whose old address is taken one beside it, keeps the old one working where it can, and says why where it can’t', async () => {
    const s = applyOperations(site(), [{ type: 'page.create', title: 'Staff', route: '/about/staff/' }] as EditOperation[]).state;
    const about = at(s, '/about/')!;
    // An old address the author already sends somewhere is held too.
    s.site.redirects = [{ from: '/old-visit/', to: '/contact/', custom: true }];
    const source = await read(
      wxr([
        // The site's own address is Home's here; WordPress's front page, by its ID, is the page imported from it.
        item(
          1,
          { title: 'News', link: 'https://old.example/2020/news/', 'wp:status': 'publish', 'wp:post_date': '2020-01-01 00:00:00' },
          '<p><a href="https://old.example/">Home</a> and <a href="/?page_id=10">welcome</a>.</p>'
        ),
        // WordPress's front page is at the site's own address, as Home is here.
        page(10, live('Welcome', 'home', 'https://old.example/'), '<p>Welcome to the bakery.</p>'),
        page(11, live('About us', 'about', 'https://old.example/about/'), '<p>Our story.</p>'),
        page(12, live('Team', 'team', 'https://old.example/about/team/'), '<p>The bakers.</p>'),
        page(13, live('Visit', 'old-visit', 'https://old.example/old-visit/'), '<p>Find us.</p>'),
        // The blog's own address: the posts' collection lists them there.
        page(14, live('Blog', 'blog', 'https://old.example/blog/'), '<p>Latest news.</p>'),
        // Deeper than a page's address can be, but an old address that can still send visitors on.
        page(15, live('Deep', 'deep', 'https://old.example/a/b/c/d/deep/'), '<p>Far down.</p>'),
        // Its address is a page of the project's own: it goes beside it, in the same folder.
        page(16, live('Staff', 'staff', 'https://old.example/about/staff/'), '<p>Everyone.</p>')
      ]),
      s
    );
    const { plan, after } = commit(s, source);
    const rows = plan.pages.map((p) => [p.title, p.route, p.redirectFrom ?? null, p.lostAddress ?? null]);
    // In the order Pages lists them once made (#2716): Team and Staff in About's section, ahead of the new top-level pages.
    expect(rows).toEqual([
      ['Team', '/about/team/', null, null],
      ['Staff', '/about/staff-2/', null, '/about/staff/'],
      ['Welcome', '/home/', null, null],
      ['About us', '/about-2/', null, '/about/'],
      ['Visit', '/old-visit-2/', null, '/old-visit/'],
      ['Blog', '/blog-2/', null, '/blog/'],
      ['Deep', '/deep/', '/a/b/c/d/deep/', null]
    ]);
    const notes = Object.fromEntries(plan.pages.map((p) => [p.title, p.notes]));
    // WordPress's front page (#2279): its old address is still the website's own, at Home, so nothing is lost.
    expect(notes['Welcome']).toEqual([
      'It was the old website’s front page. Its old address (/) stays with the Home page, so this page is at /home/.'
    ]);
    expect(plan.pages.find((p) => p.title === 'Welcome')!.frontPage).toBe(true);
    expect(notes['About us']).toEqual([
      `Its old address (/about/) can’t keep working, because it is the address of the page “${about.title}”.`
    ]);
    expect(notes['Visit']).toEqual(['Its old address (/old-visit/) can’t keep working, because it is already a redirect to /contact/.']);
    expect(notes['Blog']).toEqual(['Its old address (/blog/) can’t keep working, because it is the address of the Posts collection.']);
    expect(notes['Deep']).toEqual([]);
    const deep = at(after, '/deep/')!;
    expect(after.site.redirects).toContainEqual({ from: '/a/b/c/d/deep/', custom: true, pageId: deep.id });
    const welcome = at(after, '/home/')!;
    const news = Object.values(after.collections.posts.entries)[0];
    expect(news.body.flatMap((b) => ('spans' in b ? b.spans : [])).flatMap((x) => (x.link ? [x.link] : []))).toEqual([
      { type: 'page', target: s.site.homePageId },
      { type: 'page', target: welcome.id }
    ]);
    // Nothing the project had moved: Home, About and the author's redirect are as they were.
    expect(at(after, '/')!.id).toBe(s.site.homePageId);
    expect(at(after, '/about/')!.id).toBe(about.id);
    expect(after.site.redirects).toContainEqual({ from: '/old-visit/', to: '/contact/', custom: true });
    const preview = postImportPreview('r', plan);
    expect(preview.pageAddresses).toEqual({ kept: 2, pending: 0, lost: 4 });
    expect(validateState(after).filter((d) => d.severity === 'error')).toEqual([]);
  });

  const ordered = (id: number, title: string, slug: string, parent: number, order: number, link = `https://old.example/${slug}/`) =>
    page(id, { ...live(title, slug, link), 'wp:post_parent': String(parent), 'wp:menu_order': String(order) }, `<p>${title}.</p>`);
  const titles = (state: ProjectState) => state.site.pageOrder.map((id) => state.pages[id].title);

  it('lists new pages by WordPress’s menu order, each directly before the pages inside it (#2155)', async () => {
    const s = createStarterState('blank', 'Plumbing', false);
    const file = wxr([
      ordered(31, 'Drains', 'drains', 30, 2, 'https://old.example/services/drains/'),
      ordered(40, 'Contact', 'contact', 0, 9),
      ordered(32, 'Emergency', 'emergency', 30, -1, 'https://old.example/services/emergency/'),
      ordered(30, 'Services', 'services', 0, 2),
      ordered(50, 'About', 'about', 0, 1),
      // Beside one another with the same order: as the export lists them.
      ordered(61, 'Zinc', 'zinc', 0, 9),
      // Its parent is not in the export: it is beside the others.
      ordered(70, 'Orphan', 'orphan', 999, 0),
      // Two that put each other inside one another still come in.
      ordered(80, 'Loop one', 'loop-one', 81, 20),
      ordered(81, 'Loop two', 'loop-two', 80, 21)
    ]);
    const { after } = commit(s, await read(file, s));
    expect(titles(after)).toEqual([
      'Home',
      'Orphan',
      'About',
      'Services',
      'Emergency',
      'Drains',
      'Contact',
      'Zinc',
      'Loop one',
      'Loop two'
    ]);

    // A later export's new page inside one already here goes at the end of its section; the author's order stands.
    const moved = applyOperations(after, [
      { type: 'page.reorder', pageIds: [...after.site.pageOrder].sort((a, b) => after.pages[a].title.localeCompare(after.pages[b].title)) }
    ]).state;
    const services = at(moved, '/services/')!.id;
    const rest = moved.site.pageOrder.filter((id) => !moved.pages[id].route.startsWith('/services/'));
    const block = [services, at(moved, '/services/drains/')!.id, at(moved, '/services/emergency/')!.id];
    const arranged = applyOperations(moved, [{ type: 'page.reorder', pageIds: [rest[0], ...block, ...rest.slice(1)] }]).state;
    const later = wxr([
      ordered(30, 'Services', 'services', 0, 2),
      ordered(34, 'Taps', 'taps', 30, 5, 'https://old.example/services/taps/'),
      ordered(33, 'Boilers', 'boilers', 30, 1, 'https://old.example/services/boilers/')
    ]);
    for (const existing of ['skip', 'update'] as const) {
      const again = commit(arranged, await read(later, arranged), existing).after;
      const expected = titles(arranged);
      expected.splice(expected.indexOf('Emergency') + 1, 0, 'Boilers', 'Taps');
      expect(titles(again)).toEqual(expected);
    }
  });

  it('puts new pages under ones already here at the end of their sections, whether or not the export names them (#2155)', async () => {
    const s = createStarterState('blank', 'Plumbing', false);
    const under = (slug: string) => `https://old.example/${slug}/`;
    const { after } = commit(
      s,
      await read(
        wxr([
          ordered(30, 'Services', 'services', 0, 1),
          ordered(31, 'Heating', 'heating', 30, 1, under('services/heating')),
          ordered(40, 'Contact', 'contact', 0, 2)
        ]),
        s
      )
    );
    // Neither parent is in the later export, and the deeper page comes first by menu order.
    const later = wxr([
      ordered(32, 'Boilers', 'boilers', 31, 1, under('services/heating/boilers')),
      ordered(33, 'Taps', 'taps', 30, 2, under('services/taps'))
    ]);
    expect(titles(commit(after, await read(later, after)).after)).toEqual(['Home', 'Services', 'Heating', 'Boilers', 'Taps', 'Contact']);
    // Addresses that don't nest would split the section, so those go last, in their order.
    const flat = wxr([ordered(36, 'Sinks', 'sinks', 30, 2), ordered(35, 'Showers', 'showers', 30, 1)]);
    expect(titles(commit(after, await read(flat, after)).after)).toEqual(['Home', 'Services', 'Heating', 'Contact', 'Showers', 'Sinks']);
  });

  it('plans a new page named to follow none where the engine lists it, so the pages after it keep their sections (#2693)', async () => {
    const s = createStarterState('blank', 'Plumbing', false);
    const under = (slug: string) => `https://old.example/${slug}/`;
    const first = commit(
      s,
      await read(
        wxr([
          ordered(50, 'About', 'about', 0, 1),
          ordered(51, 'Team', 'team', 50, 1, under('about/team')),
          ordered(40, 'Contact', 'contact', 0, 2)
        ]),
        s
      )
    ).after;
    // Team listed apart from About, before Contact, as a project saved before #2716 could have it.
    const id = (route: string) => at(first, route)!.id;
    const apart = {
      ...first,
      site: { ...first.site, pageOrder: [first.site.homePageId, id('/about/team/'), id('/contact/'), id('/about/')] }
    };
    expect(titles(apart)).toEqual(['Home', 'Team', 'Contact', 'About']);
    // Alice's parent is not in the export, so she follows no page named; History is inside About. The import lists
    // About's section whole, each page after the one it is inside (#2716).
    const later = wxr([
      ordered(52, 'Alice', 'alice', 999, 1, under('about/team/alice')),
      ordered(53, 'History', 'history', 50, 2, under('about/history'))
    ]);
    const after = commit(apart, await read(later, apart)).after;
    expect(titles(after)).toEqual(['Home', 'Contact', 'About', 'Team', 'Alice', 'History']);
    // A new top-level page first by menu order, then one inside About: Team, listed apart, stays ahead of the new page.
    const mixed = wxr([ordered(55, 'News', 'news', 0, 1), ordered(56, 'Values', 'values', 50, 2, under('about/values'))]);
    expect(titles(commit(apart, await read(mixed, apart)).after)).toEqual(['Home', 'Contact', 'About', 'Team', 'Values', 'News']);
  });

  it('lists a new page inside the page its address is in, not after its WordPress parent’s section (#2716)', async () => {
    const s = createStarterState('blank', 'Plumbing', false);
    const under = (slug: string) => `https://old.example/${slug}/`;
    const first = commit(
      s,
      await read(
        wxr([
          ordered(50, 'About', 'about', 0, 1),
          ordered(51, 'Team', 'team', 50, 1, under('about/team')),
          ordered(40, 'Contact', 'contact', 0, 2)
        ]),
        s
      )
    ).after;
    expect(titles(first)).toEqual(['Home', 'About', 'Team', 'Contact']);
    // Alice's WordPress parent is History, but her address is inside Team: she is listed in Team's section.
    const later = wxr([
      ordered(53, 'History', 'history', 50, 2, under('about/history')),
      ordered(54, 'Alice', 'alice', 53, 1, under('about/team/alice'))
    ]);
    const after = commit(first, await read(later, first)).after;
    expect(titles(after)).toEqual(['Home', 'About', 'Team', 'Alice', 'History', 'Contact']);
    expect(pageRows(after.pages, after.site.pageOrder).map((r) => r.id)).toEqual(after.site.pageOrder);
  });

  it('plans and lists pages by menu order among the pages their addresses put them beside, a parent made first (#2716)', async () => {
    const s = createStarterState('blank', 'Plumbing', false);
    const under = (slug: string) => `https://old.example/${slug}/`;
    const first = commit(s, await read(wxr([ordered(50, 'About', 'about', 0, 1), ordered(40, 'Contact', 'contact', 0, 2)]), s)).after;
    // Beta's WordPress parent is About and Alpha's is Team, yet both addresses are inside Team, made in the same import.
    const later = wxr([
      ordered(60, 'Beta', 'beta', 50, 2, under('about/team/beta')),
      ordered(61, 'Team', 'team', 50, 3, under('about/team')),
      ordered(62, 'Alpha', 'alpha', 61, 1, under('about/team/alpha'))
    ]);
    const { plan, after } = commit(first, await read(later, first));
    // Planned in the order Pages lists them once made.
    expect(plan.pages.filter((p) => !p.existing).map((p) => p.title)).toEqual(['Team', 'Alpha', 'Beta']);
    expect(titles(after)).toEqual(['Home', 'About', 'Team', 'Alpha', 'Beta', 'Contact']);
  });

  const front = (body = '<p>Welcome to the plumbers.</p>', extra: Record<string, string> = {}) =>
    page(10, { ...live('Welcome', 'home', 'https://old.example/'), ...extra }, body);

  it('puts the old front page on Home when asked, and knows it again in a later import (#2155)', async () => {
    const s = createStarterState('blank', 'Plumbing', false);
    const file = wxr([front(), page(11, live('About', 'about', 'https://old.example/about/'), '<p><a href="/?page_id=10">Start</a>.</p>')]);
    // Offered, and not taken unless chosen.
    const asked = planPostImport(s, await read(file, s), '2026-11-24');
    expect(asked.frontPage).toEqual({ title: 'Welcome', into: false, sections: 0 });
    expect(asked.pages.map((p) => p.route)).toEqual(['/home/', '/about/']);

    const home = s.site.homePageId;
    const plan = planPostImport(s, await read(file, s), '2026-11-24', { frontPage: 'home' });
    expect(plan.frontPage).toEqual({ title: 'Welcome', into: true, sections: 0 });
    expect(plan.pages.map((p) => [p.pageId === home, p.route, p.redirectFrom])).toEqual([
      [true, '/', undefined],
      [false, '/about/', undefined]
    ]);
    const after = applyOperations(s, planOperations(plan, new Map())).state;
    expect(
      Object.values(after.pages)
        .map((p) => p.route)
        .sort()
    ).toEqual(['/', '/about/']);
    expect(after.pages[home].title).toBe('Welcome');
    expect(sectionsOf(after, '/')).toEqual([
      ['intro.page', 'Welcome', null],
      ['content.text', '', ['Welcome to the plumbers.']]
    ]);
    expect(at(after, '/about/')!.nodes.n_wptext1).toMatchObject({
      props: { body: [{ spans: [{ link: { type: 'page', target: home } }, { text: '.' }] }] }
    });
    expect(validateState(after).filter((d) => d.severity === 'error')).toEqual([]);
    expect(applyOperations(after, [{ type: 'page.duplicate', pageId: home }]).state.pages).toSatisfy(
      (all: ProjectState['pages']) => Object.values(all).filter((p) => p.importedFrom).length === 1
    );

    // The same export again: Home is that page, left as it is or updated, never a second one.
    const again = planPostImport(after, await read(file, after), '2026-11-24', { frontPage: 'home' });
    expect(again.frontPage).toBeUndefined();
    expect(again.pages.map((p) => [p.pageId === home, !!p.existing])).toEqual([
      [true, true],
      [false, true]
    ]);
    expect(selectPlan(again, 'skip').pages).toEqual([]);
    const changed = wxr([front('<p>New words.</p>')]);
    const updated = commit(after, await read(changed, after), 'update').after;
    expect(Object.keys(updated.pages)).toEqual(Object.keys(after.pages));
    expect(sectionsOf(updated, '/')).toEqual([
      ['intro.page', 'Welcome', null],
      ['content.text', '', ['New words.']]
    ]);
    // A later export without it still links to Home by its ID.
    const only = await read(
      wxr([page(12, live('Visit', 'visit', 'https://old.example/visit/'), '<p><a href="/?page_id=10">Start</a>.</p>')]),
      after
    );
    expect(only.pages![0].body).toMatchObject([{ spans: [{ link: { type: 'page', target: home } }, { text: '.' }] }]);
  });

  it('adds the old front page below the sections Home already has, removing none (#2155)', async () => {
    const s = site();
    const home = s.pages[s.site.homePageId];
    const file = wxr([front()]);
    const plan = planPostImport(s, await read(file, s), '2026-11-24', { frontPage: 'home' });
    // Home's sections could go instead (#5311), but are asked to stay.
    expect(plan.frontPage).toEqual({ title: 'Welcome', into: true, sections: home.rootIds.length, replaceable: true });
    expect(plan.pages[0].notes).toContain(
      `It was the old website’s front page, so it goes into the Home page. Its text is added below the ${home.rootIds.length} sections Home has already.`
    );
    const after = applyOperations(s, planOperations(plan, new Map())).state;
    expect(after.pages[home.id].rootIds).toEqual([...home.rootIds, 'n_wptext1']);
    expect(Object.keys(after.pages)).toEqual(Object.keys(s.pages));
  });

  it('distinguishes a random Home ID beginning with wp from an imported page ID', async () => {
    const blank = createStarterState('blank', 'Plumbing', false);
    const file = wxr([front() + meta('_yoast_wpseo_meta-robots-noindex', '2')]);
    const withId = (id: string) => JSON.parse(JSON.stringify(blank).replaceAll(blank.site.homePageId, id)) as ProjectState;
    const home = 'pg_wp123abc';
    const s = applyOperations(withId(home), [{ type: 'page.update', pageId: home, noindex: true }]).state;
    const plan = planPostImport(s, await read(file, s), '2026-11-24', { frontPage: 'home' });
    expect(applyOperations(s, planOperations(plan, new Map())).state.pages[home].seo.noindex).toBeUndefined();
    expect(plan.frontPage?.into).toBe(true);
    const imported = withId('pg_wp0123456789abcdef01234567');
    expect(planPostImport(imported, await read(file, imported), '2026-11-24', { frontPage: 'home' }).frontPage).toBeUndefined();
  });

  it('resets on Home what the old front page’s search settings reset, and is not offered over an import’s sections (#2155)', async () => {
    const blank = createStarterState('blank', 'Plumbing', false);
    const home = blank.site.homePageId;
    const s = applyOperations(blank, [{ type: 'page.update', pageId: home, noindex: true }]).state;
    const file = wxr([
      page(10, live('Welcome', 'home', 'https://old.example/'), `<p>Hello.</p>`) + meta('_yoast_wpseo_meta-robots-noindex', '2')
    ]);
    const plan = planPostImport(s, await read(file, s), '2026-11-24', { frontPage: 'home' });
    expect(applyOperations(s, planOperations(plan, new Map())).state.pages[home].seo.noindex).toBeUndefined();
    // A reset is no setting of its own, so the review counts none (#2775); a title of its own counts.
    expect(postImportPreview('r', plan).pageSearchSettings).toBe(0);
    const titled = wxr([
      page(10, live('Welcome', 'home', 'https://old.example/'), `<p>Hello.</p>`) + meta('_yoast_wpseo_title', 'Plumbing, fixed')
    ]);
    const titledPlan = planPostImport(s, await read(titled, s), '2026-11-24', { frontPage: 'home' });
    expect(titledPlan.pages.map((p) => !!p.intoHome)).toEqual([true]);
    expect(postImportPreview('r', titledPlan).pageSearchSettings).toBe(1);

    const held = applyOperations(blank, [
      { type: 'node.insert', newNodeId: 'n_wptext1', owner: { kind: 'page', id: home }, componentId: 'content.text', props: {} }
    ]).state;
    expect(planPostImport(held, await read(wxr([front()]), held), '2026-11-24', { frontPage: 'home' }).frontPage).toBeUndefined();
  });

  it('keeps the words Yoast wrote for link cards apart from the search words, on Home and beside it (#6162)', async () => {
    const blank = createStarterState('blank', 'Plumbing', false);
    const home = blank.site.homePageId;
    // Home's own sharing words go with its sections, as its search words do.
    const s = applyOperations(blank, [
      { type: 'page.update', pageId: home, socialTitle: 'Starter card', socialDescription: 'Starter card text.' }
    ]).state;
    const file = wxr([
      front() +
        meta('_yoast_wpseo_title', 'Pottery by the sea %%sep%% %%sitename%%') +
        meta('_yoast_wpseo_metadesc', 'Throw a bowl in Kalk Bay.') +
        meta('_yoast_wpseo_opengraph-title', 'Pottery on the False Bay coast') +
        meta('_yoast_wpseo_opengraph-description', 'Come &amp; meet our potters.'),
      page(11, live('About', 'about', 'https://old.example/about/'), '<p>About us.</p>') + meta('_yoast_wpseo_metadesc', 'Who we are.')
    ]);
    const plan = planPostImport(s, await read(file, s), '2026-11-24', { frontPage: 'home' });
    const ops = planOperations(plan, new Map());
    for (const op of ops) expect(validateOperation(op)).toMatchObject({ ok: true });
    const after = applyOperations(s, ops).state;
    expect(after.pages[home].seo).toMatchObject({
      description: 'Throw a bowl in Kalk Bay.',
      socialTitle: 'Pottery on the False Bay coast',
      socialDescription: 'Come & meet our potters.'
    });
    const head = generatePage(after, after.pages[home], {});
    expect(head).toContain('<meta property="og:title" content={"Pottery on the False Bay coast"} />');
    expect(head).toContain('<meta property="og:description" content={"Come & meet our potters."} />');
    expect(head).toContain('<meta name="twitter:description" content={"Come & meet our potters."} />');
    expect(head).toContain('<meta name="description" content={"Throw a bowl in Kalk Bay."} />');
    // A Home whose sections the old front page replaces loses its sharing words even when none are brought.
    const starter = createStarterState('business', 'Plumbing', false);
    const id = starter.site.homePageId;
    const carded = applyOperations(starter, [
      { type: 'page.update', pageId: id, socialTitle: 'Starter card', socialDescription: 'Starter card text.' }
    ]).state;
    const bare = planPostImport(carded, await read(wxr([front()]), carded), '2026-11-24', { frontPage: 'replace' });
    expect(bare.pages[0].intoHome?.removes?.length).toBeGreaterThan(0);
    const cleared = applyOperations(carded, planOperations(bare, new Map())).state.pages[id].seo;
    expect([cleared.socialTitle, cleared.socialDescription]).toEqual([undefined, undefined]);
    // A page given no words of its own for link cards follows its search words.
    const about = Object.values(after.pages).find((p) => p.title === 'About')!;
    expect(about.seo.socialDescription).toBeUndefined();
    expect(generatePage(after, about, {})).toContain('<meta property="og:description" content={"Who we are."} />');
  });

  it('gives Home’s introduction no empty value for a field its design requires (#2155)', async () => {
    const s = createStarterState('blank', 'Plumbing', false);
    const withIntro = applyOperations(s, [
      { type: 'node.insert', owner: { kind: 'page', id: s.site.homePageId }, componentId: 'intro.page', props: {}, newNodeId: 'n_intro' },
      { type: 'node.remove', owner: { kind: 'page', id: s.site.homePageId }, nodeId: 'n_intro' }
    ]).state;
    Object.values(withIntro.components).find((c) => c.componentId === 'intro.page')!.properties.eyebrow.required = true;
    const plan = planPostImport(withIntro, await read(wxr([front()]), withIntro), '2026-11-24', { frontPage: 'home' });
    expect(plan.pages[0].intoHome!.intro).toEqual({ heading: 'Welcome', lead: '' });
    expect(sectionsOf(applyOperations(withIntro, planOperations(plan, new Map())).state, '/')[0]).toEqual(['intro.page', 'Welcome', null]);
  });

  it('keeps a front page that is a draft off Home, as a page of its own (#2155)', async () => {
    const s = createStarterState('blank', 'Plumbing', false);
    const file = wxr([front('<p>Secret.</p>', { 'wp:status': 'private' })]);
    const plan = planPostImport(s, await read(file, s), '2026-11-24', { frontPage: 'home' });
    expect(plan.frontPage).toBeUndefined();
    expect(plan.pages.map((p) => [p.pageId === s.site.homePageId, p.draft])).toEqual([[false, true]]);
  });

  it('keeps only the old site’s own front page with Home on a website published in a folder (#2279)', async () => {
    const s = applyOperations(site(), [{ type: 'site.update', baseUrl: 'https://old.example/news' }]).state;
    /** The export of a WordPress site installed at `home` on old.example. */
    const exported = (home: string, items: string[]) => {
      const file = wxr(items);
      writeFileSync(
        file,
        readFileSync(file, 'utf8').replace('<link>https://old.example</link>', `<link>https://old.example${home}</link>`)
      );
      return file;
    };
    const rows = (plan: ReturnType<typeof planPostImport>) =>
      plan.pages.map((p) => [p.title, p.route, p.lostAddress ?? null, p.frontPage ?? false, p.notes]);
    // WordPress in the same folder: its front page is the website's own address, which Home keeps.
    const folder = commit(
      s,
      await read(exported('/news', [page(10, live('Welcome', 'welcome', 'https://old.example/news/'), '<p>Hello.</p>')]), s)
    ).plan;
    expect(rows(folder)).toEqual([
      [
        'Welcome',
        '/welcome/',
        null,
        true,
        ['It was the old website’s front page. Its old address (/news/) stays with the Home page, so this page is at /welcome/.']
      ]
    ]);
    expect(postImportPreview('r', folder).pageAddresses).toEqual({ kept: 0, pending: 0, lost: 0 });
    // WordPress at the host's root: a page that happens to be at the folder was never its front page, and its front page
    // is outside the website.
    const root = commit(
      s,
      await read(
        exported('', [
          page(10, live('Welcome', 'welcome', 'https://old.example/'), '<p>Hello.</p>'),
          page(11, live('News', 'news', 'https://old.example/news/'), '<p>Latest.</p>')
        ]),
        s
      )
    ).plan;
    expect(rows(root)).toEqual([
      [
        'Welcome',
        '/welcome/',
        '/',
        false,
        ['Its old address (/) can’t keep working, because it is outside /news/, where the website is published.']
      ],
      ['News', '/news/', '/news/', false, ['Its old address (/news/) can’t keep working, because it is the Home page.']]
    ]);
    expect(postImportPreview('r', root).pageAddresses).toEqual({ kept: 0, pending: 0, lost: 2 });
  });

  it('takes the folder a WordPress site was installed in off its pages’ addresses, and offers its front page for Home (#4102)', async () => {
    // The café, installed at /cafe, with a page inside another: its export's own address names the folder.
    const s = createStarterState('blank', 'Café', false);
    const home = s.site.homePageId;
    const at = (path: string) => `https://old.example/cafe${path}`;
    const file = wxr([
      page(10, live('Willkommen', 'willkommen', at('/')), '<p>Hallo.</p>'),
      page(11, live('Über uns', 'ueber-uns', at('/ueber-uns/')), '<p>Wir.</p>'),
      page(12, { ...live('Team', 'team', at('/ueber-uns/team/')), 'wp:post_parent': '11' }, '<p>Sam.</p>'),
      page(13, live('Kontakt', 'kontakt', at('/kontakt/')), '<p>Schreib uns.</p>')
    ]);
    writeFileSync(file, readFileSync(file, 'utf8').replace('<link>https://old.example</link>', '<link>https://old.example/cafe</link>'));
    const rows = (plan: ReturnType<typeof planPostImport>) =>
      plan.pages.map((p) => [p.title, p.pageId === home, p.route, p.redirectFrom ?? null]);
    const offered = planPostImport(s, await read(file, s), '2026-12-07');
    expect(offered.frontPage).toEqual({ title: 'Willkommen', into: false, sections: 0 });
    expect(rows(offered)).toEqual([
      ['Willkommen', false, '/willkommen/', '/cafe/'],
      ['Über uns', false, '/ueber-uns/', '/cafe/ueber-uns/'],
      ['Team', false, '/ueber-uns/team/', '/cafe/ueber-uns/team/'],
      ['Kontakt', false, '/kontakt/', '/cafe/kontakt/']
    ]);
    // The review names the site by its whole address.
    expect(postImportPreview('r', offered).site).toBe('https://old.example/cafe');

    const plan = planPostImport(s, await read(file, s), '2026-12-07', { frontPage: 'home' });
    expect(plan.frontPage).toEqual({ title: 'Willkommen', into: true, sections: 0 });
    expect(rows(plan)).toEqual([
      ['Willkommen', true, '/', '/cafe/'],
      ['Über uns', false, '/ueber-uns/', '/cafe/ueber-uns/'],
      ['Team', false, '/ueber-uns/team/', '/cafe/ueber-uns/team/'],
      ['Kontakt', false, '/kontakt/', '/cafe/kontakt/']
    ]);
    expect(postImportPreview('r', plan).pageAddresses).toEqual({ kept: 4, pending: 0, lost: 0 });
    const after = applyOperations(s, planOperations(plan, new Map())).state;
    expect(validateState(after).filter((d) => d.severity === 'error')).toEqual([]);
    expect(after.pages[home].title).toBe('Willkommen');
    expect(
      Object.values(after.pages)
        .map((p) => p.route)
        .sort()
    ).toEqual(['/', '/kontakt/', '/ueber-uns/', '/ueber-uns/team/']);
    expect((after.site.redirects ?? []).map((r) => [r.from, 'pageId' in r ? after.pages[r.pageId!].route : null])).toEqual([
      ['/cafe/', '/'],
      ['/cafe/ueber-uns/', '/ueber-uns/'],
      ['/cafe/ueber-uns/team/', '/ueber-uns/team/'],
      ['/cafe/kontakt/', '/kontakt/']
    ]);
  });

  /** Plans `file` into `s` with the starter pages of `keys` replaced, and applies it as the commit does. */
  const replacing = async (s: ProjectState, file: string, keys: string[]) => {
    const plan = selectPlan(planPostImport(s, await read(file, s), '2026-11-24', { replaceStarter: keys }), 'skip');
    expect(plan.problems).toEqual([]);
    const ops = planOperations(plan, new Map()).map((op) => {
      const v = validateOperation(op);
      expect(v).toMatchObject({ ok: true });
      return (v as { op: EditOperation }).op;
    });
    return { plan, after: applyOperations(s, ops).state };
  };

  it('never gives a page without the install folder another page’s old address (#4102)', async () => {
    // A page named after the folder would take /cafe/, the old front page's address, which is kept for Home.
    const s = createStarterState('blank', 'Café', false);
    const file = wxr([
      page(10, live('Willkommen', 'willkommen', 'https://old.example/cafe/'), '<p>Hallo.</p>'),
      page(11, live('Café', 'cafe', 'https://old.example/cafe/cafe/'), '<p>Kaffee.</p>')
    ]);
    writeFileSync(file, readFileSync(file, 'utf8').replace('<link>https://old.example</link>', '<link>https://old.example/cafe</link>'));
    const plan = planPostImport(s, await read(file, s), '2026-12-07', { frontPage: 'home' });
    expect(plan.pages.map((p) => [p.title, p.route, p.redirectFrom ?? null, p.lostAddress ?? null])).toEqual([
      ['Willkommen', '/', '/cafe/', null],
      ['Café', '/cafe-2/', '/cafe/cafe/', null]
    ]);
  });

  it('offers the starter page’s place to a page of a site installed in a folder, sending its old address there (#4102)', async () => {
    const s = site();
    const about = at(s, '/about/')!;
    const file = wxr([page(11, live('About us', 'about', 'https://old.example/cafe/about/'), '<p>Our story.</p>')]);
    writeFileSync(file, readFileSync(file, 'utf8').replace('<link>https://old.example</link>', '<link>https://old.example/cafe</link>'));
    const key = `${importedPageId('https://old.example/cafe', '11')}>${about.id}`;
    const asked = planPostImport(s, await read(file, s), '2026-12-07');
    expect(asked.starterPages).toEqual([{ key, title: 'About us', route: '/about/', starter: 'About', into: false }]);
    expect(asked.pages.map((p) => [p.route, p.redirectFrom])).toEqual([['/about-2/', '/cafe/about/']]);
    const { plan, after } = await replacing(s, file, [key]);
    expect(plan.pages.map((p) => [p.pageId, p.route, p.redirectFrom])).toEqual([[about.id, '/about/', '/cafe/about/']]);
    expect(after.pages[about.id].title).toBe('About us');
    expect((after.site.redirects ?? []).map((r) => [r.from, 'pageId' in r ? r.pageId : null])).toEqual([['/cafe/about/', about.id]]);
  });

  it('offers to put an imported page in the place of an untouched starter page at its address, and does when asked (#3097)', async () => {
    const s = site();
    const about = at(s, '/about/')!;
    const contact = at(s, '/contact/')!;
    // Its marks survive the project being saved and read back.
    expect([
      isUntouchedStarterPage(JSON.parse(JSON.stringify(s)), about.id),
      isUntouchedStarterPage(s, contact.id),
      isUntouchedStarterPage(s, s.site.homePageId)
    ]).toEqual([true, true, false]);
    const file = wxr([
      page(11, live('About us', 'about', 'https://old.example/about/'), '<p>Our story.</p>'),
      page(
        12,
        live('Contact', 'contact', 'https://old.example/contact/'),
        '<p>Call us. <a href="https://old.example/about/">About</a>.</p>'
      ),
      page(13, live('Menu', 'menu', 'https://old.example/menu/'), '<p>Bread.</p>')
    ]);
    const aboutId = importedPageId('https://old.example', '11');
    const contactId = importedPageId('https://old.example', '12');
    // Each offer is known by the imported page and the starter page both.
    const aboutKey = `${aboutId}>${about.id}`;
    const contactKey = `${contactId}>${contact.id}`;

    // Offered, and not taken unless chosen: each goes beside the starter's page, its old address lost.
    const asked = planPostImport(s, await read(file, s), '2026-11-24');
    expect(asked.starterPages).toEqual([
      { key: aboutKey, title: 'About us', route: '/about/', starter: 'About', into: false },
      { key: contactKey, title: 'Contact', route: '/contact/', starter: 'Contact', into: false }
    ]);
    expect(asked.pages.map((p) => [p.title, p.route, p.lostAddress ?? null])).toEqual([
      ['About us', '/about-2/', '/about/'],
      ['Contact', '/contact-2/', '/contact/'],
      ['Menu', '/menu/', null]
    ]);

    // Chosen for About: it takes the starter page's ID and address, nothing sent on and nothing lost.
    const { plan, after } = await replacing(s, file, [aboutKey]);
    expect(plan.starterPages!.map((p) => p.into)).toEqual([true, false]);
    expect(
      plan.pages.map((p) => [p.title, p.pageId === about.id, p.route, p.redirectFrom ?? null, p.lostAddress ?? null, !!p.liveAddress])
    ).toEqual([
      ['About us', true, '/about/', null, null, true],
      ['Contact', false, '/contact-2/', null, '/contact/', false],
      ['Menu', false, '/menu/', null, null, true]
    ]);
    expect(plan.pages[0].notes).toContain(
      'It takes the place of the starter’s page “About” at /about/, whose sections it replaces. Every link to that page leads here.'
    );
    expect(postImportPreview('r', plan)).toMatchObject({
      pageAddresses: { kept: 2, pending: 0, lost: 1 },
      starterPages: plan.starterPages
    });
    // A choice made for another starter page, or for none, puts nothing in its place.
    expect((await replacing(s, file, [`${aboutId}>${contact.id}`, aboutId])).plan.pages.map((p) => p.route)).toEqual([
      '/about-2/',
      '/contact-2/',
      '/menu/'
    ]);

    const page2 = after.pages[about.id];
    expect([page2.title, page2.route, page2.importedFrom, page2.liveAddress, page2.seo.description]).toEqual([
      'About us',
      '/about/',
      aboutId,
      '/about/',
      undefined
    ]);
    expect(sectionsOf(after, '/about/')).toEqual([
      ['intro.page', 'About us', null],
      ['content.text', '', ['Our story.']]
    ]);
    // None of the starter's sections is left on it, and the starter's other page is as it was.
    expect(about.rootIds.some((id) => Object.hasOwn(page2.nodes, id))).toBe(false);
    expect(after.pages[contact.id]).toEqual(contact);
    expect(Object.keys(after.pages)).not.toContain(aboutId);
    // Listed where the starter page was, ahead of the new pages.
    expect(after.site.pageOrder.slice(0, 3)).toEqual(s.site.pageOrder);
    // The menus and the imported page's link lead to it, where it was.
    const header = Object.values(after.site.shell.header.nodes)[0] as unknown as {
      props: { links: Array<{ label: string; link: { target: string } }> };
    };
    expect(header.props.links.find((l) => l.label === 'About')!.link.target).toBe(about.id);
    expect(JSON.stringify(at(after, '/contact-2/')!.nodes)).toContain(`"target":"${about.id}"`);
    expect(validateState(after).filter((d) => d.severity === 'error')).toEqual([]);
    // It is no starter page now: a later import knows it as the page it was imported as, as it does Contact at its
    // own address, and offers nothing.
    expect(isUntouchedStarterPage(after, about.id)).toBe(false);
    const again = planPostImport(after, await read(file, after), '2026-11-24', { replaceStarter: [aboutKey, contactKey] });
    expect(again.pages.map((p) => [p.title, p.pageId === about.id, p.route, !!p.existing])).toEqual([
      ['About us', true, '/about/', true],
      ['Contact', false, '/contact-2/', true],
      ['Menu', false, '/menu/', true]
    ]);
    expect(again.starterPages).toBeUndefined();
    const updated = commit(
      after,
      await read(wxr([page(11, live('About us', 'about', 'https://old.example/about/'), '<p>New story.</p>')]), after),
      'update'
    ).after;
    expect(sectionsOf(updated, '/about/')).toEqual([
      ['intro.page', 'About us', null],
      ['content.text', '', ['New story.']]
    ]);

    // Both chosen: neither address is lost.
    const both = await replacing(s, file, [aboutKey, contactKey]);
    expect(both.plan.pages.map((p) => [p.route, p.lostAddress ?? null])).toEqual([
      ['/about/', null],
      ['/contact/', null],
      ['/menu/', null]
    ]);
    expect(Object.keys(both.after.pages).sort()).toEqual([...Object.keys(s.pages), importedPageId('https://old.example', '13')].sort());
  });

  it('never offers to replace a starter page anyone changed, a page of the author’s, Home, or for a page that can’t stand published there (#3097)', async () => {
    const s = site();
    const about = at(s, '/about/')!;
    const aboutPage = (fields: Record<string, string> = {}, body = '<p>Our story.</p>') =>
      page(11, { ...live('About us', 'about', 'https://old.example/about/'), ...fields }, body);
    const offered = async (state: ProjectState, items: string[]) =>
      planPostImport(state, await read(wxr(items), state), '2026-11-24', {
        replaceStarter: [`${importedPageId('https://old.example', '11')}>${about.id}`]
      });

    expect((await offered(s, [aboutPage()])).starterPages).toHaveLength(1);
    // Its search description written, a section's words changed, or a section moved: the author's page now.
    for (const ops of [
      [{ type: 'page.update', pageId: about.id, description: 'Who we are.' }],
      [{ type: 'instance.setProp', owner: { kind: 'page', id: about.id }, nodeId: about.rootIds[0], prop: 'heading', value: 'Hello' }],
      [{ type: 'node.move', owner: { kind: 'page', id: about.id }, nodeId: about.rootIds[0], index: 1 }]
    ] as EditOperation[][]) {
      const edited = applyOperations(s, ops).state;
      const plan = await offered(edited, [aboutPage()]);
      expect(plan.starterPages).toBeUndefined();
      expect(plan.pages[0]).toMatchObject({ route: '/about-2/', lostAddress: '/about/' });
      expect(plan.pages[0].pageId).not.toBe(about.id);
    }
    // Changed and changed back, it is the starter's again.
    const undone = applyOperations(applyOperations(s, [{ type: 'page.update', pageId: about.id, title: 'Us' }] as EditOperation[]).state, [
      { type: 'page.update', pageId: about.id, title: 'About' }
    ] as EditOperation[]).state;
    expect((await offered(undone, [aboutPage()])).starterPages).toHaveLength(1);
    // A page of the author's at the address, which the starter never made.
    const blank = applyOperations(createStarterState('blank', 'Riverside Bakery', false), [
      { type: 'page.create', title: 'About', route: '/about/', layoutId: 'intro' }
    ] as EditOperation[]).state;
    expect((await offered(blank, [aboutPage()])).starterPages).toBeUndefined();
    // A draft there, one whose text was too long and is made a draft, or two pages of the export with that address.
    expect((await offered(s, [aboutPage({ 'wp:status': 'draft' })])).starterPages).toBeUndefined();
    expect(
      (await offered(s, [aboutPage({}, Array.from({ length: 90 }, (_, i) => `<p>${`Paragraph ${i} `.padEnd(1990, 'x')}</p>`).join(''))]))
        .starterPages
    ).toBeUndefined();
    const twice = await offered(s, [
      aboutPage(),
      page(14, live('About again', 'about-again', 'https://old.example/about/'), '<p>Again.</p>')
    ]);
    expect(twice.starterPages).toBeUndefined();
    expect(twice.pages.every((p) => p.pageId !== about.id)).toBe(true);
    // Its old address spelled otherwise than the starter page's, which the website would not keep.
    expect(
      (await offered(s, [page(11, live('About us', 'About', 'https://old.example/About/'), '<p>Our story.</p>')])).starterPages
    ).toBeUndefined();
    // A link to one of its sections, which would go with them.
    const anchored = applyOperations(s, [
      {
        type: 'instance.setProp',
        owner: { kind: 'page', id: s.site.homePageId },
        nodeId: s.pages[s.site.homePageId].rootIds[0],
        prop: 'primaryLink',
        value: { type: 'page', target: about.id, anchor: 'team' }
      }
    ] as EditOperation[]).state;
    expect(isUntouchedStarterPage(anchored, about.id)).toBe(true);
    expect((await offered(anchored, [aboutPage()])).starterPages).toBeUndefined();
    // Exported before as a page of its own and since undone: it takes its own ID back, and with it the addresses it had.
    const exported = structuredClone(s);
    exported.published = {
      ...exported.published,
      pages: { '/about-2/': importedPageId('https://old.example', '11') }
    } as ProjectState['published'];
    expect((await offered(exported, [aboutPage()])).starterPages).toBeUndefined();
    // Home is filled only as the old front page (#2155).
    const home = await offered(s, [page(11, live('Welcome', 'welcome', 'https://old.example/'), '<p>Hi.</p>')]);
    expect([home.starterPages, home.pages[0].pageId === s.site.homePageId]).toEqual([undefined, false]);
  });

  it('takes a page’s old address as routes spell it, and keeps a draft’s working once it is published', async () => {
    const s = site();
    const source = await read(
      wxr([
        // An old address spelled as no page's can be (its capitals) is the page's own once written as routes are, as a
        // post's is.
        page(10, live('Visit us', 'visit-us', 'https://old.example/Visit-Us/'), '<p>Find us.</p>'),
        page(11, { ...live('Plans', 'plans', 'https://old.example/plans/'), 'wp:status': 'draft' }, '<p>Soon.</p>'),
        page(12, { ...live('Members', 'members', 'https://old.example/members/'), 'wp:status': 'private' }, '<p>Hidden.</p>'),
        // An address WordPress read by its query has no path to keep: it is neither kept nor lost.
        page(13, live('Plain', 'plain', 'https://old.example/?page_id=13'), '<p>Plain.</p>')
      ]),
      s
    );
    const { plan, after } = commit(s, source);
    expect(plan.pages.map((p) => [p.title, p.route, p.draft, p.draftReason ?? null, p.lostAddress ?? null])).toEqual([
      ['Visit us', '/visit-us/', false, null, null],
      ['Plans', '/plans/', true, null, null],
      ['Members', '/members/', true, 'it was private', null],
      ['Plain', '/plain/', false, null, null]
    ]);
    expect(at(after, '/plans/')!.draft).toBe(true);
    expect(postImportPreview('r', plan).pageAddresses).toEqual({ kept: 3, pending: 2, lost: 0 });
    // An export of pages alone makes no collection, and needs none.
    expect(plan.collection.create).toBe(false);
    expect(after.collections).toEqual(s.collections);
  });

  it('keeps a page heading’s ID as its section’s anchor, and the links to it from the other pages and posts (#5967)', async () => {
    const s = site();
    const inscriptions =
      '<h2 id="places">Places disponibles</h2><p>Deux places.</p>' +
      '<!-- wp:heading {"anchor":"fees"} --><h2 class="wp-block-heading" id="fees">Course prices</h2><!-- /wp:heading --><p>Prices.</p>' +
      '<h3 id="small">Small print</h3><p>Terms.</p>' +
      '<h2 id="twice">Morning</h2><p>Early.</p><h2 id="twice">Evening</h2><p>Late.</p>' +
      '<h2 id="main">Main hall</h2><p>Upstairs.</p>' +
      '<p id="deposit">Deposit due.</p><h2 id="deposit">Deposit terms</h2><p>Refunds.</p>';
    const file = wxr([
      page(
        10,
        live('Accueil', 'accueil', 'https://old.example/'),
        '<p><a href="/inscriptions/#places">Réserver deux places</a>, <a href="https://old.example/inscriptions/#fees" target="_blank">the fees</a>, ' +
          '<a href="/?page_id=11#places">again</a>, <a href="/inscriptions/#gone">gone</a>, <a href="/inscriptions/#small">small</a>, ' +
          '<a href="/inscriptions/#twice">twice</a> and <a href="/inscriptions/#main">main</a>.</p>'
      ),
      page(11, live('Inscriptions', 'inscriptions', 'https://old.example/inscriptions/'), inscriptions),
      page(
        12,
        live('Tarifs', 'tarifs', 'https://old.example/inscriptions/tarifs/'),
        '<p><a href="../#fees">Back to the fees</a> and <a href="../#%70laces">the places</a>.</p>'
      ),
      item(
        1,
        { title: 'Spring term', link: 'https://old.example/2020/spring/', 'wp:status': 'publish', 'wp:post_date': '2020-03-01 00:00:00' },
        '<p><a href="https://old.example/inscriptions/#places">Book</a> or <a href="/inscriptions/tarifs/#places">see the prices</a>.</p>'
      )
    ]);
    const plan = selectPlan(planPostImport(s, await read(file, s), '2026-11-24', { frontPage: 'replace' }), 'skip');
    expect(plan.problems).toEqual([]);
    const ops = planOperations(plan, new Map());
    for (const op of ops) expect(validateOperation(op)).toMatchObject({ ok: true });
    // Nothing of what the import read the sections by is stored: neither a link's address nor a heading's ID.
    expect(JSON.stringify(ops)).not.toMatch(/"href"|"id":"(places|fees)"/);
    const after = applyOperations(s, ops).state;
    const target = at(after, '/inscriptions/')!;
    // Each heading with an ID of its own heads a section that takes it as its anchor: never one two headings share, an
    // h3's (which heads no section, and keeps its ID in its text instead, #6258), or one the page's layout has already.
    const anchors = target.rootIds.flatMap((id) => {
      const n = target.nodes[id];
      return n.kind === 'instance' && after.components[n.definitionId].componentId === 'content.text'
        ? [[n.props.heading, n.anchor ?? null]]
        : [];
    });
    expect(anchors).toEqual([
      ['Places disponibles', 'places'],
      ['Course prices', 'fees'],
      ['Morning', null],
      ['Evening', null],
      ['Main hall', null],
      ['Deposit terms', null]
    ]);
    const linksOf = (body: RichText) => body.flatMap((b) => ('spans' in b ? b.spans : [])).flatMap((x) => (x.link ? [x.link] : []));
    const pageBody = (route: string) =>
      at(after, route)!.rootIds.flatMap((id) => {
        const n = at(after, route)!.nodes[id];
        return n.kind === 'instance' && Array.isArray(n.props.body) ? (n.props.body as RichText) : [];
      });
    // Absolute, root-relative and page-ID links keep the section; the others open the page at the top, as they said.
    expect(linksOf(pageBody('/'))).toEqual([
      { type: 'page', target: target.id, anchor: 'places' },
      { type: 'page', target: target.id, newTab: true, anchor: 'fees' },
      { type: 'page', target: target.id, anchor: 'places' },
      { type: 'page', target: target.id },
      { type: 'page', target: target.id, anchor: 'small' },
      { type: 'page', target: target.id },
      { type: 'page', target: target.id }
    ]);
    const home = plan.pages.find((p) => p.title === 'Accueil')!;
    expect(home.notes.filter((n) => n.includes('opens its page at the top'))).toEqual(
      ['gone', 'twice', 'main'].map(
        (id) => `The link “/inscriptions/#${id}” opens its page at the top: an imported page has no section “#${id}” to go to.`
      )
    );
    // A relative link from a page below it, and a post's link, keep it too, and nothing is said of them.
    const tarifs = plan.pages.find((p) => p.title === 'Tarifs')!;
    expect(linksOf(pageBody(tarifs.route))).toEqual([
      { type: 'page', target: target.id, anchor: 'fees' },
      { type: 'page', target: target.id, anchor: 'places' }
    ]);
    // A post's link keeps it too, and one naming a section of a page that has none goes to that page's top, said so.
    const post = Object.values(after.collections.posts.entries).find((e) => e.title === 'Spring term')!;
    expect(linksOf(post.body)).toEqual([
      { type: 'page', target: target.id, anchor: 'places' },
      { type: 'page', target: tarifs.pageId }
    ]);
    expect(plan.posts[0].notes).toEqual([
      'The link “/inscriptions/tarifs/#places” opens its page at the top: an imported page has no section “#places” to go to.'
    ]);
    expect(
      [...plan.pages, ...plan.posts]
        .flatMap((p) => p.notes)
        .filter((n) => (n.includes('#places') || n.includes('#fees')) && !n.includes('tarifs/#places'))
    ).toEqual([]);
    expect(sectionLinks(after)).toEqual([]);
    // The website's link, as Home stores it, goes to the section, and still does once the page moves.
    const stored = linksOf(pageBody('/'))[0];
    expect(resolveLink(stored, { state: after } as never)).toEqual({ href: '/inscriptions/#places' });
    const moved = applyOperations(after, [{ type: 'page.update', pageId: target.id, route: '/courses/' }]).state;
    expect(resolveLink(stored, { state: moved } as never)).toEqual({ href: '/courses/#places' });
  });

  it('keeps a subheading’s ID in its section’s text, and the links to it, from classic and block markup (#6258)', async () => {
    const s = site();
    const classic =
      '<h2 id="ready">Where to meet</h2><p>At the green courtyard door.</p>' +
      '<h3 id="hours">Reception times</h3><p>Nine to five.</p>' +
      '<h4 id="pickup">Instrument collection</h4><p>Bring the slip.</p>' +
      '<h3 id="twice">Morning</h3><p>Early.</p><h4 id="twice">Evening</h4><p>Late.</p>' +
      '<h3 id="main">Main hall</h3><p>Upstairs.</p>' +
      '<h2 id="night">Evening classes</h2><p>From six.</p>';
    const blocks =
      '<!-- wp:heading {"anchor":"ready"} --><h2 class="wp-block-heading" id="ready">Where to meet</h2><!-- /wp:heading --><p>Door.</p>' +
      '<!-- wp:heading {"level":3,"anchor":"hours"} --><h3 class="wp-block-heading" id="hours">Reception times</h3><!-- /wp:heading --><p>Nine.</p>' +
      '<!-- wp:heading {"level":4,"anchor":"pickup"} --><h4 class="wp-block-heading" id="pickup">Instrument collection</h4><!-- /wp:heading --><p>Slip.</p>' +
      '<!-- wp:heading {"anchor":"night"} --><h2 class="wp-block-heading" id="night">Evening classes</h2><!-- /wp:heading --><p>Six.</p>';
    const ids = ['ready', 'hours', 'pickup', 'night'];
    const links = (slug: string) => ids.map((id) => `<a href="/${slug}/#${id}">${slug} ${id}</a>`).join(' ');
    const file = wxr([
      page(
        10,
        live('Accueil', 'accueil', 'https://old.example/'),
        `<p>${links('classic')} ${links('blocks')} <a href="/classic/#twice">twice</a> <a href="/classic/#main">main</a></p>`
      ),
      page(11, live('Classic', 'classic', 'https://old.example/classic/'), classic),
      page(12, live('Blocks', 'blocks', 'https://old.example/blocks/'), blocks)
    ]);
    const plan = selectPlan(planPostImport(s, await read(file, s), '2026-11-24', { frontPage: 'replace' }), 'skip');
    expect(plan.problems).toEqual([]);
    const ops = planOperations(plan, new Map());
    for (const op of ops) expect(validateOperation(op)).toMatchObject({ ok: true });
    expect(JSON.stringify(ops)).not.toMatch(/"href"|"shared"/);
    const after = applyOperations(s, ops).state;
    const textOf = (route: string) =>
      at(after, route)!.rootIds.flatMap((id) => {
        const n = at(after, route)!.nodes[id];
        return n.kind === 'instance' && Array.isArray(n.props.body) ? (n.props.body as RichText) : [];
      });
    const headings = (route: string) =>
      textOf(route).flatMap((b) =>
        b.type === 'h3' || b.type === 'h4' ? [[b.type, (b as { spans: RichSpan[] }).spans[0].text, b.id ?? null]] : []
      );
    // Each subheading stays a subheading at its own level, with its ID where only it has that one and the page has
    // none of its own by it: never one two elements share, or the layout's.
    expect(headings('/classic/')).toEqual([
      ['h3', 'Reception times', 'hours'],
      ['h4', 'Instrument collection', 'pickup'],
      ['h3', 'Morning', null],
      ['h4', 'Evening', null],
      ['h3', 'Main hall', null]
    ]);
    expect(headings('/blocks/')).toEqual([
      ['h3', 'Reception times', 'hours'],
      ['h4', 'Instrument collection', 'pickup']
    ]);
    const linksOf = (body: RichText) => body.flatMap((b) => ('spans' in b ? b.spans : [])).flatMap((x) => (x.link ? [x.link] : []));
    const classicPage = at(after, '/classic/')!;
    const blocksPage = at(after, '/blocks/')!;
    // Every link to a heading with an ID keeps its section, the H2s' as before and now the H3s' and H4s'.
    expect(linksOf(textOf('/'))).toEqual([
      ...ids.map((anchor) => ({ type: 'page', target: classicPage.id, anchor })),
      ...ids.map((anchor) => ({ type: 'page', target: blocksPage.id, anchor })),
      { type: 'page', target: classicPage.id },
      { type: 'page', target: classicPage.id }
    ]);
    // A target that is not there, or not one place, is still named.
    const home = plan.pages.find((p) => p.title === 'Accueil')!;
    expect(home.notes.filter((n) => n.includes('opens its page at the top'))).toEqual(
      ['twice', 'main'].map(
        (id) => `The link “/classic/#${id}” opens its page at the top: an imported page has no section “#${id}” to go to.`
      )
    );
    expect(sectionLinks(after)).toEqual([]);
    // The link follows its page when the page moves.
    const stored = linksOf(textOf('/'))[1];
    expect(resolveLink(stored, { state: after } as never)).toEqual({ href: '/classic/#hours' });
    const moved = applyOperations(after, [{ type: 'page.update', pageId: classicPage.id, route: '/guide/' }]).state;
    expect(resolveLink(stored, { state: moved } as never)).toEqual({ href: '/guide/#hours' });
  });

  it('gives a heading’s ID to Home’s section when the sections it replaces had it, and keeps it taken below those it keeps (#5967)', async () => {
    const before = site();
    const home = before.pages[before.site.homePageId];
    const s = applyOperations(before, [
      { type: 'node.setContent', owner: { kind: 'page', id: home.id }, nodeId: home.rootIds[0], field: 'anchor', value: 'places' }
    ]).state;
    const file = wxr([
      page(10, live('Accueil', 'accueil', 'https://old.example/'), '<h2 id="places">Places disponibles</h2><p>Deux places.</p>'),
      page(11, live('Inscriptions', 'inscriptions', 'https://old.example/inscriptions/'), '<p><a href="/?page_id=10#places">Book</a>.</p>')
    ]);
    const anchorOf = (state: ProjectState) => {
      const p = state.pages[home.id];
      return p.rootIds.flatMap((id) => {
        const n = p.nodes[id];
        return n.kind === 'instance' && state.components[n.definitionId].componentId === 'content.text' ? [n.anchor ?? null] : [];
      });
    };
    for (const [frontPage, anchor] of [
      ['replace', 'places'],
      ['home', null]
    ] as const) {
      const plan = selectPlan(planPostImport(s, await read(file, s), '2026-11-24', { frontPage }), 'skip');
      expect(plan.problems).toEqual([]);
      const after = applyOperations(s, planOperations(plan, new Map())).state;
      expect(anchorOf(after)).toEqual([anchor]);
      const link = plan.pages
        .find((p) => p.title === 'Inscriptions')!
        .sections.flatMap((b) => b.flatMap((x) => ('spans' in x ? x.spans : [])));
      expect(link[0].link).toEqual({ type: 'page', target: home.id, ...(anchor ? { anchor } : {}) });
    }
  });

  it('gives a heading’s ID to the section of a starter’s page the import takes the place of (#5967)', async () => {
    const s = site();
    const about = at(s, '/about/')!;
    const file = wxr([
      page(11, live('About us', 'about', 'https://old.example/about/'), '<h2 id="team">Our team</h2><p>Bakers.</p>'),
      page(12, live('Visit', 'visit', 'https://old.example/visit/'), '<p><a href="/about/#team">Meet us</a>.</p>')
    ]);
    const plan = selectPlan(
      planPostImport(s, await read(file, s), '2026-11-24', {
        replaceStarter: [`${importedPageId('https://old.example', '11')}>${about.id}`]
      }),
      'skip'
    );
    expect(plan.problems).toEqual([]);
    expect(plan.pages[0].pageId).toBe(about.id);
    const after = applyOperations(s, planOperations(plan, new Map())).state;
    const taken = after.pages[about.id];
    expect(taken.rootIds.flatMap((id) => (taken.nodes[id].anchor ? [taken.nodes[id].anchor] : []))).toEqual(['team']);
    const visit = plan.pages.find((p) => p.title === 'Visit')!;
    expect(
      visit.sections
        .flat()
        .flatMap((b) => ('spans' in b ? b.spans : []))
        .flatMap((x) => (x.link ? [x.link] : []))
    ).toEqual([{ type: 'page', target: about.id, anchor: 'team' }]);
  });

  it('links pages and posts each way: a page’s link to a post goes to the post’s entry, wherever the website is (#2278)', async () => {
    const s = site();
    const source = await read(
      wxr([
        item(
          1,
          {
            title: 'Spring menu',
            link: 'https://old.example/2020/spring-menu/',
            'wp:status': 'publish',
            'wp:post_date': '2020-03-01 00:00:00'
          },
          '<p><a href="https://old.example/?page_id=20">Visit</a> or <a href="/hours/">hours</a>.</p>'
        ),
        item(
          2,
          {
            title: 'Winter menu',
            link: 'https://old.example/2020/winter-menu/',
            'wp:status': 'draft',
            'wp:post_date': '2020-12-01 00:00:00'
          },
          '<p>Cold.</p>'
        ),
        page(
          20,
          live('Visit', 'visit', 'https://old.example/visit/'),
          '<p>See <a href="/?p=1&amp;utm_source=page">the spring menu</a>, <a href="https://old.example/2020/winter-menu/">the winter menu</a> and <a href="/?page_id=21#times">our hours</a>.</p>'
        ),
        page(
          21,
          { ...live('Hours', 'hours', 'https://old.example/hours/'), 'wp:status': 'draft' },
          '<p>Open daily. Back to <a href="https://old.example/visit/">visiting</a>.</p>'
        )
      ]),
      s
    );
    const { plan, after } = commit(s, source);
    const visit = at(after, '/visit/')!;
    const hours = at(after, '/hours/')!;
    const spring = Object.values(after.collections.posts.entries).find((e) => e.title === 'Spring menu')!;
    // The post's links to the pages, by ID and by address, go to them.
    expect(spring.body.flatMap((b) => ('spans' in b ? b.spans : [])).flatMap((x) => (x.link ? [x.link] : []))).toEqual([
      { type: 'page', target: visit.id },
      { type: 'page', target: hours.id }
    ]);
    expect(plan.posts[0].notes).toEqual([
      'It links to the page “Hours”, which arrives as a draft: publish that page, or change the link, before the website is exported.'
    ]);
    const winter = Object.values(after.collections.posts.entries).find((e) => e.title === 'Winter menu')!;
    const visitBody = (visit.nodes[visit.rootIds[1]] as unknown as { props: { body: RichText } }).props.body;
    // The page's links to the posts go to their entries, by ID and by address, a query going with one as a post's does.
    expect(visitBody.flatMap((b) => ('spans' in b ? b.spans : [])).flatMap((x) => (x.link ? [x.link] : []))).toEqual([
      { type: 'entry', target: spring.id, query: '?utm_source=page' },
      { type: 'entry', target: winter.id },
      { type: 'page', target: hours.id }
    ]);
    // The website sends them to the posts' pages, under the folder it is published in too, never to the old site.
    expect(resolveLink({ type: 'entry', target: spring.id, query: '?utm_source=page' }, { state: after } as never)).toEqual({
      href: '/blog/spring-menu/?utm_source=page'
    });
    const visitPlan = plan.pages.find((p) => p.title === 'Visit')!;
    expect(visitPlan.notes).toEqual([
      'The link “/?page_id=21#times” opens its page at the top: an imported page has no section “#times” to go to.',
      'It links to the page “Hours”, which arrives as a draft: publish that page, or change the link, before the website is exported.',
      'It links to “Winter menu”, which arrives as a draft: publish that post, or change the link, before the website is exported.'
    ]);
    // Nothing of the pages' links is left on the old site.
    expect(plan.oldSiteLinks).toEqual([]);
    // What each note warned of: the website can't be exported until Hours is published or the links change.
    expect(
      validateState(after)
        .filter((d) => d.severity === 'error')
        .map((d) => [d.code, d.owner])
    ).toEqual([
      ['LINK_TO_DRAFT', { kind: 'page', id: visit.id }],
      ['LINK_TO_DRAFT', { kind: 'page', id: visit.id }],
      ['LINK_TO_DRAFT', { kind: 'entry', id: spring.id }]
    ]);
  });

  it('links a page to the categories’ and tags’ archives on the website, by their old addresses and queries (#2278)', async () => {
    // Published under a folder of another host: nothing may lead back to the old site.
    const s = applyOperations(site(), [{ type: 'site.update', baseUrl: 'https://new.example/staging' }]).state;
    const terms =
      '<category domain="category" nicename="soil"><![CDATA[Soil]]></category><category domain="post_tag" nicename="nitrogen"><![CDATA[Nitrogen]]></category>';
    const channel =
      '<wp:category><wp:term_id>3</wp:term_id><wp:category_nicename>soil</wp:category_nicename><wp:cat_name><![CDATA[Soil]]></wp:cat_name></wp:category>';
    const source = await read(
      wxr(
        [
          item(
            1,
            {
              title: 'Soil notes',
              link: 'https://old.example/2020/soil-notes/',
              'wp:status': 'publish',
              'wp:post_date': '2020-03-01 00:00:00'
            },
            '<p>Notes.</p>'
          ) + terms,
          page(
            20,
            live('Visit', 'visit', 'https://old.example/visit/'),
            '<p><a href="/?cat=3">Soil</a>, <a href="https://old.example/tag/nitrogen/">nitrogen</a>, <a href="/?p=1">the notes</a>, <a href="/?cat=99">another</a>, <a href="/?cat=3&amp;paged=2">older soil</a> and <a href="https://partner.example/category/soil/">a partner</a>.</p>'
          )
        ],
        channel
      ),
      s
    );
    // The reader keeps the address as written: only the plan knows whether the website has the archive.
    expect(source.pages![0].body.flatMap((b) => ('spans' in b ? b.spans : [])).find((x) => x.text === 'Soil')!.link).toEqual({
      type: 'url',
      target: 'https://old.example/?cat=3'
    });
    const { plan, after } = commit(s, source);
    const visit = at(after, '/visit/')!;
    const notes = Object.values(after.collections.posts.entries)[0];
    const body = (visit.nodes[visit.rootIds[1]] as unknown as { props: { body: RichText } }).props.body;
    expect(body.flatMap((b) => ('spans' in b ? b.spans : [])).flatMap((x) => (x.link ? [[x.text, x.link]] : []))).toEqual([
      ['Soil', { type: 'collection', target: 'posts', term: { taxonomy: 'categories', id: 'soil' } }],
      ['nitrogen', { type: 'collection', target: 'posts', term: { taxonomy: 'tags', id: 'nitrogen' } }],
      ['the notes', { type: 'entry', target: notes.id }],
      // A category the export doesn't name, and a later page of an archive, stay the old site's.
      ['another', { type: 'url', target: 'https://old.example/?cat=99' }],
      ['older soil', { type: 'url', target: 'https://old.example/?cat=3&paged=2' }],
      // Another site's archive at the same path is that site's.
      ['a partner', { type: 'url', target: 'https://partner.example/category/soil/' }]
    ]);
    expect(
      resolveLink({ type: 'collection', target: 'posts', term: { taxonomy: 'tags', id: 'nitrogen' } }, { state: after } as never)
    ).toEqual({ href: '/blog/tag/nitrogen/' });
    expect(plan.oldSiteLinks.map((l) => l.url)).toEqual(['https://old.example/?cat=3&paged=2', 'https://old.example/?cat=99']);
    expect(validateState(after).filter((d) => d.severity === 'error')).toEqual([]);
  });

  it('links a later export’s page to the archive of a category an earlier import brought (#2278)', async () => {
    const s = site();
    const soil = '<category domain="category" nicename="soil"><![CDATA[Soil]]></category>';
    const first = commit(
      s,
      await read(
        wxr([
          item(
            1,
            {
              title: 'Soil notes',
              link: 'https://old.example/2020/soil-notes/',
              'wp:status': 'publish',
              'wp:post_date': '2020-03-01 00:00:00'
            },
            '<p>Notes.</p>'
          ) + soil
        ]),
        s
      )
    ).after;
    const { after } = commit(
      first,
      await read(
        wxr([
          page(
            20,
            live('Visit', 'visit', 'https://old.example/visit/'),
            '<p>See <a href="https://old.example/category/soil/">soil</a>.</p>'
          )
        ]),
        first
      )
    );
    const visit = at(after, '/visit/')!;
    const body = (visit.nodes[visit.rootIds[1]] as unknown as { props: { body: RichText } }).props.body;
    expect(body.flatMap((b) => ('spans' in b ? b.spans : [])).find((x) => x.link)!.link).toEqual({
      type: 'collection',
      target: 'posts',
      term: { taxonomy: 'categories', id: 'soil' }
    });
    // Another site's category of the same name is another category: its link stays that site's.
    const other = commit(
      first,
      await read(
        wxr(
          [
            page(
              30,
              live('Partners', 'partners', 'https://second.example/partners/'),
              '<p>See <a href="https://second.example/category/soil/">soil</a>.</p>'
            )
          ],
          '<wp:base_blog_url>https://second.example</wp:base_blog_url>'
        ),
        first
      )
    ).after;
    const partners = at(other, '/partners/')!;
    const theirs = (partners.nodes[partners.rootIds[1]] as unknown as { props: { body: RichText } }).props.body;
    expect(theirs.flatMap((b) => ('spans' in b ? b.spans : [])).find((x) => x.link)!.link).toEqual({
      type: 'url',
      target: 'https://second.example/category/soil/'
    });
  });

  it('numbers a post whose slug is a name Windows keeps for a device, so the website can be built there', async () => {
    const s = site();
    const con = item(
      1,
      {
        title: 'Con',
        'wp:post_name': 'con',
        link: 'https://old.example/con/',
        'wp:status': 'publish',
        'wp:post_date': '2020-01-01 00:00:00'
      },
      '<p>Hello.</p>'
    );
    const { after } = commit(s, await read(wxr([con]), s));
    expect(Object.values(after.collections.posts.entries).map((e) => e.slug)).toEqual(['con-2']);
  });

  it('says a page’s link to a post already here waits once updating makes that post a draft (#2278)', async () => {
    const s = site();
    const post = (status: string) =>
      item(
        1,
        {
          title: 'News',
          'wp:post_name': 'news',
          link: 'https://old.example/blog/news/',
          'wp:status': status,
          'wp:post_date': '2020-01-01 00:00:00'
        },
        '<p>Hello.</p>'
      );
    const first = commit(s, await read(wxr([post('publish')]), s)).after;
    expect(Object.values(first.collections.posts.entries)[0].slug).toBe('news');
    const plan = planPostImport(
      first,
      await read(
        wxr([
          post('private'),
          page(20, live('Visit', 'visit', 'https://old.example/visit/'), '<p>See <a href="/blog/news/">the news</a>.</p>')
        ]),
        first
      ),
      '2026-11-24'
    );
    const news = Object.values(first.collections.posts.entries)[0];
    // The page links to the post's entry, wherever the website is published, never the old site's address.
    expect(
      plan.pages[0].sections
        .flat()
        .flatMap((b) => ('spans' in b ? b.spans : []))
        .find((x) => x.link)!.link
    ).toEqual({ type: 'entry', target: news.id });
    expect(selectPlan(plan, 'skip').oldSiteLinks).toEqual([]);
    expect(selectPlan(plan, 'update').oldSiteLinks).toEqual([]);
    expect(plan.pages[0].notes).toEqual([
      'It links to “News”, which updating the posts already here makes a draft: publish that post, or change the link, before the website is exported.'
    ]);
    // A page already here, updated, is told so too.
    const both = commit(
      first,
      await read(wxr([post('publish'), page(20, live('Visit', 'visit', 'https://old.example/visit/'), '<p>Hello.</p>')]), first)
    ).after;
    const again = planPostImport(
      both,
      await read(
        wxr([
          post('private'),
          page(20, live('Visit', 'visit', 'https://old.example/visit/'), '<p>See <a href="/blog/news/">the news</a>.</p>')
        ]),
        both
      ),
      '2026-11-24'
    );
    expect(selectPlan(again, 'update').pages[0]).toMatchObject({
      existing: expect.anything(),
      notes: expect.arrayContaining([
        'It links to “News”, which updating the posts already here makes a draft: publish that post, or change the link, before the website is exported.'
      ])
    });
  });

  it('knows the pages of an export imported before, wherever they are now, and skipping them leaves them as they are', async () => {
    const s = site();
    const file = wxr([
      item(
        1,
        { title: 'News', link: 'https://old.example/2020/news/', 'wp:status': 'publish', 'wp:post_date': '2020-01-01 00:00:00' },
        '<p>See <a href="/membership/">membership</a>.</p>'
      ),
      page(20, live('Membership', 'membership', 'https://old.example/membership/'), '<p>Join.</p>')
    ]);
    const first = commit(s, await read(file, s)).after;
    const membership = at(first, '/membership/')!;
    // The author renames and moves it; a page of their own takes its old address.
    const moved = applyOperations(first, [
      { type: 'page.update', pageId: membership.id, title: 'Join us', route: '/join/' },
      { type: 'page.create', title: 'Members', route: '/membership/' }
    ] as EditOperation[]).state;
    const again = planPostImport(moved, await read(file, moved), '2026-11-24');
    expect(again.problems).toEqual([]);
    // As updating it would leave it, at its own address: the export's title and text.
    expect(again.pages.map((p) => [p.pageId, p.title, p.route, p.existing])).toEqual([
      [
        membership.id,
        'Membership',
        '/join/',
        {
          draft: false,
          textNodes: ['n_wptext1'],
          newTextNodes: [],
          textIndex: 2,
          galleries: [],
          textGaps: [0],
          rootIds: [moved.pages[membership.id].rootIds[0], 'n_wptext1'],
          // Renamed here: updating would put the export's title back (#6213).
          differs: ['title'],
          compare: { fields: [{ label: 'Title', here: 'Join us', incoming: 'Membership' }], runs: [] }
        }
      ]
    ]);
    const preview = postImportPreview('r', again);
    // Updating it would keep its WordPress address working (#2276), but the author's page has it now.
    expect(preview.pages).toEqual([
      {
        title: 'Membership',
        from: 'Membership',
        route: '/join/',
        draft: false,
        draftHere: false,
        oldPath: '/membership/',
        lostAddress: '/membership/',
        existing: true,
        key: membership.id,
        differs: ['title'],
        compare: { fields: [{ label: 'Title', here: 'Join us', incoming: 'Membership' }], runs: [] },
        notes: ['Its old address (/membership/) can’t keep working, because it is the address of the page “Members”.']
      }
    ]);
    expect(preview.pageAddresses).toEqual({ kept: 0, pending: 0, lost: 0 });
    // A later export without the page: a new post's link to it by its ID still goes to it, where it now is.
    const later = wxr([
      item(
        2,
        { title: 'Later', link: 'https://old.example/2020/later/', 'wp:status': 'publish', 'wp:post_date': '2020-02-01 00:00:00' },
        '<p>See <a href="/?page_id=20">membership</a>.</p>'
      )
    ]);
    const laterPlan = planPostImport(moved, await read(later, moved), '2026-11-24');
    expect(
      laterPlan.posts
        .find((p) => p.title === 'Later')!
        .body.flatMap((b) => ('spans' in b ? b.spans : []))
        .find((x) => x.link)!.link
    ).toEqual({ type: 'page', target: membership.id });
    expect(
      planOperations(selectPlan(again, 'skip'), new Map()).filter((op) => op.type.startsWith('page.') || op.type === 'node.insert')
    ).toEqual([]);
    // Undone, the page comes in again, as new.
    expect(planPostImport(s, await read(file, s), '2026-11-24').pages[0].existing).toBeUndefined();
  });

  it('imports an export of pages alone where the blog’s address is taken, and says when an export has neither', async () => {
    const s = site();
    s.pages[s.site.homePageId] = { ...s.pages[s.site.homePageId] };
    const blog = applyOperations(s, [{ type: 'page.create', title: 'Blog', route: '/blog/' }] as EditOperation[]).state;
    const { plan, after } = commit(
      blog,
      await read(wxr([page(10, live('Contact', 'contact-us', 'https://old.example/contact-us/'), '<p>Call us.</p>')]), blog)
    );
    expect(plan.posts).toEqual([]);
    expect(at(after, '/contact-us/')!.title).toBe('Contact');
    expect(Object.keys(after.collections)).toEqual(Object.keys(blog.collections));
    expect(planPostImport(blog, await read(wxr([]), blog), '2026-11-24').problems).toEqual(['export.xml has no posts or pages to import.']);
    // With no posts, the blog's address is no one's: a page may have it.
    const free = commit(
      site(),
      await read(wxr([page(11, live('Blog', 'blog', 'https://old.example/blog/'), '<p>Our notes.</p>')]), site())
    );
    expect([free.plan.pages[0].route, free.after.collections]).toEqual(['/blog/', site().collections]);
  });

  it('brings an export’s pages alone into a project whose Posts can’t take posts, and says so when it has posts too', async () => {
    const s = applyOperations(site(), [{ type: 'collection.create', collectionId: 'posts' }] as EditOperation[]).state;
    s.collections.posts.settings.hasBody = false;
    const pagesOnly = await read(wxr([page(10, live('Contact', 'contact-us', 'https://old.example/contact-us/'), '<p>Call us.</p>')]), s);
    const { after } = commit(s, pagesOnly);
    expect(at(after, '/contact-us/')!.title).toBe('Contact');
    expect(after.collections.posts.settings).toEqual(s.collections.posts.settings);
    const withPost = await read(
      wxr([item(1, published), page(10, live('Contact', 'contact-us', 'https://old.example/contact-us/'), '<p>Call us.</p>')]),
      s
    );
    expect(planPostImport(s, withPost, '2026-11-24').problems).toEqual([
      'Entries of the Posts collection have no text of their own, so the posts’ text would have nowhere to go. Turn on entry text in its settings, then import again.'
    ]);
  });

  it('never takes a post that has no old address for Home, nor gives a page’s link to it the site’s own address', async () => {
    const s = site();
    const source = await read(
      wxr([
        item(
          7,
          { title: 'Menu', link: '', 'wp:status': 'publish', 'wp:post_date': '2020-01-01 00:00:00' },
          '<p>Back <a href="https://old.example/">home</a>.</p>'
        ),
        page(20, live('Visit', 'visit', 'https://old.example/visit/'), '<p>See <a href="/?p=7">the menu</a>.</p>')
      ]),
      s
    );
    expect(source.posts[0].body.flatMap((b) => ('spans' in b ? b.spans : [])).find((x) => x.link)!.link).toEqual({
      type: 'page',
      target: s.site.homePageId
    });
    expect(source.pages![0].body.flatMap((b) => ('spans' in b ? b.spans : [])).find((x) => x.link)!.link).toEqual({
      type: 'entry',
      target: 'post:wp:7'
    });
  });

  it('keeps a long page’s text in sections that each hold it, says what a page’s text can’t keep, and cuts what is past them', async () => {
    const s = site();
    const para = (i: number) => `<p>${`Paragraph ${i} `.padEnd(1990, 'x')}</p>`;
    const long = Array.from({ length: 25 }, (_, i) => para(i)).join('');
    const huge = Array.from({ length: 90 }, (_, i) => para(i)).join('');
    const extras =
      '<p>Intro.</p><figure><img src="https://old.example/wp-content/uploads/a.jpg" alt="A"></figure><table><tr><td>Mon</td><td>9–5</td></tr></table><pre>code</pre><hr><ul><li>One<ul><li>Two</li></ul></li></ul>';
    const source = await read(
      wxr([
        page(10, live('Long', 'long', 'https://old.example/long/'), long),
        page(11, live('Huge', 'huge', 'https://old.example/huge/'), huge),
        page(12, live('Mixed', 'mixed', 'https://old.example/mixed/'), extras)
      ]),
      s
    );
    const { plan, after } = commit(s, source);
    const [longPage, hugePage, mixed] = plan.pages;
    expect(longPage.sections.map((b) => b.length)).toEqual([10, 10, 5]);
    expect([longPage.draft, longPage.notes]).toEqual([false, []]);
    expect(sectionsOf(after, '/long/').map((x) => x[0])).toEqual(['intro.page', 'content.text', 'content.text', 'content.text']);
    expect(hugePage.sections.length).toBe(8);
    expect([hugePage.draft, hugePage.draftReason]).toEqual([true, 'its text was longer than a page holds, so it was cut']);
    expect(hugePage.notes).toEqual(['Its text was longer than a page holds, so it ends after 80 of its 90 paragraphs.']);
    expect(mixed.notes).toEqual([
      'A picture it shows was not found in the chosen folder, so it was left out.',
      'Its table became lines of text, one a row: a page’s text holds no tables.',
      'Its block of code became ordinary text.',
      'Lists inside its lists became items of the lists around them.',
      'Its dividing line was left out: a page’s text holds none.'
    ]);
    expect(sectionsOf(after, '/mixed/')[1]).toEqual(['content.text', '', ['Intro.', 'Mon · 9–5', 'code', 'One | Two']]);
    // A picture not in the chosen folder is never imported into the library.
    expect(plan.media).toEqual([]);
  });

  it('holds the addresses an export delivered for a page an undo took away, which come back with it, unless the blog has one now', async () => {
    const s = site();
    const guide = importedPageId('https://old.example', '20');
    const blog = importedPageId('https://old.example', '21');
    const dropped = importedPageId('https://old.example', '22');
    // As an undo leaves it: the pages gone, the addresses the last export delivered for them still recorded; one the
    // author let go of stays gone.
    s.published = { pages: { '/2021/guide/': guide, '/blog/': blog, '/legacy/': dropped }, entries: {} };
    s.site.droppedAddresses = [{ from: '/legacy/', pageId: dropped }];
    const source = await read(
      wxr([
        item(
          1,
          { title: 'Guide notes', link: 'https://old.example/2021/guide/', 'wp:status': 'publish', 'wp:post_date': '2021-01-01 00:00:00' },
          '<p>Notes.</p>'
        ),
        page(20, live('Guide', 'guides', 'https://old.example/guides/'), '<p>The guide.</p>'),
        page(21, live('Blog', 'blog', 'https://old.example/blog/'), '<p>News.</p>'),
        page(22, live('Legacy', 'legacy-page', 'https://old.example/legacy-page/'), '<p>Old.</p>'),
        item(
          2,
          { title: 'Legacy notes', link: 'https://old.example/legacy/', 'wp:status': 'publish', 'wp:post_date': '2021-01-02 00:00:00' },
          '<p>Notes.</p>'
        )
      ]),
      s
    );
    const { plan, after } = commit(s, source);
    expect(plan.posts[0].notes).toContain(
      'Its old address (/2021/guide/) can’t keep working, because it is already the old address of “Guide”.'
    );
    expect(plan.posts[1].redirectFrom).toBe('/legacy/');
    expect(plan.pages.map((p) => [p.title, p.route, p.redirectFrom ?? null, p.lostAddress ?? null])).toEqual([
      ['Guide', '/guides/', null, null],
      ['Blog', '/blog-2/', null, '/blog/'],
      ['Legacy', '/legacy-page/', null, null]
    ]);
    expect(plan.pages[1].notes).toEqual([
      'Its old address (/blog/) can’t keep working, because it is the address of the Posts collection.'
    ]);
    // The website sends the guide's old address on to it again, and none to the blog's page.
    expect(redirectRecords(after).filter((r) => r.pageId)).toEqual([{ from: '/2021/guide/', pageId: guide }]);
  });

  it('parts a paragraph longer than a section holds and says so, keeps a deep old address off folder names some computers refuse, and warns of a link to a draft page', async () => {
    const s = applyOperations(site(), [{ type: 'page.create', title: 'Plans', route: '/plans/', draft: true }] as EditOperation[]).state;
    const words = Array.from({ length: 2500 }, (_, i) => `word${String(i).padStart(4, '0')}`).join(' ');
    const source = await read(
      wxr([
        item(
          1,
          { title: 'News', link: 'https://old.example/2020/news/', 'wp:status': 'publish', 'wp:post_date': '2020-01-01 00:00:00' },
          '<p>See <a href="/plans/">our plans</a>.</p>'
        ),
        page(10, live('Essay', 'essay', 'https://old.example/essay/'), `<p>${words}</p>`),
        page(11, live('Support', 'support', 'https://old.example/archive/2024/aux/venues/support/'), '<p>Help.</p>'),
        // Nor a page's own address: it goes beside it, numbered.
        page(12, live('Aux', 'aux', 'https://old.example/help/aux/'), '<p>The aux room.</p>')
      ]),
      s
    );
    const { plan } = commit(s, source);
    const [essay, support, aux] = plan.pages;
    expect([aux.route, aux.lostAddress, aux.notes]).toEqual([
      '/help/aux-2/',
      '/help/aux/',
      ['Its old address (/help/aux/) can’t keep working, because “aux” can’t be the name of a folder on every computer.']
    ]);
    expect([essay.draft, essay.sections.map((x) => x.length)]).toEqual([false, [1, 1]]);
    expect(
      essay.sections
        .flat()
        .map((b) => ('spans' in b ? b.spans.map((x) => x.text).join('') : ''))
        .join(' ')
    ).toBe(words);
    expect(essay.notes).toEqual(['A paragraph or list longer than a text section holds was parted in two or more: check where.']);
    expect([support.route, support.lostAddress]).toEqual(['/support/', '/archive/2024/aux/venues/support/']);
    expect(support.notes).toEqual([
      'Its old address (/archive/2024/aux/venues/support/) can’t keep working, because “aux” can’t be the name of a folder on every computer.'
    ]);
    expect(plan.posts[0].notes).toEqual([
      'It links to the page “Plans”, which is a draft: publish that page, or change the link, before the website is exported.'
    ]);
  });

  it('parts a list or paragraph longer than a section holds, keeps a heading with its text, and counts sections by their blocks too', async () => {
    const s = site();
    const items = Array.from({ length: 201 }, (_, i) => `<li>${`Programme ${i} `.padEnd(100, 'x')}</li>`).join('');
    const many =
      Array.from({ length: 499 }, (_, i) => `<p>Line ${i}</p>`).join('') + '<h3>Last part</h3><p>After the heading.</p><hr><p>End.</p>';
    const source = await read(
      wxr([
        page(10, live('Archive', 'archive', 'https://old.example/archive/'), `<ul>${items}</ul><p>Contact us for more.</p>`),
        page(11, live('Many', 'many', 'https://old.example/many/'), many)
      ]),
      s
    );
    const { plan, after } = commit(s, source);
    const [archive, manyPage] = plan.pages;
    // The list goes on in a second section, the paragraph after it with it: nothing is cut.
    expect([archive.draft, archive.sections.map((x) => x.map((b) => (isListBlockLike(b) ? b.items.length : b.type)))]).toEqual([
      false,
      [[200], [1, 'p']]
    ]);
    expect(sectionsOf(after, '/archive/').length).toBe(3);
    // 499 lines and a heading fill a section's 500 blocks: the heading goes on with the text under it.
    expect(manyPage.sections.map((x) => x.length)).toEqual([499, 3]);
    expect(manyPage.sections[1][0]).toMatchObject({ type: 'h3', spans: [{ text: 'Last part' }] });
    expect(manyPage.notes).toEqual(['Its dividing line was left out: a page’s text holds none.']);
  });

  describe('a page’s pictures (#2230)', () => {
    const attachment = (id: number, url: string, extra = '') =>
      `<wp:post_id>${id}</wp:post_id><wp:post_type>attachment</wp:post_type><wp:attachment_url><![CDATA[${url}]]></wp:attachment_url>${extra}`;
    const upload = (f: string) => `https://old.example/wp-content/uploads/2020/01/${f}`;
    /** `file` with each of `files` in the uploads folder beside it. */
    const withUploads = (file: string, files: string[]) => {
      mkdirSync(join(file, '..', 'wp-content/uploads/2020/01'), { recursive: true });
      for (const f of files) writeFileSync(join(file, '..', 'wp-content/uploads/2020/01', f), `picture ${f}`);
      return file;
    };
    const pageAt = (state: ProjectState, route: string) => {
      const p = at(state, route)!;
      return p.rootIds
        .map((id) => p.nodes[id])
        .flatMap((n) =>
          n.kind === 'instance'
            ? [{ componentId: state.components[n.definitionId].componentId, props: n.props as Record<string, unknown> }]
            : []
        );
    };
    const assetOf = (state: ProjectState, name: string) => Object.values(state.assets.assets).find((a) => a.name.endsWith(name))?.id;

    it('places the pictures found in the chosen folder between the page’s text, each run in a gallery with their descriptions and captions', async () => {
      const s = site();
      const many = Array.from({ length: 25 }, (_, i) => `p${i}.jpg`);
      const body = `<p>Intro.</p><figure><img src="${upload('a.jpg')}" alt="Shop front"><figcaption>Our shop</figcaption></figure><img src="${upload('b.jpg')}" alt="Oven"><p>Middle.</p><img src="${upload('gone.jpg')}" alt="Gone"><p>End.</p>`;
      const file = withUploads(
        wxr([
          page(10, live('Visit', 'visit', 'https://old.example/visit/'), body),
          page(11, live('Work', 'work', 'https://old.example/work/'), many.map((f) => `<img src="${upload(f)}" alt="${f}">`).join(''))
        ]),
        ['a.jpg', 'b.jpg', ...many]
      );
      const { plan, after } = commit(s, await read(file, s));
      const [visit, work] = plan.pages;
      // The text, the two pictures one after another in one gallery, then the rest of the text: a picture not found
      // leaves the text around it together.
      expect(visit.sections.map((x) => text(x))).toEqual([['Intro.'], ['[m1]', '[m2]'], ['Middle.', 'End.']]);
      expect([visit.draft, visit.notes]).toEqual([false, ['A picture it shows was not found in the chosen folder, so it was left out.']]);
      // Offered for downloading from the old site, as a post's is (#2131).
      expect(plan.missing).toEqual([
        {
          post: 'Visit',
          key: 'wp:10',
          picture: `url:${upload('gone.jpg')}`,
          ref: upload('gone.jpg'),
          problem: NOT_IN_FOLDER,
          notFound: true,
          download: upload('gone.jpg')
        }
      ]);
      const sections = pageAt(after, '/visit/');
      expect(sections.map((x) => x.componentId)).toEqual(['intro.page', 'content.text', 'media.gallery', 'content.text']);
      // The gallery shows no words of its own, as the text sections don't.
      expect([sections[2].props.eyebrow, sections[2].props.heading, sections[2].props.lead]).toEqual(['', '', '']);
      expect(sections[2].props.images).toMatchObject([
        { image: { assetId: assetOf(after, 'm1'), alt: 'Shop front' }, caption: 'Our shop' },
        { image: { assetId: assetOf(after, 'm2'), alt: 'Oven' }, caption: '' }
      ]);
      // More pictures than a gallery holds: shared out evenly between as few as hold them.
      expect(work.sections.map((x) => x.length)).toEqual([13, 12]);
      expect(pageAt(after, '/work/').map((x) => [x.componentId, Array.isArray(x.props.images) ? x.props.images.length : null])).toEqual([
        ['intro.page', null],
        ['media.gallery', 13],
        ['media.gallery', 12]
      ]);
      expect(plan.media.length).toBe(27);
      expect(postImportPreview('r', plan).pictures).toBe(27);
      expect(validateState(after).filter((d) => d.severity === 'error')).toEqual([]);
    });

    it('shares a page with its SEO plugin’s picture, else its featured picture, and says which it could not find', async () => {
      const s = site();
      const file = withUploads(
        wxr([
          attachment(500, upload('og.jpg')),
          attachment(501, upload('featured.jpg')),
          attachment(502, upload('lost.jpg')),
          // Yoast's picture by its attachment, before the featured picture.
          page(10, live('Yoast', 'yoast', 'https://old.example/yoast/'), '<p>A.</p>') +
            meta('_yoast_wpseo_opengraph-image-id', '500') +
            meta('_thumbnail_id', '501'),
          // Rank Math's address, not in the chosen folder: the featured picture instead, and said.
          page(11, live('Rank', 'rank', 'https://old.example/rank/'), '<p>B.</p>') +
            meta('rank_math_facebook_image', upload('away.jpg')) +
            meta('_thumbnail_id', '501'),
          // SEOPress's address alone.
          page(12, live('Press', 'press', 'https://old.example/press/'), '<p>C.</p>') + meta('_seopress_social_fb_img', upload('og.jpg')),
          // A featured picture the export does not list.
          page(13, live('Unlisted', 'unlisted', 'https://old.example/unlisted/'), '<p>D.</p>') + meta('_thumbnail_id', '999'),
          // One listed but not found, and nothing to share instead.
          page(14, live('Lost', 'lost', 'https://old.example/lost/'), '<p>E.</p>') + meta('_thumbnail_id', '502'),
          // Yoast's attachment not in the folder, but the size of it Yoast kept the address of is.
          page(15, live('Sized', 'sized', 'https://old.example/sized/'), '<p>F.</p>') +
            meta('_yoast_wpseo_opengraph-image-id', '502') +
            meta('_yoast_wpseo_opengraph-image', upload('sized-300x200.jpg'))
        ]),
        ['og.jpg', 'featured.jpg', 'sized-300x200.jpg']
      );
      const { plan, after } = commit(s, await read(file, s));
      const shared = (route: string) => at(after, route)!.seo.socialImage ?? null;
      expect([shared('/yoast/'), shared('/rank/'), shared('/press/'), shared('/unlisted/'), shared('/lost/'), shared('/sized/')]).toEqual([
        assetOf(after, 'm1'),
        assetOf(after, 'm2'),
        assetOf(after, 'm1'),
        null,
        null,
        assetOf(after, plan.pages[5].socialImage!)
      ]);
      expect(plan.media.find((m) => m.key === plan.pages[5].socialImage)?.ref).toBe(upload('sized-300x200.jpg'));
      const notes = Object.fromEntries(plan.pages.map((p) => [p.title, p.notes]));
      expect(notes).toEqual({
        Yoast: [],
        Rank: [
          `Its sharing picture (${upload('away.jpg')}) was left out: ${NOT_IN_FOLDER}. It is shared with ${upload('featured.jpg')} instead.`
        ],
        Press: [],
        Unlisted: [
          'Its sharing picture was left out: the export does not include it. Export All content to bring pictures’ details along.'
        ],
        Lost: [`Its sharing picture (${upload('lost.jpg')}) was left out: ${NOT_IN_FOLDER}.`],
        Sized: [
          `Its sharing picture (${upload('lost.jpg')}) was left out: ${NOT_IN_FOLDER}. It is shared with ${upload('sized-300x200.jpg')} instead.`
        ]
      });
      expect(plan.missing.map((m) => [m.post, m.ref])).toEqual([
        ['Rank', upload('away.jpg')],
        ['Lost', upload('lost.jpg')],
        ['Sized', upload('lost.jpg')]
      ]);
      // Three files, each imported once.
      expect(postImportPreview('r', plan).pictures).toBe(3);
      expect(validateState(after).filter((d) => d.severity === 'error')).toEqual([]);
    });

    it('shares a post with its SEO plugin’s picture, and says which it could not find (#3645)', async () => {
      const s = site();
      const post = (id: number, title: string) =>
        item(
          id,
          {
            title,
            'wp:post_name': title.toLowerCase(),
            link: `https://old.example/2020/${title.toLowerCase()}/`,
            'wp:status': 'publish',
            'wp:post_date': '2020-01-01 00:00:00'
          },
          '<p>A.</p>'
        );
      const file = withUploads(
        wxr([
          attachment(500, upload('og.jpg')),
          attachment(501, upload('featured.jpg')),
          // Rank Math's picture and no featured picture.
          post(1, 'Rank') + meta('rank_math_facebook_image_id', '500') + meta('rank_math_facebook_image', upload('og.jpg')),
          // One not in the chosen folder: shared with the featured picture, as a post with none of its own is.
          post(2, 'Away') + meta('_yoast_wpseo_opengraph-image', upload('away.jpg')) + meta('_thumbnail_id', '501'),
          post(3, 'Unlisted') + meta('_seopress_social_fb_img_attachment_id', '999'),
          // A featured picture alone is never copied into the post's own sharing picture.
          post(4, 'Plain') + meta('_thumbnail_id', '501')
        ]),
        ['og.jpg', 'featured.jpg']
      );
      const { plan, after } = commit(s, await read(file, s));
      const og = Object.values(after.assets.assets).find((a) => a.name === plan.posts[0].socialImage)?.id;
      expect(og).toBeDefined();
      const entries = Object.values(after.collections).flatMap((c) => Object.values(c.entries));
      const shared = (title: string) => entries.find((e) => e.title === title)!.seo?.socialImage ?? null;
      expect(['Rank', 'Away', 'Unlisted', 'Plain'].map(shared)).toEqual([og, null, null, null]);
      expect(plan.posts.map((p) => p.notes)).toEqual([
        [],
        [`Its sharing picture (${upload('away.jpg')}) was left out: ${NOT_IN_FOLDER}.`],
        ['Its sharing picture was left out: the export does not include it. Export All content to bring pictures’ details along.'],
        []
      ]);
      expect(plan.missing.map((m) => [m.post, m.ref])).toEqual([['Away', upload('away.jpg')]]);
      expect(postImportPreview('r', plan).pictures).toBe(2);
      expect(postImportPreview('r', plan).posts.map((p) => p.pictures)).toEqual([1, 1, 0, 1]);
      expect(validateState(after).filter((d) => d.severity === 'error')).toEqual([]);
    });

    it('replaces a post’s sharing picture on an update only with one it brings (#3645)', async () => {
      const s = site();
      const post = item(
        1,
        {
          title: 'News',
          'wp:post_name': 'news',
          link: 'https://old.example/2020/news/',
          'wp:status': 'publish',
          'wp:post_date': '2020-01-01 00:00:00'
        },
        '<p>Hello.</p>'
      );
      const shares = (f: string) => post + meta('rank_math_facebook_image', upload(f)) + meta('_thumbnail_id', '501');
      const exported = async (state: ProjectState, f: string, files: string[]) =>
        read(withUploads(wxr([attachment(501, upload('featured.jpg')), shares(f)]), ['featured.jpg', ...files]), state);
      const entry = (state: ProjectState) =>
        Object.values(state.collections)
          .flatMap((c) => Object.values(c.entries))
          .find((e) => e.title === 'News')!;
      const named = (state: ProjectState, id: string | undefined) => (id ? state.assets.assets[id].name : null);
      const first = commit(s, await exported(s, 'og.jpg', ['og.jpg']));
      const original = entry(first.after).seo!.socialImage!;
      expect(original).not.toBe(entry(first.after).featuredImage);

      const changed = await exported(first.after, 'new.jpg', ['new.jpg']);
      const skipped = commit(first.after, structuredClone(changed), 'skip');
      expect(skipped.plan.media).toEqual([]);
      const updated = commit(first.after, structuredClone(changed), 'update');
      expect(named(updated.after, entry(updated.after).seo!.socialImage)).toBe(updated.plan.posts[0].socialImage);

      // One the library refuses has no asset ID, and the post keeps its own.
      const refused = planOperations(updated.plan, new Map(), []).find((op) => op.type === 'entry.update')!;
      expect('socialImage' in refused).toBe(false);

      const lost = commit(first.after, await exported(first.after, 'gone.jpg', []), 'update');
      expect(entry(lost.after).seo!.socialImage).toBe(original);
      expect(lost.plan.missing.map((m) => m.ref)).toEqual([upload('gone.jpg')]);
    });

    it('names a picture a post both features and is shared with once among the missing, and keeps an unread post’s (#3645)', async () => {
      const s = site();
      const post = (id: number, title: string, body: string) =>
        item(
          id,
          {
            title,
            'wp:post_name': title.toLowerCase(),
            link: `https://old.example/2020/${title.toLowerCase()}/`,
            'wp:status': 'publish',
            'wp:post_date': '2020-01-01 00:00:00'
          },
          body
        );
      const file = withUploads(
        wxr([
          attachment(500, upload('og.jpg')),
          attachment(502, upload('lost.jpg')),
          post(1, 'Same', '<p>A.</p>') + meta('_thumbnail_id', '502') + meta('_yoast_wpseo_opengraph-image-id', '502'),
          post(2, 'Broken', '') + meta('panels_data', 'a:1:{s:7:"widgets";') + meta('_yoast_wpseo_opengraph-image-id', '500')
        ]),
        ['og.jpg']
      );
      const source = await read(file, s);
      expect([source.posts[1].unread, source.posts[1].socialImages?.length]).toEqual([true, 1]);
      const { plan } = commit(s, source);
      expect(plan.posts[1].socialImage).toBeDefined();
      expect(plan.missing.map((m) => [m.post, m.ref])).toEqual([['Same', upload('lost.jpg')]]);

      // A post already here that can't be read this time is left as it is, so its picture is neither wanted nor missed.
      const readable = commit(s, await read(withUploads(wxr([post(3, 'Later', '<p>C.</p>')]), []), s)).after;
      const broken =
        post(3, 'Later', '') + meta('panels_data', 'a:1:{s:7:"widgets";') + meta('_yoast_wpseo_opengraph-image', upload('gone.jpg'));
      const again = planPostImport(readable, await read(withUploads(wxr([broken]), []), readable), '2026-11-24');
      expect([again.posts[0].existing?.unread, again.posts[0].socialImage, again.missing]).toEqual([true, undefined, []]);
    });

    it('brings the pages’ pictures however the posts already here go', async () => {
      const s = site();
      const post = item(
        1,
        {
          title: 'News',
          'wp:post_name': 'news',
          link: 'https://old.example/2020/news/',
          'wp:status': 'publish',
          'wp:post_date': '2020-01-01 00:00:00'
        },
        `<p>Hello.</p><img src="${upload('b.jpg')}" alt="B">`
      );
      const first = commit(s, await read(withUploads(wxr([post]), ['b.jpg']), s)).after;
      const file = withUploads(
        wxr([
          post,
          page(
            10,
            live('Visit', 'visit', 'https://old.example/visit/'),
            `<p>Hi.</p><img src="${upload('a.jpg')}" alt="A"><img src="${upload('gone.jpg')}" alt="Gone">`
          )
        ]),
        ['a.jpg', 'b.jpg']
      );
      const source = await read(file, first);
      // Skipping the post already here leaves its picture out; the page's comes either way.
      for (const [existing, brought] of [
        ['skip', [upload('a.jpg')]],
        ['update', [upload('b.jpg'), upload('a.jpg')]]
      ] as const) {
        const { plan, after } = commit(first, structuredClone(source), existing);
        expect([plan.media.map((m) => m.ref).sort(), plan.missing.map((m) => m.ref)]).toEqual([[...brought].sort(), [upload('gone.jpg')]]);
        expect(pageAt(after, '/visit/').map((x) => x.componentId)).toEqual(['intro.page', 'content.text', 'media.gallery']);
      }
    });

    it('keeps where a page’s pictures went when clicked, and says a post’s picture is no link now (#5976)', async () => {
      const s = site();
      const img = (f: string, href: string) => `<a href="${href}"><img src="${upload(f)}" alt="${href}"></a>`;
      const file = withUploads(
        wxr([
          item(1, { ...live('Nitrate', 'nitrate', 'https://old.example/nitrate/'), 'wp:post_date': '2020-01-02 00:00:00' }, '<p>Soil.</p>'),
          item(
            2,
            { ...live('Kiln', 'kiln', 'https://old.example/kiln/'), 'wp:post_date': '2020-01-03 00:00:00' },
            `<p>Hot.</p>${img('a.jpg', 'https://old.example/nitrate/')}${img('a.jpg', 'https://old.example/shop/')}${img('a.jpg', upload('a.jpg'))}`
          ),
          page(
            10,
            live('Visit', 'visit', 'https://old.example/visit/'),
            `<p>Hi.</p>${img('a.jpg', 'https://old.example/nitrate/')}${img('a.jpg', '/shop/?p=99')}${img('a.jpg', upload('a.jpg'))}${img('a.jpg', 'https://old.example/elsewhere/')}`
          )
        ]),
        ['a.jpg']
      );
      const { plan, after } = commit(s, await read(file, s));
      const nitrate = Object.values(after.collections.posts.entries).find((e) => e.title === 'Nitrate')!;
      const images = pageAt(after, '/visit/').find((x) => x.componentId === 'media.gallery')!.props.images as Array<
        Record<string, unknown>
      >;
      expect(images.map((i) => [i.action, i.link])).toEqual([
        ['link', { type: 'entry', target: nitrate.id }],
        ['link', { type: 'url', target: 'https://old.example/shop/?p=99' }],
        // Its own file: opened full size, as it was.
        ['image', { type: 'none', target: '' }],
        ['link', { type: 'url', target: 'https://old.example/elsewhere/' }]
      ]);
      // The review lists the old site's addresses pictures go to with those words do.
      expect(plan.oldSiteLinks.map((l) => l.url)).toContain('https://old.example/elsewhere/');
      const kiln = plan.posts.find((p) => p.title === 'Kiln')!;
      expect(kiln.notes).toContain('2 pictures in its text were links, and are pictures alone now: a post’s pictures hold no links.');
      expect(kiln.body.filter((b) => b.type === 'image')).toHaveLength(3);
      expect(JSON.stringify(kiln.body)).not.toContain('"link"');
    });

    it('updates a page already here with its text alone, around the galleries it has', async () => {
      const s = site();
      const visit = (body: string) => withUploads(wxr([page(10, live('Visit', 'visit', 'https://old.example/visit/'), body)]), ['a.jpg']);
      const first = commit(s, await read(visit(`<p>Hi.</p><img src="${upload('a.jpg')}" alt="A"><p>Bye.</p>`), s)).after;
      const made = pageAt(first, '/visit/');
      expect(made.map((x) => x.componentId)).toEqual(['intro.page', 'content.text', 'media.gallery', 'content.text']);
      const { plan, after } = commit(
        first,
        await read(visit(`<p>Hello.</p><img src="${upload('a.jpg')}" alt="A"><p>Later.</p>`), first),
        'update'
      );
      expect([plan.pages[0].sections.map((x) => text(x)), plan.pages[0].notes, plan.media]).toEqual([
        [['Hello.'], ['Later.']],
        ['A picture in its text was left out: updating a page already here changes only its text.'],
        []
      ]);
      const updated = pageAt(after, '/visit/');
      expect(updated.map((x) => [x.componentId, Array.isArray(x.props.body) ? text(x.props.body as RichText) : null])).toEqual([
        ['intro.page', null],
        ['content.text', ['Hello.']],
        ['media.gallery', null],
        ['content.text', ['Later.']]
      ]);
      // The gallery is the one the first import made.
      expect(updated[2].props.images).toEqual(made[2].props.images);
    });

    it('keeps the text of an updated page between the galleries the import made, wherever its text grows or shrinks', async () => {
      const s = site();
      const visit = (body: string) => withUploads(wxr([page(10, live('Visit', 'visit', 'https://old.example/visit/'), body)]), ['a.jpg']);
      const img = `<img src="${upload('a.jpg')}" alt="A">`;
      const layout = (state: ProjectState) =>
        pageAt(state, '/visit/').map((x) =>
          x.componentId === 'media.gallery'
            ? 'gallery'
            : Array.isArray(x.props.body)
              ? text(x.props.body as RichText).join(' ')
              : x.componentId
        );
      // Its first text gone: the text after the gallery stays after it.
      const first = commit(s, await read(visit(`<p>A.</p>${img}<p>B.</p>`), s)).after;
      expect(layout(commit(first, await read(visit(`${img}<p>B2.</p>`), first), 'update').after)).toEqual(['intro.page', 'gallery', 'B2.']);
      // Text new before a gallery the page starts with goes before it.
      const leading = commit(s, await read(visit(`${img}<p>B.</p>`), s)).after;
      expect(layout(leading)).toEqual(['intro.page', 'gallery', 'B.']);
      expect(layout(commit(leading, await read(visit(`<p>A.</p>${img}<p>B2.</p>`), leading), 'update').after)).toEqual([
        'intro.page',
        'A.',
        'gallery',
        'B2.'
      ]);
      // A picture the first import could not find made no gallery, and parts nothing: its text stays in one section.
      const gone = `<img src="${upload('gone.jpg')}" alt="Gone">`;
      const missing = commit(s, await read(visit(`<p>A.</p>${gone}<p>B.</p>`), s)).after;
      expect(layout(missing)).toEqual(['intro.page', 'A. B.']);
      const again = commit(missing, await read(visit(`<p>A2.</p>${gone}<p>B2.</p>`), missing), 'update');
      expect([layout(again.after), again.plan.pages[0].sections.length]).toEqual([['intro.page', 'A2. B2.'], 1]);
    });

    it('shares pictures evenly within a gallery’s least and most, refuses one that takes none, and keeps text past the most galleries', async () => {
      const s = site();
      const theirs = catalogueComponent(s.site.themeId, 'media.gallery')!;
      const images = theirs.properties.images as Extract<(typeof theirs.properties)[string], { type: 'list' }>;
      const shaped = (min: number, max: number) => {
        const t = site();
        t.components[theirs.id] = { ...theirs, properties: { ...theirs.properties, images: { ...images, min, max } } };
        return t;
      };
      const ten = Array.from({ length: 10 }, (_, i) => `p${i}.jpg`);
      const file = withUploads(
        wxr([page(10, live('Work', 'work', 'https://old.example/work/'), ten.map((f) => `<img src="${upload(f)}" alt="${f}">`).join(''))]),
        ten
      );
      const t = shaped(2, 3);
      const even = planPostImport(t, await read(file, t), '2026-11-24');
      expect([even.problems, even.pages[0].sections.map((x) => x.length), even.pages[0].notes]).toEqual([[], [3, 3, 2, 2], []]);
      // Three a gallery exactly: as many full ones as there are, the one picture over left out.
      const three = shaped(3, 3);
      const exact = planPostImport(three, await read(file, three), '2026-11-24');
      expect([exact.pages[0].sections.map((x) => x.length), exact.pages[0].notes]).toEqual([
        [3, 3, 3],
        ['A picture in its text was left out: the site’s gallery shows at least 3 pictures together.']
      ]);
      const none = shaped(0, 0);
      expect(planPostImport(none, await read(file, none), '2026-11-24').pageGallery).toBeNull();
      // Nine runs of pictures: the ninth past the most galleries is left out, and the text either side goes on as one.
      const runs =
        `<img src="${upload('p0.jpg')}" alt="A">` +
        Array.from({ length: 8 }, (_, i) => `<p>Part ${i}.</p><img src="${upload('p0.jpg')}" alt="A">`).join('') +
        '<p>End.</p>';
      const many = withUploads(wxr([page(11, live('Runs', 'runs', 'https://old.example/runs/'), runs)]), ['p0.jpg']);
      const { plan, after } = commit(s, await read(many, s));
      const [paged] = plan.pages;
      // Updating it from the same export leaves it as it is: its text parts where its galleries are, and fits.
      const layout = (state: ProjectState) =>
        pageAt(state, '/runs/').map((x) =>
          x.componentId === 'media.gallery'
            ? 'gallery'
            : Array.isArray(x.props.body)
              ? text(x.props.body as RichText).join(' ')
              : x.componentId
        );
      const again = commit(after, await read(many, after), 'update');
      expect([layout(again.after), again.plan.pages[0].draft]).toEqual([layout(after), false]);
      expect([
        paged.draft,
        paged.notes,
        paged.sections.filter((x) => !x.every((b) => b.type === 'image')).map((x) => text(x).join(' '))
      ]).toEqual([
        false,
        ['A picture past the 8 galleries a page is given was left out.'],
        ['Part 0.', 'Part 1.', 'Part 2.', 'Part 3.', 'Part 4.', 'Part 5.', 'Part 6.', 'Part 7. End.']
      ]);
    });

    it('leaves a page’s pictures out, and says so, where the design has no gallery', async () => {
      const s = site();
      const gallery = Object.values(s.components).find((c) => c.componentId === 'media.gallery');
      // A design whose gallery takes no pictures as a list.
      const def = gallery ?? createStarterState('business', 'x', false).components['foundation.media.gallery'];
      s.components['foundation.media.gallery'] = {
        ...(def ?? { id: 'foundation.media.gallery', componentId: 'media.gallery' }),
        properties: { heading: { type: 'string', label: 'Heading', default: '' } }
      } as unknown as ProjectState['components'][string];
      const file = withUploads(
        wxr([
          page(
            10,
            live('Visit', 'visit', 'https://old.example/visit/'),
            `<p>Hi.</p><img src="${upload('a.jpg')}" alt="A"><img src="${upload('a.jpg')}" alt="A">`
          )
        ]),
        ['a.jpg']
      );
      const plan = planPostImport(s, await read(file, s), '2026-11-24', { check: false });
      expect([plan.pages[0].sections.map((x) => text(x)), plan.pages[0].notes, plan.media, plan.pageGallery]).toEqual([
        [['Hi.']],
        ['2 pictures in its text were left out: the site’s design has no gallery to show them in.'],
        [],
        null
      ]);
      // A gallery made to show at least two: a picture alone is left out, and two together go in one. Its shorter
      // captions are kept to: neither would let the import go ahead.
      const t = site();
      const theirs = catalogueComponent(t.site.themeId, 'media.gallery')!;
      const images = theirs.properties.images as Extract<(typeof theirs.properties)[string], { type: 'list' }>;
      t.components[theirs.id] = {
        ...theirs,
        properties: {
          ...theirs.properties,
          images: {
            ...images,
            min: 2,
            fields: { ...images.fields, caption: { type: 'string', label: 'Caption', default: '', maxLength: 5 } }
          }
        }
      };
      const pair = withUploads(
        wxr([
          page(
            10,
            live('Visit', 'visit', 'https://old.example/visit/'),
            `<p>Hi.</p><img src="${upload('a.jpg')}" alt="A"><p>Mid.</p><figure><img src="${upload('b.jpg')}" alt="B"><figcaption>Our shop</figcaption></figure><img src="${upload('a.jpg')}" alt="A">`
          )
        ]),
        ['a.jpg', 'b.jpg']
      );
      const { plan: two, after } = commit(t, await read(pair, t));
      expect([two.pages[0].sections.map((x) => text(x)), two.pages[0].notes]).toEqual([
        [
          ['Hi.', 'Mid.'],
          ['[m2]', '[m1]']
        ],
        [
          'A picture in its text was left out: the site’s gallery shows at least 2 pictures together.',
          'A picture’s caption was shortened to the 5 characters the site’s gallery takes.'
        ]
      ]);
      expect(pageAt(after, '/visit/')[2].props.images).toMatchObject([{ caption: 'Our…' }, { caption: '' }]);
      // Updating it from the same export: the picture left out parts nothing, and the text stays around the gallery.
      const layout = (state: ProjectState) =>
        pageAt(state, '/visit/').map((x) =>
          x.componentId === 'media.gallery'
            ? 'gallery'
            : Array.isArray(x.props.body)
              ? text(x.props.body as RichText).join(' ')
              : x.componentId
        );
      expect(layout(after)).toEqual(['intro.page', 'Hi. Mid.', 'gallery']);
      expect(layout(commit(after, await read(pair, after), 'update').after)).toEqual(['intro.page', 'Hi. Mid.', 'gallery']);
    });

    it('cuts text past the most text sections a page holds when it comes after galleries', async () => {
      const s = site();
      const runs = Array.from({ length: 8 }, (_, i) => `<p>Part ${i}.</p><img src="${upload('a.jpg')}" alt="A">`).join('');
      const tail = Array.from({ length: 501 }, (_, i) => `<p>Line ${i}</p>`).join('');
      const file = withUploads(wxr([page(10, live('Parts', 'parts', 'https://old.example/parts/'), runs + tail)]), ['a.jpg']);
      const { plan } = commit(s, await read(file, s));
      const [parts] = plan.pages;
      expect(parts.sections.map((x) => (x.every((b) => b.type === 'image') ? 'gallery' : x.length))).toEqual([
        1,
        'gallery',
        1,
        'gallery',
        1,
        'gallery',
        1,
        'gallery',
        1,
        'gallery',
        1,
        'gallery',
        1,
        'gallery',
        1,
        'gallery'
      ]);
      expect([parts.draft, parts.notes]).toEqual([
        true,
        ['Its text was longer than a page holds, so it ends after 8 of its 509 paragraphs.']
      ]);
    });

    describe('a page’s one picture, shaped for its place in the page (#6291)', () => {
      /** Commits as `commit` does, each picture as wide and tall as `sizes` says by its file's name (landscape otherwise). */
      const commitSized = (state: ProjectState, source: ParsedSource, sizes: Record<string, [number, number]> = {}) => {
        const plan = selectPlan(planPostImport(state, source, '2026-12-15'), 'skip');
        expect(plan.problems).toEqual([]);
        const assets = plan.media.map((m) => {
          const [width, height] = Object.entries(sizes).find(([name]) => m.path?.endsWith(name))?.[1] ?? [1536, 1024];
          return {
            id: `a_img${pictures}`,
            name: m.key,
            file: `static/assets/img${pictures}-1a2b3c4d.jpg`,
            mime: 'image/jpeg',
            bytes: 10,
            hash: `h${pictures++}`,
            kind: 'image' as const,
            width,
            height,
            createdAt: '2026-01-01T00:00:00.000Z'
          };
        });
        const ids = new Map(plan.media.map((m, i) => [m.key, assets[i].id]));
        const checked = planOperations(plan, ids, assets).map((op) => {
          const v = validateOperation(op);
          expect(v).toMatchObject({ ok: true });
          return (v as { op: EditOperation }).op;
        });
        return { plan, after: applyOperations(state, checked).state };
      };
      /** Each gallery of the page at `route`, by its node's name, with the styles it was given. */
      const galleriesOf = (state: ProjectState, route: string) => {
        const p = at(state, route)!;
        return p.rootIds.flatMap((id) => {
          const n = p.nodes[id];
          return n.kind === 'instance' && state.components[n.definitionId].componentId === 'media.gallery'
            ? [{ id, overrides: n.overrides ?? {} }]
            : [];
        });
      };
      const img = (f: string, caption = '') =>
        caption
          ? `<figure><img src="${upload(f)}" alt="${f}"><figcaption>${caption}</figcaption></figure>`
          : `<img src="${upload(f)}" alt="${f}">`;
      const STORY_PAGES = [
        // Opening the page: the lead.
        page(
          30,
          live('Kiln', 'kiln', 'https://old.example/kiln/'),
          `${img('lead.jpg', 'Day three')}<p>Five days.</p><h2>Join</h2><p>Bring gloves.</p>`
        ),
        // Under a part's text, which goes on after it without a new heading: in the story.
        page(
          31,
          live('Classes', 'classes', 'https://old.example/classes/'),
          `<h2>Learn</h2><p>Six seats.</p>${img('story.jpg', 'The workroom')}<p>Pull a cylinder.</p>`
        ),
        // Closing a part, before the next heading: supporting it.
        page(
          32,
          live('News', 'news', 'https://old.example/news/'),
          `<p>Morning edition.</p>${img('support.jpg', 'The press')}<h2>From the desk</h2><p>Ferries.</p>`
        ),
        // A portrait in the story.
        page(
          33,
          live('Stay', 'stay', 'https://old.example/stay/'),
          `<h2>A season</h2><p>Four weeks.</p>${img('tall.jpg', 'At the wheel')}<p>Lodging.</p>`
        ),
        // Two pictures are a gallery, as the design shows one.
        page(
          34,
          live('Shelves', 'shelves', 'https://old.example/shelves/'),
          `<p>Pieces.</p>${img('one.jpg')}${img('two.jpg')}<p>Visit.</p>`
        )
      ];
      const FILES = ['lead.jpg', 'story.jpg', 'support.jpg', 'tall.jpg', 'one.jpg', 'two.jpg'];

      it('gives a lead, a story, a supporting and a portrait picture each their own shape, and a gallery of two none', async () => {
        const s = site();
        const { after } = commitSized(s, await read(withUploads(wxr(STORY_PAGES), FILES), s), { 'tall.jpg': [1024, 1280] });
        const styles = (route: string) => galleriesOf(after, route).map((g) => g.overrides);
        // One column, a wide band from tablets up: the lead's a little taller than a story picture's.
        expect(styles('/kiln/')).toEqual([
          { grid: { base: { columns: 1 } }, image: { tablet: { aspectRatio: '16/9' }, desktop: { aspectRatio: '16/9' } } }
        ]);
        expect(styles('/classes/')).toEqual([
          { grid: { base: { columns: 1 } }, image: { tablet: { aspectRatio: '16/9' }, desktop: { aspectRatio: '2/1' } } }
        ]);
        // Half the measure from tablets up, each width its own shape: the tablet's stops where the desktop's starts.
        expect(styles('/news/')).toEqual([
          {
            grid: { base: { columns: 1 }, tablet: { columns: 2 }, desktop: { columns: 2 } },
            image: { tablet: { aspectRatio: '3/2' }, desktop: { aspectRatio: '16/9' } }
          }
        ]);
        // Upright at every width, phones too, never cut into a band.
        expect(styles('/stay/')).toEqual([
          { grid: { base: { columns: 1 }, tablet: { columns: 2 }, desktop: { columns: 2 } }, image: { base: { aspectRatio: '4/5' } } }
        ]);
        expect(styles('/shelves/')).toEqual([{}]);
        expect(validateState(after).filter((d) => d.severity === 'error')).toEqual([]);
      });

      it('names each gallery once across the project, so no page’s picture takes another’s shape', async () => {
        const s = site();
        const { after } = commitSized(s, await read(withUploads(wxr(STORY_PAGES), FILES), s));
        const names = ['/kiln/', '/classes/', '/news/', '/stay/', '/shelves/'].flatMap((r) => galleriesOf(after, r).map((g) => g.id));
        expect(names).toEqual(['n_wpgallery1', 'n_wpgallery2', 'n_wpgallery3', 'n_wpgallery4', 'n_wpgallery5']);
        // Each page's styles go to its own gallery, as the site's stylesheets write them by name.
        expect(galleriesOf(after, '/kiln/')[0].overrides).not.toEqual(galleriesOf(after, '/news/')[0].overrides);
        // A later import's galleries are named on from the project's.
        const more = withUploads(
          wxr([page(40, live('Later', 'later', 'https://old.example/later/'), `<p>A.</p>${img('late.jpg', 'Late')}<p>B.</p>`)]),
          ['late.jpg']
        );
        const { after: later } = commitSized(after, await read(more, after));
        expect(galleriesOf(later, '/later/').map((g) => g.id)).toEqual(['n_wpgallery6']);
      });

      it('in a design whose gallery can’t take its pictures’ shape, still gives the picture its columns', async () => {
        const s = site();
        const def = catalogueComponent(s, 'media.gallery')!;
        const parts = def.parts!;
        s.components[def.id] = {
          ...def,
          parts: { ...parts, image: { ...parts.image, styleControls: parts.image.styleControls!.filter((c) => c !== 'aspectRatio') } }
        };
        const { after } = commitSized(s, await read(withUploads(wxr(STORY_PAGES), FILES), s));
        expect(galleriesOf(after, '/news/').map((g) => g.overrides)).toEqual([
          { grid: { base: { columns: 1 }, tablet: { columns: 2 }, desktop: { columns: 2 } } }
        ]);
        expect(galleriesOf(after, '/kiln/').map((g) => g.overrides)).toEqual([{ grid: { base: { columns: 1 } } }]);
      });
    });
  });
});

describe('Markdown posts past their Hugo expiry (#5704)', () => {
  const post = (settings: string) => `---\n${settings}\n---\nText`;

  it('holds an expired post as a draft, under either name, and says a future expiry is not kept', async () => {
    const source = await readMarkdownFolder(
      mdFolder({
        'a-expiry.md': post('title: Expiry\ndate: 2024-03-01\nexpiryDate: 2024-04-01'),
        'b-unpublish.md': post('title: Unpublish\ndate: 2024-03-01\nunpublishDate: 2024-04-01T10:00:00Z'),
        'c-control.md': post('title: Control\ndate: 2024-03-01'),
        'd-future.md': post('title: Future\ndate: 2024-03-01\nexpiryDate: 2999-01-01'),
        'e-unreadable.md': post('title: Unreadable\ndate: 2024-03-01\nexpiryDate: *next'),
        'f-bad.md': post('title: Bad\ndate: 2024-03-01\nexpiryDate: soon'),
        'g-own-draft.md': post('title: Own draft\ndate: 2024-03-01\ndraft: true\nexpiryDate: 2024-04-01'),
        'h-trailing.md': post('title: Trailing\ndate: 2024-03-01\nexpiryDate: 2999-01-01oops'),
        'i-bool.md': post('title: Bool\ndate: 2024-03-01\nexpiryDate: false'),
        'j-null.md': post('title: Null\ndate: 2024-03-01\nexpiryDate: null\nunpublishDate: 2024-04-01'),
        'k-table.md': `+++\ntitle = "Table"\ndate = 2024-03-01\n[expiryDate]\nx = 1\n+++\nText`,
        'm-space.md': post('title: Space\ndate: 2024-03-01\nexpiryDate: 2999-01-01 oops'),
        'n-written.md': post('title: Written\ndate: 2024-03-01\nexpiryDate: 15 Oct 2999'),
        'o-undated.md': post('title: Undated\nexpiryDate: 2999-01-01'),
        'l-own-draft-future.md': post('title: Draft future\ndate: 2024-03-01\ndraft: true\nexpiryDate: 2999-01-01')
      }),
      {}
    );
    const by = (t: string) => source.posts.find((p) => p.title === t)!;
    expect(source.posts.map((p) => [p.title, p.draft, p.draftReason])).toEqual([
      ['Expiry', true, 'it expired on 2024-04-01'],
      ['Unpublish', true, 'it expired on 2024-04-01 at 10:00 (UTC)'],
      ['Control', false, undefined],
      ['Future', false, undefined],
      ['Unreadable', true, 'its expirydate setting could not be read'],
      ['Bad', true, 'its expirydate “soon” is not a date, such as 2024-03-01'],
      ['Own draft', true, undefined],
      ['Trailing', true, 'its expirydate “2999-01-01oops” is not a date, such as 2024-03-01'],
      ['Bool', true, 'its expirydate “false” is not a date, such as 2024-03-01'],
      ['Null', true, 'it expired on 2024-04-01'],
      ['Table', true, 'its expirydate setting could not be read'],
      ['Draft future', true, undefined],
      ['Space', true, 'its expirydate “2999-01-01 oops” is not a date, such as 2024-03-01'],
      ['Written', false, undefined],
      ['Undated', true, 'it has no publication date']
    ]);
    expect(by('Undated').notes.join(' ')).not.toContain('still to come');
    expect(by('Draft future').notes.join(' ')).not.toContain('still to come');
    expect(by('Future').notes.join(' ')).toContain('Its expirydate (2999-01-01) is still to come');
    expect(by('Expiry').notes.join(' ')).not.toContain('Left out its frontmatter');
  });

  it('withdraws a timed expiry at the moment it names, in any computer’s zone, under either name (#6096)', async () => {
    const zone = process.env.TZ;
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      // 09:34 on 14 December 2026 at UTC+02:00.
      vi.setSystemTime(Date.parse('2026-12-14T07:34:00Z'));
      const kept = 'is still to come, and a post can’t withdraw itself';
      for (const tz of ['Africa/Johannesburg', 'Pacific/Honolulu', 'Pacific/Kiritimati']) {
        process.env.TZ = tz;
        const source = await readMarkdownFolder(
          mdFolder({
            'a.md': post('title: Tonight\ndate: 2026-12-10\nexpiryDate: 2026-12-14T21:00:00+02:00'),
            'b.md': post('title: Tonight alias\ndate: 2026-12-10\nunpublishDate: 2026-12-14T21:00:00+02:00'),
            'c.md': post('title: Over\ndate: 2026-12-10\nexpiryDate: 2026-12-14T06:00:00+02:00'),
            'd.md': post('title: Over alias\ndate: 2026-12-10\nunpublishDate: 2026-12-14T06:00:00+02:00'),
            // Yesterday where it was written, and not yet over.
            'e.md': post('title: West\ndate: 2026-12-10\nexpiryDate: 2026-12-13T23:00:00-11:00'),
            'f.md': post('title: Now\ndate: 2026-12-10\nexpiryDate: 2026-12-14T07:34:00Z'),
            // No offset, over read as UTC and as this computer’s time alike.
            'g.md': post('title: Long over\ndate: 2026-12-10\nexpiryDate: 2026-12-11 10:00'),
            'h.md': post('title: Unreadable clock\ndate: 2026-12-10\nexpiryDate: 2026-12-20T99:99'),
            // Over at its offset, though its time of day is still ahead read as UTC.
            'i.md': post('title: Over east\ndate: 2026-12-10\nexpiryDate: 2026-12-14T09:00:00+02:00'),
            'j.md': post('title: Doubled T\ndate: 2026-12-10\nexpiryDate: 2026-12-14TT21:00:00Z')
          }),
          {}
        );
        expect(
          source.posts.map((p) => [p.title, p.draft ? p.draftReason : p.notes.join(' ').includes(kept) ? 'kept' : 'public']),
          tz
        ).toEqual([
          ['Tonight', 'kept'],
          ['Tonight alias', 'kept'],
          ['Over', 'it expired on 2026-12-14 at 06:00 (UTC+02:00)'],
          ['Over alias', 'it expired on 2026-12-14 at 06:00 (UTC+02:00)'],
          ['West', 'kept'],
          ['Now', 'it expired on 2026-12-14 at 07:34 (UTC)'],
          ['Long over', 'it expired on 2026-12-11 at 10:00'],
          ['Unreadable clock', 'its expirydate “2026-12-20T99:99” is not a date, such as 2024-03-01'],
          ['Over east', 'it expired on 2026-12-14 at 09:00 (UTC+02:00)'],
          ['Doubled T', 'its expirydate “2026-12-14TT21:00:00Z” is not a date, such as 2024-03-01']
        ]);
      }
      // The warning names the moment to withdraw it by; a date alone is still a day of this computer's calendar.
      process.env.TZ = 'Pacific/Honolulu';
      const later = await readMarkdownFolder(
        mdFolder({
          'a.md': post('title: Tonight\ndate: 2026-12-10\nexpiryDate: 2026-12-14T21:00:00+02:00'),
          'b.md': post('title: Today\ndate: 2026-12-10\nexpiryDate: 2026-12-13')
        }),
        {}
      );
      expect(later.posts[0]!.notes.join(' ')).toContain(
        'Its expirydate (2026-12-14 at 21:00 (UTC+02:00)) is still to come, and a post can’t withdraw itself at a set time, so it is not kept: the post stays published after then until it is unpublished by hand.'
      );
      expect(later.posts[1]!.draftReason).toBe('it expired on 2026-12-13');
      // Without an offset it may be UTC or local time: over in one and not the other, it is held, not called expired.
      process.env.TZ = 'Africa/Johannesburg';
      const unsure = await readMarkdownFolder(
        mdFolder({ 'a.md': post('title: Unsure\ndate: 2026-12-10\nexpiryDate: 2026-12-14T08:00') }),
        {}
      );
      expect([unsure.posts[0]!.draft, unsure.posts[0]!.draftReason]).toEqual([
        true,
        'its expirydate 2026-12-14 at 08:00 gives no offset from UTC, so it may have expired'
      ]);
    } finally {
      vi.useRealTimers();
      if (zone === undefined) delete process.env.TZ;
      else process.env.TZ = zone;
    }
  });
});

describe('Markdown posts dated ahead, and pictures left out for a reason (#2243)', () => {
  const post = (settings: string, body = 'Text') => `---\n${settings}\n---\n${body}`;

  it('holds a post dated, or set to be published, after today as a draft', async () => {
    const source = await readMarkdownFolder(
      mdFolder({
        'a-later.md': post('title: Later\ndate: 2999-08-15'),
        'b-publish-later.md': post('title: Publish later\ndate: 2020-01-01\npublishDate: 2999-08-15'),
        'c-today.md': post(`title: Today\ndate: ${todayDate()}`),
        'd-own-draft.md': post('title: Own draft\ndate: 2999-08-15\ndraft: true'),
        '2999-08-15-named.md': 'Text'
      }),
      {}
    );
    expect(source.posts.map((p) => [p.title, p.draft, p.draftReason])).toEqual([
      ['named', true, 'it was scheduled for 2999-08-15, not yet published'],
      ['Later', true, 'it was scheduled for 2999-08-15, not yet published'],
      ['Publish later', true, 'it was scheduled for 2999-08-15, not yet published'],
      ['Today', false, undefined],
      ['Own draft', true, undefined]
    ]);
  });

  it('holds a post whose published_at is ahead even when a date is also given (#5710)', async () => {
    const source = await readMarkdownFolder(
      mdFolder({
        'a-zero.md': post('title: Schedule 0\ndate: 2024-01-02'),
        'b-one.md': post('title: Schedule 1\ndate: 2024-01-02\npublished_at: 2099-12-31'),
        'c-two.md': post('title: Schedule 2\npublished_at: 2099-12-31'),
        'd-three.md': post('title: Schedule 3\ndate: 2024-01-02\npublishDate: 2099-12-31'),
        'e-null.md': post('title: Null\ndate: 2024-01-02\npublished_at: null'),
        'f-tilde.md': post('title: Tilde\ndate: 2024-01-02\npublished_at: ~'),
        'g-both.md': post('title: Both\ndate: 2098-01-01\npublished_at: 2099-12-31')
      }),
      {}
    );
    const held = 'it was scheduled for 2099-12-31, not yet published';
    expect(source.posts.map((p) => [p.title, p.draft, p.draftReason])).toEqual([
      ['Schedule 0', false, undefined],
      ['Schedule 1', true, held],
      ['Schedule 2', true, held],
      ['Schedule 3', true, held],
      ['Null', false, undefined],
      ['Tilde', false, undefined],
      ['Both', true, held]
    ]);
  });

  it('compares dates alone with this computer’s today, whichever setting or name gives the day', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date(2027, 7, 14, 0, 30));
      const source = await readMarkdownFolder(
        mdFolder({
          '2027-08-15-named.md': 'Text',
          '2027-08-16-redated.md': post('title: Redated\ndate: 2027-08-01'),
          'a-tonight.md': post('title: Tonight\ndate: 2027-08-14T23:00:00-07:00'),
          'b-dated-ahead.md': post('title: Dated ahead\ndate: 2027-08-15\npublishDate: 2027-08-01'),
          'c-published-ahead.md': post('title: Published ahead\npublished: 2027-08-15\ndate: 2027-08-01'),
          'd-no-date.md': post('title: No date\npublishDate: 2027-08-15'),
          'e-pubdate.md': post('title: Pubdate\ndate: 2027-08-01\npubdate: 2027-08-15'),
          // Hugo takes `published` for the publication day, read before `published_at`.
          'f-alias.md': post('title: Alias\ndate: 2027-08-01\npublished_at: 2027-08-02\npublished: 2027-08-15'),
          'g-unread.md': post('title: Unread\ndate: 2027-08-01\npublishDate: *next'),
          'h-written.md': post('title: Written\ndate: 2027-08-01\npublishDate: 15 Oct 2999'),
          // The first publication setting decides: what follows it is not read.
          'i-first.md': post('title: First\ndate: 2027-08-01\npublishDate: 2027-08-02T10:00:00Z\npubdate: 2027-08-15'),
          'j-after.md': post('title: After\ndate: 2027-08-01\npublishDate: 2027-08-02\npubdate: *old'),
          'k-stamp.md': post('title: Stamp\ndate: 2027-08-01\npublishDate: 2027-08-15T10:00:00Z')
        }),
        {}
      );
      const scheduled = 'it was scheduled for 2027-08-15, not yet published';
      expect(source.posts.map((p) => [p.title, p.draft, p.draftReason])).toEqual([
        ['named', true, scheduled],
        ['Redated', false, undefined],
        ['Tonight', true, 'it was scheduled for 2027-08-14 at 23:00 (UTC-07:00), not yet published'],
        ['Dated ahead', true, scheduled],
        ['Published ahead', true, scheduled],
        ['No date', true, scheduled],
        ['Pubdate', true, scheduled],
        ['Alias', true, scheduled],
        ['Unread', true, 'its publishdate setting could not be read'],
        ['Written', true, 'it was scheduled for 2999-10-15, not yet published'],
        ['First', false, undefined],
        ['After', false, undefined],
        ['Stamp', true, 'it was scheduled for 2027-08-15 at 10:00 (UTC), not yet published']
      ]);
      const { plan, after } = commit(site(), source);
      expect(postImportPreview('r1', plan).posts[0]).toMatchObject({ draft: true, draftReason: scheduled });
      expect(Object.values(after.collections.posts.entries).find((e) => e.title === 'named')).toMatchObject({
        draft: true,
        publishedAt: '2027-08-15'
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('holds a post until the moment its publication time names, not only the day (#5999)', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      // 08:03 on 14 December 2026 at UTC+02:00, whatever this computer's own zone.
      vi.setSystemTime(Date.parse('2026-12-14T06:03:00Z'));
      const at = (title: string, publishDate: string) =>
        post(`title: ${title}\ndate: 2026-12-10\npublishDate: ${publishDate}`, `MARKER-${title}`);
      const source = await readMarkdownFolder(
        mdFolder({
          'hugo.toml': 'title = "Site"\n',
          'content/posts/a-morning.md': at('Morning', '2026-12-14T06:00:00+02:00'),
          'content/posts/b-evening.md': at('Evening', '2026-12-14T21:00:00+02:00'),
          'content/posts/c.md': at('Tomorrow', '2026-12-15T06:00:00+02:00'),
          // Its day is yesterday where it was written, and its moment still to come.
          'content/posts/d.md': at('West', '2026-12-13T23:00:00-11:00'),
          // Its moment has come, though its time of day is later than it is here.
          'content/posts/e.md': at('East', '2026-12-14T19:00:00+14:00'),
          'content/posts/f.md': at('Now', '2026-12-14T06:03:00Z'),
          'content/posts/g.md': at('Minute', '2026-12-14T06:04:00Z'),
          'content/posts/h.md': at('Written', 'Mon, 14 Dec 2026 9:00 PM EST'),
          'content/posts/i.md': at('Written past', 'Mon, 14 Dec 2026 12:30 AM -0500'),
          'content/posts/j.md': '+++\ntitle = "Toml"\ndate = 2026-12-14T21:00:00+02:00\n+++\nText'
        }),
        {}
      );
      const held = (when: string) => `it was scheduled for ${when}, not yet published`;
      expect(source.posts.map((p) => [p.title, p.draft, p.draftReason])).toEqual([
        ['Morning', false, undefined],
        ['Evening', true, held('2026-12-14 at 21:00 (UTC+02:00)')],
        ['Tomorrow', true, held('2026-12-15 at 06:00 (UTC+02:00)')],
        ['West', true, held('2026-12-13 at 23:00 (UTC-11:00)')],
        ['East', false, undefined],
        ['Now', false, undefined],
        ['Minute', true, held('2026-12-14 at 06:04 (UTC)')],
        ['Written', true, held('2026-12-14 at 21:00 (EST)')],
        ['Written past', false, undefined],
        ['Toml', true, held('2026-12-14 at 21:00 (UTC+02:00)')]
      ]);
      // The review shows the time, and the website, its feed and its sitemap leave the post out.
      const { plan, after } = commit(site(), source);
      expect(postImportPreview('r', plan).posts.find((p) => p.title === 'Evening')).toMatchObject({
        draft: true,
        draftReason: held('2026-12-14 at 21:00 (UTC+02:00)')
      });
      const live = publishedState({ ...after, site: { ...after.site, baseUrl: 'https://example.com' } });
      const out = [generateRssFeed(live), generateSitemap(live), JSON.stringify(listedDocuments(live))].map((t) => t ?? '');
      expect(out[0]).toContain('MARKER-Morning');
      expect(out[0]).not.toContain('MARKER-Evening');
      for (const t of out.slice(1)) expect([/morning/i.test(t), /evening/i.test(t)]).toEqual([true, false]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('decides a timed post by its moment on both sides of midnight, in any computer’s zone (#5999)', async () => {
    const zone = process.env.TZ;
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const reasons = async (tz: string, now: string, settings: string[]) => {
        process.env.TZ = tz;
        vi.setSystemTime(Date.parse(now));
        const files = settings.map((s, i) => [`p${String(i).padStart(2, '0')}.md`, post(`title: P${i}\n${s}`)]);
        const source = await readMarkdownFolder(mdFolder(Object.fromEntries(files)), {});
        return source.posts.map((p) => [p.date, p.draft ? p.draftReason : 'public']);
      };
      const held = (when: string) => `it was scheduled for ${when}, not yet published`;
      for (const tz of ['UTC', 'America/Los_Angeles', 'Pacific/Auckland'])
        expect(
          await reasons(tz, '2026-12-14T11:00:00Z', [
            // Tomorrow where it was written, and already due: the only date it gives.
            'publishDate: 2026-12-15T00:30:00+14:00',
            'publishDate: 2026-12-15T01:30:00+14:00',
            // Yesterday where it was written, and not yet due.
            'publishDate: 2026-12-13T23:30:00-12:00',
            'publishDate: 2026-12-13T22:30:00-12:00',
            // A time that can't be read, while its day may not be over.
            'publishDate: 2026-12-14T21h',
            'publishDate: 2026-12-11T21h'
          ]),
          tz
        ).toEqual([
          ['2026-12-15', 'public'],
          ['2026-12-15', held('2026-12-15 at 01:30 (UTC+14:00)')],
          ['2026-12-13', held('2026-12-13 at 23:30 (UTC-12:00)')],
          ['2026-12-13', 'public'],
          ['2026-12-14', held('“2026-12-14T21h”')],
          ['2026-12-11', 'public']
        ]);
      // What a time is written with each counts: its offset's minutes, its seconds, its zone's name, the day's end.
      expect(
        await reasons('UTC', '2026-12-14T12:00:00Z', [
          'publishDate: 2026-12-14T17:29:00+05:30',
          'publishDate: 2026-12-14T17:31:00+05:30',
          'publishDate: 2026-12-14T12:00:01Z',
          'publishDate: 14 Dec 2026 7:30 AM EST',
          'publishDate: 14 Dec 2026  6:30 AM  EST',
          'publishDate: 2026-12-14 14:00:00 GMT+02:00',
          'publishDate: 2026-12-14 14:01:00 GMT+0200',
          'publishDate: 2026-12-14T24:00:00+14:00',
          'publishDate: 2026-12-14T24:00:00+02:00',
          'publishDate: 2026-12-14T11:00:00Z[Europe/London]',
          // A zone's name alone gives no offset to read.
          "publishDate: '2026-12-14T10:00:00[America/Los_Angeles]'",
          // The first publication setting decides, though the next one dates the post.
          'publishDate: 2026-12-14T04:00:00Z\npubdate: 2026-12-14T21:00:00Z'
        ])
      ).toEqual([
        ['2026-12-14', 'public'],
        ['2026-12-14', held('2026-12-14 at 17:31 (UTC+05:30)')],
        ['2026-12-14', held('2026-12-14 at 12:00:01 (UTC)')],
        ['2026-12-14', held('2026-12-14 at 07:30 (EST)')],
        ['2026-12-14', 'public'],
        ['2026-12-14', 'public'],
        ['2026-12-14', held('2026-12-14 at 14:01 (UTC+02:00)')],
        ['2026-12-14', 'public'],
        ['2026-12-14', held('2026-12-14 at 24:00 (UTC+02:00)')],
        ['2026-12-14', 'public'],
        ['2026-12-14', held('“2026-12-14T10:00:00[America/Los_Angeles]”')],
        ['2026-12-14', 'public']
      ]);
      // A time that can't be read holds its post until 48 hours after its day starts in UTC, past any offset.
      const unread = ['publishDate: 2026-12-13T21h', 'publishDate: 2026-12-13T24:00:00-23:59'];
      expect(await reasons('UTC', '2026-12-14T23:58:59Z', unread)).toEqual([
        ['2026-12-13', held('“2026-12-13T21h”')],
        ['2026-12-13', held('2026-12-13 at 24:00 (UTC-23:59)')]
      ]);
      expect(await reasons('UTC', '2026-12-15T00:00:00Z', unread)).toEqual([
        ['2026-12-13', 'public'],
        ['2026-12-13', 'public']
      ]);
      // A date written out, its time one this can't read, holds a post its file's name would date and publish.
      const named = async (now: string, date: string, file = '2026-12-10-post.md') => {
        vi.setSystemTime(Date.parse(now));
        const source = await readMarkdownFolder(mdFolder({ [file]: post(`title: Named\ndate: ${date}`) }), {});
        return [source.posts[0].date, source.posts[0].draft ? source.posts[0].draftReason : 'public'];
      };
      expect(await named('2026-12-14T21:30:00Z', '14 Dec 2026 24:00 +02:00')).toEqual([
        '2026-12-14',
        held('2026-12-14 at 24:00 (UTC+02:00)')
      ]);
      expect(await named('2026-12-14T18:30:00Z', '14 Dec 2026 21:00 +02')).toEqual(['2026-12-14', held('2026-12-14 at 21:00 (UTC+02:00)')]);
      expect(await named('2026-12-14T19:00:00Z', '14 Dec 2026 21:00 +02')).toEqual(['2026-12-14', 'public']);
      expect(await named('2026-12-14T18:30:00Z', '14 Dec 2026 21:00 CET')).toEqual(['2026-12-10', held('“14 Dec 2026 21:00 CET”')]);
      expect(await named('2026-12-16T00:00:00Z', '14 Dec 2026 21:00 CET')).toEqual(['2026-12-10', 'public']);
      // Nor does a later setting that has come, or a day the date gives that is over, let it out before the other's.
      expect(await named('2026-12-14T18:30:00Z', '14 Dec 2026 21:00 CET\npublishDate: 2026-12-10')).toEqual([
        '2026-12-10',
        held('“14 Dec 2026 21:00 CET”')
      ]);
      expect(await named('2026-12-16T13:00:00Z', '13 Dec 2026oops', '2026-12-20-post.md')).toEqual(['2026-12-20', held('2026-12-20')]);
      expect(await named('2026-12-14T18:30:00Z', '|\n  14 Dec 2026\n  21:00 +02:00')).toEqual([
        '2026-12-10',
        expect.stringContaining('14 Dec 2026')
      ]);
      // A date alone is this computer's day: already the 15th in Auckland, still the 14th in UTC.
      for (const [tz, due] of [
        ['Pacific/Auckland', 'public'],
        ['UTC', held('2026-12-15')]
      ])
        expect(await reasons(tz, '2026-12-14T12:00:00Z', ['date: 2026-12-15']), tz).toEqual([['2026-12-15', due]]);
      // 01:30 comes twice in New York as the clocks go back: held until the second.
      const twice = ['date: 2026-11-01 01:30'];
      expect(await reasons('America/New_York', '2026-11-01T06:00:00Z', twice)).toEqual([['2026-11-01', held('2026-11-01 at 01:30')]]);
      expect(await reasons('America/New_York', '2026-11-01T06:30:00Z', twice)).toEqual([['2026-11-01', 'public']]);
      // A time without an offset is UTC to one generator and local to another: held until both have come.
      const local = ['date: 2026-12-14 10:30', 'date: 2026-12-14 12:30', 'date: 2026-12-14'];
      expect(await reasons('America/New_York', '2026-12-14T15:00:00Z', local)).toEqual([
        ['2026-12-14', held('2026-12-14 at 10:30')],
        ['2026-12-14', held('2026-12-14 at 12:30')],
        ['2026-12-14', 'public']
      ]);
      expect(await reasons('Europe/Athens', '2026-12-14T11:00:00Z', local)).toEqual([
        ['2026-12-14', 'public'],
        ['2026-12-14', held('2026-12-14 at 12:30')],
        ['2026-12-14', 'public']
      ]);
    } finally {
      vi.useRealTimers();
      if (zone === undefined) delete process.env.TZ;
      else process.env.TZ = zone;
    }
  });

  it('spells out only the first reasons when every picture brings its own', async () => {
    const dir = mdFolder({
      'one.md': post('title: One\ndate: 2020-01-01', [1, 2, 3, 4, 5, 5].map((n) => `![w](https://host${n}.example/w.jpg)`).join('\n\n'))
    });
    const plan = planPostImport(site(), await readMarkdownFolder(dir, {}));
    expect(plan.posts[0].notes).toHaveLength(4);
    expect(plan.posts[0].notes[3]).toBe('2 more pictures it shows were left out for other reasons.');
    expect(plan.missing).toHaveLength(6);
  });

  it('counts a missing picture once, however many places show it, and lists every place (#3647)', async () => {
    const dir = mdFolder({
      'one.md': post('title: One\ndate: 2020-01-01', '![a](gone.jpg)\n\n![a](./gone.jpg)\n\n![s](diagram.bmp)'),
      'two.md': post('title: Two\ndate: 2020-01-02', '![a](gone.jpg)\n\n![s](./diagram.bmp)'),
      // The same words from another folder name another file.
      'other/three.md': post('title: Three\ndate: 2020-01-03', '![b](gone.jpg)'),
      'diagram.bmp': 'BM'
    });
    const plan = planPostImport(site(), await readMarkdownFolder(dir, {}));
    const preview = postImportPreview('r', plan);
    expect(preview.missing).toHaveLength(6);
    expect(preview.missingCount).toBe(3);
    expect(plan.posts.find((p) => p.title === 'One')!.notes).toEqual([
      'A picture it shows was not found in the chosen folder, so it was left out.',
      'A picture it shows (diagram.bmp) was left out: it is not a picture the library takes (JPEG, PNG, WebP, GIF, AVIF, SVG, HEIC or TIFF).'
    ]);
  });

  it('tells missing files and inline pictures apart by what each names (#3647)', async () => {
    const dir = mdFolder({
      'a/one.md': post('title: One\ndate: 2020-01-01', '![s](/wp-content/uploads/a-300x200.jpg)\n\n![g](/images/gone.jpg)'),
      'b/two.md': post('title: Two\ndate: 2020-01-02', '![l](/wp-content/uploads/a-600x400.jpg)\n\n![g](../images/gone.jpg)')
    });
    const preview = postImportPreview('r', planPostImport(site(), await readMarkdownFolder(dir, {})));
    // Each resized file for itself, and one file once however its path is written.
    expect([preview.missing.length, preview.missingCount]).toEqual([4, 3]);
    const inline = '![i](data:image/png;base64,AAAA)';
    const data = mdFolder({
      'a/one.md': post('title: One\ndate: 2020-01-01', inline),
      'b/two.md': post('title: Two\ndate: 2020-01-02', inline)
    });
    const alike = postImportPreview('r', planPostImport(site(), await readMarkdownFolder(data, {})));
    expect([alike.missing.length, alike.missingCount]).toEqual([2, 1]);
  });

  it('counts pictures left out for the same reason together', async () => {
    const dir = mdFolder({
      'one.md': post('title: One\ndate: 2020-01-01', '![a](a.bmp)\n\n![b](b.bmp)\n\n![c](c.bmp)'),
      'a.bmp': 'BM',
      'b.bmp': 'BM',
      'c.bmp': 'BM'
    });
    expect(planPostImport(site(), await readMarkdownFolder(dir, {})).posts[0].notes).toEqual([
      '3 pictures it shows (a.bmp and 2 more) were left out, each because it is not a picture the library takes (JPEG, PNG, WebP, GIF, AVIF, SVG, HEIC or TIFF).'
    ]);
  });

  it('says why each picture it shows was left out', async () => {
    const dir = mdFolder({
      'one.md': post('title: One\ndate: 2020-01-01', '![d](diagram.bmp)\n\n![a](gone.jpg)\n\n![w](https://example.com/w.jpg)'),
      'diagram.bmp': 'BM'
    });
    const plan = planPostImport(site(), await readMarkdownFolder(dir, {}));
    expect(plan.posts[0].notes).toEqual([
      'A picture it shows was not found in the chosen folder, so it was left out.',
      'A picture it shows (diagram.bmp) was left out: it is not a picture the library takes (JPEG, PNG, WebP, GIF, AVIF, SVG, HEIC or TIFF).',
      'A picture it shows (https://example.com/w.jpg) was left out: it is on the web (example.com), and only pictures in the chosen folder are imported.'
    ]);
    expect(plan.missing.map((m) => [m.ref, m.notFound ?? false, m.problem === NOT_IN_FOLDER])).toEqual([
      ['diagram.bmp', false, false],
      ['gone.jpg', true, true],
      ['https://example.com/w.jpg', false, false]
    ]);
  });

  it('takes a HEIC photo or a TIFF image a post shows, which the library converts, and says it will be converted (#5603)', async () => {
    const dir = mdFolder({
      'one.md': post(
        'title: One\ndate: 2020-01-01',
        '![p](packet.heic)\n\n![s](scan.TIF)\n\n![b](bed.jpg)\n\n![q](./packet.heic)\n\n![h](photo.HEIF)'
      ),
      'packet.heic': 'heic',
      'scan.TIF': 'tiff',
      'bed.jpg': 'jpg',
      'photo.HEIF': 'heif'
    });
    const plan = planPostImport(site(), await readMarkdownFolder(dir, {}));
    expect(plan.posts[0].notes).toEqual([]);
    expect(plan.missing).toEqual([]);
    const preview = postImportPreview('r', plan);
    // The photo shown twice is one picture, and one copy.
    expect([preview.pictures, preview.converted]).toEqual([4, 3]);
    // Where this computer has no converter for HEIC photos, the review leaves them out, saying why, before planning.
    const source = await readMarkdownFolder(dir, {});
    await leaveOutHeic(source.media, 'no converter here', async () => true);
    const without = planPostImport(site(), source);
    expect(without.posts[0].notes).toEqual(['2 pictures it shows (packet.heic and 1 more) were left out, each because no converter here.']);
    const left = postImportPreview('r', without);
    expect([left.pictures, left.converted, left.missingCount, left.missing.map((m) => [m.ref, m.problem, m.notFound])]).toEqual([
      2,
      1,
      2,
      [
        ['packet.heic', 'no converter here', undefined],
        ['./packet.heic', 'no converter here', undefined],
        ['photo.HEIF', 'no converter here', undefined]
      ]
    ]);
    // One whose bytes are not a HEIC photo's (a JPEG under that name) still comes in as itself.
    const some = await readMarkdownFolder(dir, {});
    await leaveOutHeic(some.media, 'no converter here', async (m) => !m.path!.endsWith('.HEIF'));
    const kept = postImportPreview('r', planPostImport(site(), some));
    expect([kept.pictures, kept.converted, kept.missingCount]).toEqual([3, 2, 1]);
  });
});

describe('featured pictures’ descriptions and gallery captions (#2229)', () => {
  const picture = (id: number, file: string, extra = '') =>
    `<wp:post_id>${id}</wp:post_id><wp:post_type>attachment</wp:post_type><wp:attachment_url><![CDATA[https://old.example/wp-content/uploads/2020/01/${file}]]></wp:attachment_url>${extra}`;
  const featured = (id: number) => meta('_thumbnail_id', String(id));
  const exportWith = (items: string[]) => {
    const path = wxr(items);
    mkdirSync(join(path, '..', 'wp-content/uploads/2020/01'), { recursive: true });
    for (const f of ['loaf.jpg', 'tart.jpg']) writeFileSync(join(path, '..', 'wp-content/uploads/2020/01', f), `picture ${f}`);
    return path;
  };

  it('keeps a WordPress featured picture’s description on the entry, and a gallery picture’s caption', async () => {
    const items = (loafAlt: string) => [
      picture(
        5000,
        'loaf.jpg',
        `${meta('_wp_attachment_image_alt', loafAlt)}<excerpt:encoded><![CDATA[Baked at <em>dawn</em> &amp; sold by &lt;noon&gt;]]></excerpt:encoded>`
      ),
      picture(
        5001,
        'tart.jpg',
        `<excerpt:encoded><![CDATA[<a href="https://credit.example/${'x'.repeat(1200)}">Photo credit</a> &#xE000;0&#xE001;]]></excerpt:encoded>`
      ),
      item(1, { ...published, title: 'Loaf' }, 'Text\n\n[gallery ids="5000,5001"]\n\n<pre><img src="x.jpg" alt="Code"></pre>') +
        featured(5000),
      item(2, { ...published, title: 'Tart' }, 'Text') + featured(5001)
    ];
    const source = await readWordPress(exportWith(items('A loaf  on\na board')), {});
    const [loaf, tart] = source.posts;
    expect(loaf.featuredAlt).toBe('A loaf on a board');
    expect(tart.featured).toBe('m2');
    expect(tart.featuredAlt).toBeUndefined();
    // The caption is the attachment's excerpt, as text: nothing in it is read as markup.
    // A caption's characters never stand in for the post's code (a mark only code may be).
    expect(loaf.body.slice(1, 3)).toEqual([
      { type: 'image', assetId: 'm1', alt: 'A loaf on a board', caption: 'Baked at dawn & sold by <noon>' },
      // A link's long address never takes its words with it.
      { type: 'image', assetId: 'm2', alt: '', caption: 'Photo credit 0' }
    ]);
    expect(loaf.body.filter(isImageBlock).length).toBe(2);
    const { after: first } = commit(site(), source);
    const entries = Object.values(first.collections.posts.entries);
    expect(entries.map((e) => [e.title, e.featuredImageAlt])).toEqual([
      ['Loaf', 'A loaf on a board'],
      ['Tart', undefined]
    ]);
    expect(entries[0].body.filter(isImageBlock).map((b) => b.caption)).toEqual(['Baked at dawn & sold by <noon>', 'Photo credit 0']);
    // A later import brings the description the source has now.
    const again = await readWordPress(exportWith(items('A rye loaf')), {}, undefined, knownPosts(first));
    const { after } = commit(structuredClone(first), again, 'update');
    expect(after.collections.posts.entries[entries[0].id].featuredImageAlt).toBe('A rye loaf');
    expect(after.collections.posts.entries[entries[1].id].featuredImageAlt).toBeUndefined();
    expect(validateState(after).filter((d) => d.severity === 'error')).toEqual([]);
    // The same picture, its description since removed at the source: the entry's goes too, back to the library's.
    const asset = first.collections.posts.entries[entries[0].id].featuredImage!;
    const bare = selectPlan(
      planPostImport(first, await readWordPress(exportWith(items('')), {}, undefined, knownPosts(first)), '2026-11-24'),
      'update'
    );
    const cleared = applyOperations(first, planOperations(bare, new Map(bare.media.map((m) => [m.key, asset])), [])).state;
    expect(cleared.collections.posts.entries[entries[0].id]).toMatchObject({ featuredImage: asset });
    expect(cleared.collections.posts.entries[entries[0].id].featuredImageAlt).toBeUndefined();
    // A featured picture the later export lacks keeps the entry's picture and its description.
    const lacking = await readWordPress(
      exportWith(items('A rye loaf').filter((i) => !i.includes('loaf.jpg'))),
      {},
      undefined,
      knownPosts(first)
    );
    expect(lacking.posts[0].featuredLost).toBe(true);
    const kept = selectPlan(planPostImport(first, lacking, '2026-11-24'), 'update');
    const keptState = applyOperations(first, planOperations(kept, new Map(kept.media.map((m) => [m.key, asset])), [])).state;
    expect(keptState.collections.posts.entries[entries[0].id]).toMatchObject({
      featuredImage: asset,
      featuredImageAlt: 'A loaf on a board'
    });
  });

  it('reads a Markdown post’s featured picture description from its frontmatter', async () => {
    const md = (settings: string) => `---\n${settings}\ndate: 2020-01-01\n---\nText`;
    const dir = mdFolder({
      'a.md': md('title: Beside\ncover: a.jpg\ncover_alt: The cover\nimage_alt: Not this one'),
      'b.md': md('title: Image alt\nimage: b.jpg\nimage_alt: "An image,   described"'),
      'c.md': md('title: Featured alt\nfeatured_image: c.jpg\nfeatured_image_alt: Featured'),
      'd.md': md('title: Plain alt\nthumbnail: d.jpg\nalt: Plain'),
      'e.md': md('title: None\nimage: e.jpg'),
      'f.md': md('title: No picture\nimage_alt: Nothing to describe'),
      // Another picture's description is never borrowed: `image_alt` is the hero's, not the cover's.
      'g.md': md('title: Two pictures\nimage: g.jpg\nimage_alt: The image\ncover: e.jpg\ncover_alt: The cover'),
      'h.md': md('title: Theirs\nimage: e.jpg\nhero: e.jpg\nhero_alt: The hero\nalt: Plain'),
      'i.md': md('title: Other name\ncover: e.jpg\nimage_alt: Named image\nalt: Plain'),
      // A YAML null is no picture, and no description.
      'j.md': md('title: Nulls\nimage: null\ncover: e.jpg\ncover_alt: ~\nalt: Plain'),
      ...Object.fromEntries(['a', 'b', 'c', 'd', 'e', 'g'].map((n) => [`${n}.jpg`, 'jpg']))
    });
    const source = await readMarkdownFolder(dir, {});
    expect(source.posts.map((p) => [p.title, p.featuredAlt])).toEqual([
      ['Beside', 'The cover'],
      ['Image alt', 'An image, described'],
      ['Featured alt', 'Featured'],
      ['Plain alt', 'Plain'],
      ['None', undefined],
      ['No picture', undefined],
      ['Two pictures', 'The image'],
      ['Theirs', 'Plain'],
      ['Other name', 'Named image'],
      ['Nulls', 'Plain']
    ]);
    const { after } = commit(site(), source);
    expect(Object.values(after.collections.posts.entries).map((e) => e.featuredImageAlt)).toEqual([
      'The cover',
      'An image, described',
      'Featured',
      'Plain',
      undefined,
      undefined,
      'The image',
      'Plain',
      'Named image',
      'Plain'
    ]);
  });

  it('reads Astro and Hugo frontmatter: heroImage, images, revision dates, canonical and noindex, and .html post links', async () => {
    const md = (settings: string, body = 'Text') => `---\n${settings}\ndate: 2020-01-01\n---\n${body}`;
    const dir = mdFolder({
      'astro.md': md(
        'title: Astro\nheroImage: ./hero.jpg\nheroImage_alt: Hero\nupdatedDate: 2021-02-03\ncanonicalUrl: https://Example.com/astro\nnoindex: true'
      ),
      'hugo.md': md('title: Hugo\nimages:\n  - hero.jpg\n  - other.jpg\nlastmod: 2021-05-06T10:00:00Z\ncanonical: not a url'),
      'jekyll.md': md('title: Jekyll\nlast_modified_at: 2022-07-08 10:00:00'),
      // A cover wins over a remote `images` entry, and `release.html.md` keeps its own name.
      'both.md': md('title: Both\ncover: hero.jpg\nimages: [https://example.com/share.jpg]'),
      'release.md': md('title: Release'),
      'release.html.md': md('title: Release html'),
      'links.md': md('title: Links', '[a](/2025/06/02/astro.html) [b](../hugo/index.html) [c](/blog/jekyll/) [d](/blog/release.html/)'),
      'hero.jpg': 'jpg',
      'other.jpg': 'jpg'
    });
    const source = await readMarkdownFolder(dir, {});
    const by = (t: string) => source.posts.find((p) => p.title === t)!;
    expect(by('Astro')).toMatchObject({
      updatedAt: '2021-02-03',
      featuredAlt: 'Hero',
      seo: { canonical: 'https://example.com/astro', noindex: true }
    });
    expect(by('Astro').featured).toBeTruthy();
    expect(by('Hugo').featured).toBeTruthy();
    expect(by('Both').featured).toBeTruthy();
    expect(by('Hugo').updatedAt).toBe('2021-05-06');
    expect(by('Hugo').seo).toBeUndefined();
    expect(by('Hugo').notes.join(' ')).toContain('canonical address (not a url) was left out');
    expect(by('Jekyll').updatedAt).toBe('2022-07-08');
    const linked = JSON.stringify(by('Links').body);
    expect(linked.match(/post:md:/g)?.length).toBe(4);
    expect(linked).toContain('post:md:release.html.md');
    const { after } = commit(site(), source);
    const entries = Object.values(after.collections.posts.entries);
    expect(entries.find((e) => e.title === 'Astro')).toMatchObject({ updatedAt: '2021-02-03' });
  });

  it('shortens a featured picture’s description to what an entry holds, and says so', async () => {
    const source = await readMarkdownFolder(
      mdFolder({
        'a.md': `---\ntitle: Long\ndate: 2020-01-01\nimage: a.jpg\nimage_alt: ${'word '.repeat(100)}\n---\nText`,
        'a.jpg': 'jpg'
      }),
      {}
    );
    const plan = planPostImport(site(), source, '2026-11-24');
    expect(TEXT_LIMITS.imageAlt).toBe(300);
    expect(plan.posts[0].featuredAlt).toBe(`${Array(60).fill('word').join(' ')}…`);
    expect(plan.posts[0].notes).toContain(`Its featured picture’s description was shortened to ${TEXT_LIMITS.imageAlt} characters.`);
  });
});

describe('updating the posts and pages of a WordPress export imported before (#2276)', () => {
  const page = (id: number, fields: Record<string, string>, body = '') =>
    `<wp:post_id>${id}</wp:post_id><wp:post_type>page</wp:post_type>${Object.entries(fields)
      .map(([k, v]) => `<${k}><![CDATA[${v}]]></${k}>`)
      .join('')}<content:encoded><![CDATA[${body}]]></content:encoded>`;
  const read = (file: string, s: ProjectState) => readWordPress(file, pages(s), undefined, knownPosts(s), true);
  const news = (status: string, link = 'https://old.example/2020/news/') =>
    item(1, { title: 'News', 'wp:post_name': 'news', link, 'wp:status': status, 'wp:post_date': '2030-01-01 00:00:00' }, '<p>Hello.</p>');
  const entryOf = (s: ProjectState) => Object.values(s.collections.posts.entries).find((e) => e.title === 'News')!;

  it('publishes a scheduled or draft post already here that the export now has published, and only when updating it', async () => {
    const s = site();
    const first = commit(s, await read(wxr([news('future')]), s)).after;
    const id = entryOf(first).id;
    expect(entryOf(first).draft).toBe(true);
    // A published post written since links to it.
    const again = await read(
      wxr([
        news('publish'),
        item(
          2,
          { title: 'Later', link: 'https://old.example/2020/later/', 'wp:status': 'publish', 'wp:post_date': '2020-02-01 00:00:00' },
          '<p>See <a href="https://old.example/2020/news/">the news</a>.</p>'
        )
      ]),
      first
    );
    const plan = planPostImport(first, again, '2026-11-24');
    expect(plan.posts.find((p) => p.title === 'Later')!.notes).toEqual([
      'It links to “News”, which is a draft unless the posts already here are updated: publish that post, or change the link, before the website is exported.'
    ]);
    const row = postImportPreview('r', plan).posts.find((p) => p.title === 'News')!;
    expect([row.draft, row.draftHere]).toEqual([false, true]);
    // Skipping it leaves it a draft; updating it publishes it, and its old address works at once.
    expect(findEntry(commit(first, again, 'skip').after, id)!.entry.draft).toBe(true);
    expect(selectPlan(plan, 'skip').postAddresses['/2020/news/']).toMatchObject({ pending: true });
    expect(selectPlan(plan, 'update').postAddresses['/2020/news/']).toEqual({ to: `/blog/${entryOf(first).slug}/`, entryId: id });
    const updated = commit(first, again, 'update').after;
    expect(findEntry(updated, id)!.entry.draft).toBe(false);
    // And one the export has as a draft again goes back to being one, its old address waiting for it.
    const redrafted = await read(wxr([news('draft')]), updated);
    expect(selectPlan(planPostImport(updated, redrafted, '2026-11-24'), 'update').postAddresses['/2020/news/']).toMatchObject({
      pending: true
    });
    expect(selectPlan(planPostImport(updated, redrafted, '2026-11-24'), 'skip').postAddresses['/2020/news/']).not.toHaveProperty('pending');
    expect(findEntry(commit(updated, redrafted, 'update').after, id)!.entry.draft).toBe(true);
  });

  it('keeps a Markdown folder’s post a draft that is one here, whatever the folder says', async () => {
    const dir = mkdtempSync(join(scratch, 'md-'));
    writeFileSync(join(dir, 'oats.md'), '---\ntitle: Oats\n---\nText.');
    const s = site();
    const first = commit(s, await readMarkdownFolder(dir, pages(s))).after;
    const e = Object.values(first.collections.posts.entries)[0];
    const drafted = applyOperations(first, [{ type: 'entry.update', collectionId: 'posts', entryId: e.id, draft: true }]).state;
    const updated = commit(drafted, await readMarkdownFolder(dir, pages(drafted)), 'update').after;
    expect(findEntry(updated, e.id)!.entry.draft).toBe(true);
  });

  it('keeps a post’s new permalink working when updating it, after every new address, and never when skipping it', async () => {
    const s = site();
    const first = commit(s, await read(wxr([news('publish')]), s)).after;
    const id = entryOf(first).id;
    const route = `/blog/${entryOf(first).slug}/`;
    const kept = (state: ProjectState) =>
      redirectRecords(state)
        .flatMap((r) => (r.entryId === id ? [r.from] : []))
        .sort();
    expect(kept(first)).toEqual(['/2020/news/']);
    // The same address again needs nothing.
    expect(planPostImport(first, await read(wxr([news('publish')]), first), '2026-11-24').posts[0]).not.toHaveProperty('redirectFrom');
    const renamed = await read(wxr([news('publish', 'https://old.example/2021/news-renamed/')]), first);
    const plan = planPostImport(first, renamed, '2026-11-24');
    expect(plan.posts[0].redirectFrom).toBe('/2021/news-renamed/');
    expect(postImportPreview('r', plan).redirects).toBe(0);
    expect(selectPlan(plan, 'skip').postAddresses).not.toHaveProperty('/2021/news-renamed/');
    expect(selectPlan(plan, 'update').postAddresses['/2021/news-renamed/']).toEqual({ to: route, entryId: id });
    expect(kept(commit(first, renamed, 'skip').after)).toEqual(['/2020/news/']);
    const updated = commit(first, renamed, 'update').after;
    expect(kept(updated)).toEqual(['/2020/news/', '/2021/news-renamed/']);
    // Updated again, nothing more to keep.
    expect(planPostImport(updated, renamed, '2026-11-24').posts[0]).not.toHaveProperty('redirectFrom');
    // A new page of the same export at that address keeps it: the post's goes, and says why.
    const taken = await read(
      wxr([
        news('publish', 'https://old.example/story/'),
        page(20, { title: 'About', 'wp:post_name': 'story', link: 'https://old.example/story/', 'wp:status': 'publish' }, '<p>Us.</p>')
      ]),
      first
    );
    const clash = planPostImport(first, taken, '2026-11-24');
    expect(clash.pages[0].route).toBe('/story/');
    expect(clash.posts[0].redirectFrom).toBeUndefined();
    expect(clash.posts[0].notes).toEqual(['Its old address (/story/) can’t keep working, because an imported page has that address.']);
    expect(postImportPreview('r', clash).redirectsLost).toBe(0);
    commit(first, taken, 'update');
  });

  it('updates a page already here in place: its title, heading, status, search settings and the text the import made, keeping sections of the author’s own', async () => {
    const s = site();
    const about = (fields: Record<string, string>, body: string, ...metas: string[]) =>
      page(20, { title: 'About', 'wp:post_name': 'story', link: 'https://old.example/story/', 'wp:status': 'publish', ...fields }, body) +
      metas.join('');
    const first = commit(s, await read(wxr([about({}, '<p>Old words.</p>')]), s)).after;
    const id = importedPageId('https://old.example', '20');
    expect(first.pages[id].rootIds.slice(1)).toEqual(['n_wptext1']);
    // The author adds a section of their own under the imported text.
    const own = applyOperations(first, [
      {
        type: 'node.insert',
        newNodeId: 'n_mine1',
        owner: { kind: 'page', id },
        componentId: 'content.text',
        props: { heading: 'Ours', body: 'Kept.' }
      }
    ] as EditOperation[]).state;
    const long = Array.from({ length: 4 }, (_, i) => `<p>${`part${i} `.repeat(1200)}</p>`).join('');
    const again = await read(
      wxr([about({ title: 'About us', 'wp:status': 'private' }, long, meta('_yoast_wpseo_title', 'About the bakery'))]),
      own
    );
    const plan = planPostImport(own, again, '2026-11-24');
    expect(postImportPreview('r', plan).update).toMatchObject({ posts: 0, pages: 1 });
    // Skipped, it stays as it is.
    expect(commit(own, again, 'skip').after.pages[id]).toEqual(own.pages[id]);
    const updated = commit(own, again, 'update').after;
    const p = updated.pages[id];
    expect([p.title, p.route, !!p.draft, p.seo.title]).toEqual(['About us', '/story/', true, 'About the bakery']);
    const node = (nid: string) => p.nodes[nid] as Extract<(typeof p.nodes)[string], { kind: 'instance' }>;
    expect(node(p.rootIds[0]).props.heading).toBe('About us');
    // Its text in two sections the import made, before the author's own, which stays.
    expect(p.rootIds.slice(1)).toEqual(['n_wptext1', 'n_wptext2', 'n_mine1']);
    expect(text(node('n_wptext1').props.body as RichText)[0]).toMatch(/^part0 /);
    expect(text(node('n_wptext2').props.body as RichText).at(-1)).toMatch(/^part3 /);
    expect(text(node('n_mine1').props.body as RichText)).toEqual(['Kept.']);
    // Shorter again: the section left over goes, and the author's stays.
    const short = commit(updated, await read(wxr([about({ title: 'About us' }, '<p>New words.</p>')]), updated), 'update').after.pages[id];
    expect(short.rootIds.slice(1)).toEqual(['n_wptext1', 'n_mine1']);
    expect(text((short.nodes.n_wptext1 as unknown as { props: { body: RichText } }).props.body)).toEqual(['New words.']);
    expect(short.draft).toBeFalsy();
  });

  it('updates the Home page keeping its heading as the author wrote it, and never puts over it what the export keeps private', async () => {
    const s = site();
    const welcome = (title: string, status: string, body: string) =>
      page(20, { title, 'wp:post_name': 'welcome', link: 'https://old.example/welcome/', 'wp:status': status }, body);
    const first = commit(s, await read(wxr([welcome('Welcome', 'publish', '<p>Hi.</p>')]), s)).after;
    const id = importedPageId('https://old.example', '20');
    const intro = first.pages[id].rootIds[0];
    const home = applyOperations(first, [
      { type: 'page.setHome', pageId: id },
      { type: 'instance.setProp', owner: { kind: 'page', id }, nodeId: intro, prop: 'heading', value: 'Hand-written' }
    ] as EditOperation[]).state;
    const heading = (state: ProjectState) => (state.pages[id].nodes[intro] as unknown as { props: { heading: string } }).props.heading;
    const body = (state: ProjectState) => text((state.pages[id].nodes.n_wptext1 as unknown as { props: { body: RichText } }).props.body);
    const updated = commit(home, await read(wxr([welcome('Welcome back', 'publish', '<p>Hello again.</p>')]), home), 'update').after;
    expect([updated.pages[id].title, heading(updated), body(updated)]).toEqual(['Welcome back', 'Hand-written', ['Hello again.']]);
    // Made private at the source: its secret text is never published as the Home page.
    const hidden = await read(wxr([welcome('Members only', 'private', '<p>Secret.</p>')]), updated);
    const plan = planPostImport(updated, hidden, '2026-11-24');
    expect(plan.pages[0].notes).toEqual([
      `It is the website’s Home page, which can’t be a draft, and ${hidden.pages![0].draftReason}: updating leaves it as it is.`
    ]);
    expect(postImportPreview('r', plan).update).toMatchObject({ pages: 0 });
    expect(commit(updated, hidden, 'update').after.pages[id]).toEqual(updated.pages[id]);
  });

  it('keeps a page’s new permalink deeper than a page can be, and at the blog’s address when the export brings no posts', async () => {
    const s = site();
    const story = (link: string) => page(25, { title: 'Story', 'wp:post_name': 'story', link, 'wp:status': 'publish' }, '<p>Words.</p>');
    const first = commit(s, await read(wxr([story('https://old.example/story/')]), s)).after;
    for (const at of ['/company/about/regions/africa/team/', '/blog/']) {
      const again = await read(wxr([story(`https://old.example${at}`)]), first);
      const plan = planPostImport(first, again, '2026-11-24');
      expect(plan.pages[0].redirectFrom).toBe(at);
      expect(redirectRecords(commit(first, again, 'update').after).map((r) => r.from)).toContain(at);
    }
    // A post's is checked as a new post's old address is: as deep as a page's (#5961), and no deeper than any old address.
    const posted = commit(s, await read(wxr([news('publish')]), s)).after;
    const at = async (path: string) => {
      const again = await read(wxr([news('publish', `https://old.example${path}`)]), posted);
      return { again, post: planPostImport(posted, again, '2026-11-24').posts[0] };
    };
    const deep = await at('/company/about/regions/africa/team/');
    expect(deep.post.redirectFrom).toBe('/company/about/regions/africa/team/');
    expect(redirectRecords(commit(posted, deep.again, 'update').after).map((r) => r.from)).toContain('/company/about/regions/africa/team/');
    expect((await at('/a/b/c/d/e/f/team/')).post.redirectFrom).toBe('/a/b/c/d/e/f/team/');
    const tooDeep = await at('/a/b/c/d/e/f/g/team/');
    expect(tooDeep.post.redirectFrom).toBeUndefined();
    expect(tooDeep.post.lostAddress).toBe('/a/b/c/d/e/f/g/team/');
  });

  it('leaves a text section the author wrapped or changed into another kind of section, and names new ones apart from every node', async () => {
    const s = site();
    const story = (body: string) =>
      page(21, { title: 'Story', 'wp:post_name': 'story', link: 'https://old.example/story/', 'wp:status': 'publish' }, body);
    const first = commit(s, await read(wxr([story('<p>Old.</p>')]), s)).after;
    const id = importedPageId('https://old.example', '21');
    // Its imported text changed into a section of another kind, keeping its name.
    const swapped = applyOperations(first, [
      { type: 'node.remove', owner: { kind: 'page', id }, nodeId: 'n_wptext1' },
      { type: 'node.insert', newNodeId: 'n_wptext1', owner: { kind: 'page', id }, componentId: 'faq.list' }
    ] as EditOperation[]).state;
    const again = await read(wxr([story('<p>New.</p>')]), swapped);
    const plan = planPostImport(swapped, again, '2026-11-24');
    expect(plan.pages[0].existing).toMatchObject({ textNodes: [], newTextNodes: ['n_wptext2'] });
    const p = commit(swapped, again, 'update').after.pages[id];
    // The author's section stays as it is; the text comes in after it, under a name of its own.
    expect(p.rootIds.slice(1)).toEqual(['n_wptext1', 'n_wptext2']);
    expect(swapped.components[(p.nodes.n_wptext1 as { definitionId: string }).definitionId].componentId).toBe('faq.list');
    expect(text((p.nodes.n_wptext2 as unknown as { props: { body: RichText } }).props.body)).toEqual(['New.']);
  });

  it('sets the heading of the introduction alone, never a section of the author’s that shows the same words', async () => {
    const s = site();
    const story = (title: string) =>
      page(22, { title, 'wp:post_name': 'tale', link: 'https://old.example/tale/', 'wp:status': 'publish' }, '<p>Words.</p>');
    const first = commit(s, await read(wxr([story('Tale')]), s)).after;
    const id = importedPageId('https://old.example', '22');
    const intro = first.pages[id].rootIds[0];
    const mine = applyOperations(first, [
      {
        type: 'node.insert',
        newNodeId: 'n_mine2',
        owner: { kind: 'page', id },
        index: 0,
        componentId: 'content.text',
        props: { heading: 'Tale', body: 'Ours.' }
      }
    ] as EditOperation[]).state;
    const p = commit(mine, await read(wxr([story('A longer tale')]), mine), 'update').after.pages[id];
    const heading = (nid: string) => (p.nodes[nid] as unknown as { props: { heading: string } }).props.heading;
    expect([heading('n_mine2'), heading(intro)]).toEqual(['Tale', 'A longer tale']);
  });

  it('keeps a page’s new permalink working when updating it, and never one the author let go of', async () => {
    const s = site();
    const story = (link: string) => page(23, { title: 'Story', 'wp:post_name': 'story', link, 'wp:status': 'publish' }, '<p>Words.</p>');
    const first = commit(s, await read(wxr([story('https://old.example/story/')]), s)).after;
    const id = importedPageId('https://old.example', '23');
    const moved = await read(wxr([story('https://old.example/our-story/')]), first);
    const plan = planPostImport(first, moved, '2026-11-24');
    expect(plan.pages[0].redirectFrom).toBe('/our-story/');
    expect(postImportPreview('r', plan).pageAddresses).toEqual({ kept: 0, pending: 0, lost: 0 });
    const kept = (state: ProjectState) => redirectRecords(state).flatMap((r) => (r.pageId === id ? [r.from] : []));
    expect(kept(commit(first, moved, 'skip').after)).toEqual([]);
    const updated = commit(first, moved, 'update').after;
    expect([updated.pages[id].route, kept(updated)]).toEqual(['/story/', ['/our-story/']]);
    expect(planPostImport(updated, moved, '2026-11-24').pages[0]).not.toHaveProperty('redirectFrom');
    // A post's address the author let go of after an export stays gone.
    const post = news('publish', 'https://old.example/2021/renamed/');
    const once = commit(first, await read(wxr([news('publish')]), first)).after;
    const e = entryOf(once);
    const dropped = { ...once, site: { ...once.site, droppedAddresses: [{ from: '/2021/renamed/', entryId: e.id }] } } as ProjectState;
    expect(planPostImport(dropped, await read(wxr([post]), dropped), '2026-11-24').posts[0]).not.toHaveProperty('redirectFrom');
  });

  it('keeps an imported page’s WordPress address working when the page moves before any export (#3092)', async () => {
    const s = site();
    const about = page(
      31,
      { title: 'About us', 'wp:post_name': 'about-us', link: 'https://old.example/about-us/', 'wp:status': 'publish' },
      '<p>Words.</p>'
    );
    const first = commit(s, await read(wxr([about]), s)).after;
    const id = importedPageId('https://old.example', '31');
    expect([first.pages[id].route, first.published?.pages ?? {}]).toEqual(['/about-us/', {}]);
    const kept = (state: ProjectState) => redirectRecords(state).flatMap((r) => (r.pageId === id ? [r.from] : []));
    const moved = applyOperations(first, [{ type: 'page.update', pageId: id, route: '/our-story/' }] as EditOperation[]).state;
    expect([moved.pages[id].route, kept(moved)]).toEqual(['/our-story/', ['/about-us/']]);
    // Moved again, the WordPress address still leads to where it is now, and the passing one is not kept.
    const again = applyOperations(moved, [{ type: 'page.update', pageId: id, route: '/company/' }] as EditOperation[]).state;
    expect(kept(again)).toEqual(['/about-us/']);
  });

  it('keeps no WordPress address the author let go of, nor one a page was never live at (#3092)', async () => {
    const s = site();
    const about = page(
      31,
      { title: 'About us', 'wp:post_name': 'about-us', link: 'https://old.example/about-us/', 'wp:status': 'publish' },
      '<p>Words.</p>'
    );
    const hidden = page(
      32,
      { title: 'Hidden', 'wp:post_name': 'hidden', link: 'https://old.example/hidden/', 'wp:status': 'private' },
      '<p>Words.</p>'
    );
    const first = commit(s, await read(wxr([about, hidden]), s)).after;
    const id = importedPageId('https://old.example', '31');
    const priv = importedPageId('https://old.example', '32');
    expect([first.pages[id].liveAddress, first.pages[priv].liveAddress]).toEqual(['/about-us/', undefined]);
    const kept = (state: ProjectState) => redirectRecords(state).map((r) => [r.from, r.pageId]);
    const step = (state: ProjectState, op: object) => applyOperations(state, [op] as EditOperation[]).state;
    // A page never live where it was imported (private at the source) keeps nothing.
    expect(kept(step(first, { type: 'page.update', pageId: priv, route: '/secret/' }))).toEqual([]);
    // Removed, the redirect stays gone, however the page leaves its old address again.
    const moved = step(first, { type: 'page.update', pageId: id, route: '/our-story/' });
    const removed = step(moved, { type: 'redirect.remove', from: '/about-us/' });
    expect(removed.site.droppedAddresses).toEqual([{ from: '/about-us/', pageId: id }]);
    const back = step(removed, { type: 'page.update', pageId: id, route: '/about-us/' });
    expect(kept(step(back, { type: 'page.update', pageId: id, route: '/company/' }))).toEqual([]);
    // Making it Home keeps it too, and a copy was never live anywhere.
    expect(kept(step(first, { type: 'page.setHome', pageId: id, keepOldAddress: true }))).toEqual([['/about-us/', id]]);
    const copy = step(first, { type: 'page.duplicate', pageId: id });
    const copyId = Object.keys(copy.pages).find((k) => !Object.hasOwn(first.pages, k))!;
    expect([copy.pages[id].liveAddress, copy.pages[copyId].liveAddress]).toEqual(['/about-us/', undefined]);
  });

  it('marks no page live at an address it was imported away from (#3092)', async () => {
    const s = site();
    const about = page(
      31,
      { title: 'About us', 'wp:post_name': 'about-us', link: 'https://old.example/about-us/', 'wp:status': 'publish' },
      '<p>Words.</p>'
    );
    // Its address taken here already, it lands elsewhere and was never live where it is.
    const clash = page(
      33,
      { title: 'Clash', 'wp:post_name': 'about', link: 'https://old.example/about/', 'wp:status': 'publish' },
      '<p>Words.</p>'
    );
    const first = commit(s, await read(wxr([about, clash]), s)).after;
    const clashed = first.pages[importedPageId('https://old.example', '33')];
    expect([
      first.pages[importedPageId('https://old.example', '31')].liveAddress,
      clashed.route === '/about/',
      clashed.liveAddress
    ]).toEqual(['/about-us/', false, undefined]);
  });

  it('gives an old category address a post already here now has to the category’s archive, skipping or updating it', async () => {
    const s = site();
    // Another post's link to a category's archive shows where the old site served them (#6294).
    const filed =
      '<category domain="category" nicename="soil"><![CDATA[Soil]]></category><category domain="category" nicename="clay"><![CDATA[Clay]]></category>';
    const first = commit(s, await read(wxr([news('publish')]), s)).after;
    const again = await read(
      wxr([
        news('publish', 'https://old.example/category/soil/'),
        item(
          2,
          { title: 'Dirt', link: 'https://old.example/2020/dirt/', 'wp:status': 'publish', 'wp:post_date': '2020-02-01 00:00:00' },
          '<p><a href="https://old.example/category/clay/">Clay</a>.</p>'
        ) + filed
      ]),
      first
    );
    const plan = planPostImport(first, again, '2026-11-24');
    expect(plan.posts[0].redirectFrom).toBeUndefined();
    expect(plan.posts[0].notes).toEqual([
      'Its old address (/category/soil/) can’t keep working, because it is the old address of a category’s or tag’s archive the import keeps.'
    ]);
    for (const mode of ['skip', 'update'] as const)
      expect(selectPlan(plan, mode).archiveRedirects.map((r) => r.from)).toEqual(['/category/soil/', '/category/clay/']);
    commit(first, again, 'update');
  });

  it('gives a numbered page of a post already here that is an old category’s address to the archive, keeping its own (#6222)', async () => {
    const s = site();
    const first = commit(s, await read(wxr([news('publish')]), s)).after;
    const broken = (link: string) =>
      item(
        1,
        { title: 'News', 'wp:post_name': 'news', link, 'wp:status': 'publish', 'wp:post_date': '2030-01-01 00:00:00' },
        '<p>One.</p><!--nextpage--><p>Two.</p><!--nextpage--><p>Three.</p>'
      );
    // Its address now the parent of a category's: page two of it is the archive's address too. Another post's link to a
    // category's archive shows where the old site served them (#6294).
    const filed =
      '<category domain="category" nicename="2"><![CDATA[Two]]></category><category domain="category" nicename="clay"><![CDATA[Clay]]></category>';
    const again = await read(
      wxr([
        broken('https://old.example/category/'),
        item(
          2,
          { title: 'Dirt', link: 'https://old.example/2020/dirt/', 'wp:status': 'publish', 'wp:post_date': '2020-02-01 00:00:00' },
          '<p><a href="https://old.example/category/clay/">Clay</a>.</p>'
        ) + filed
      ]),
      first
    );
    const plan = planPostImport(first, again, '2026-11-24');
    const post = plan.posts.find((p) => p.title === 'News')!;
    expect(post.addressRedirects).toEqual(['/category/3/']);
    expect(post.notes).toContain(
      'Its old address (/category/2/) can’t keep working, because it is the old address of a category’s or tag’s archive the import keeps.'
    );
    expect(selectPlan(plan, 'update').archiveRedirects.map((r) => r.from)).toContain('/category/2/');
    // Both kept, each once: the update goes through.
    const after = commit(first, again, 'update').after;
    expect((after.site.redirects ?? []).filter((r) => r.from === '/category/2/')).toHaveLength(1);
  });

  it('clears a noindex and a canonical address of a post already here that the export now says to list as its own', async () => {
    const s = site();
    const first = commit(s, await read(wxr([news('publish')]), s)).after;
    const id = entryOf(first).id;
    const set = applyOperations(first, [
      {
        type: 'entry.update',
        collectionId: 'posts',
        entryId: id,
        noindex: true,
        canonical: 'https://elsewhere.example/news/',
        seoTitle: 'Mine'
      }
    ]).state;
    const listed =
      item(
        1,
        {
          title: 'News',
          'wp:post_name': 'news',
          link: 'https://old.example/2020/news/',
          'wp:status': 'publish',
          'wp:post_date': '2030-01-01 00:00:00'
        },
        '<p>Hello.</p>'
      ) +
      meta('_yoast_wpseo_meta-robots-noindex', '2') +
      meta('_yoast_wpseo_canonical', 'https://old.example/2020/news/');
    const again = await read(wxr([listed]), set);
    expect(findEntry(commit(set, again, 'skip').after, id)!.entry.seo).toMatchObject({
      noindex: true,
      canonical: 'https://elsewhere.example/news/'
    });
    const seo = findEntry(commit(set, again, 'update').after, id)!.entry.seo ?? {};
    expect([seo.noindex ?? false, seo.canonical ?? '', seo.title]).toEqual([false, '', 'Mine']);
    // A new post said so takes nothing new.
    expect(postImportPreview('r', planPostImport(s, again, '2026-11-24')).searchSettings).toBe(0);
  });

  it('warns of a link to a post or page already here that updating makes a draft, by whatever address the link has', async () => {
    const s = site();
    const story = (status: string) =>
      page(24, { title: 'Story', 'wp:post_name': 'story', link: 'https://old.example/story/', 'wp:status': status }, '<p>Words.</p>');
    const first = commit(s, await read(wxr([news('publish'), story('publish')]), s)).after;
    const linker = item(
      3,
      { title: 'Links', link: 'https://old.example/2020/links/', 'wp:status': 'publish', 'wp:post_date': '2020-03-01 00:00:00' },
      '<p><a href="https://old.example/2020/news/">News</a> and <a href="https://old.example/story/">our story</a>.</p>'
    );
    const again = await read(wxr([news('private', 'https://old.example/2021/news/'), story('private'), linker]), first);
    const notes = planPostImport(first, again, '2026-11-24').posts.find((p) => p.title === 'Links')!.notes;
    expect(notes).toEqual([
      'It links to “News”, which updating the posts already here makes a draft: publish that post, or change the link, before the website is exported.',
      'It links to the page “Story”, which updating the pages already here makes a draft: publish that page, or change the link, before the website is exported.'
    ]);
  });
});

describe('an imported blog moved before the website is exported (#3093)', () => {
  it('keeps the addresses the old site had, retargeted, and mints none from the address it only had in the editor', async () => {
    const news = '<category domain="category" nicename="news"><![CDATA[News]]></category>';
    const source = await readWordPress(
      wxr([
        item(20, { ...published, 'wp:post_name': 'nitrate', link: 'https://old.example/blog/nitrate/' }) + news,
        item(21, { ...published, title: 'Phosphate', 'wp:post_name': 'phosphate', link: 'https://old.example/2020/01/phosphate/' }) + news
      ]),
      {}
    );
    const { after } = commit(site(), source);
    const byTitle = (title: string) => Object.values(after.collections.posts.entries).find((e) => e.title === title)!;
    // Where the old site had each post is kept with it: Nitrate's very address, and Phosphate's, kept by a redirect.
    expect(byTitle('Nitrate').imported).toMatchObject({ kind: 'wordpress', postId: '20', address: '/blog/nitrate/' });
    expect(byTitle('Phosphate').imported).toMatchObject({ kind: 'wordpress', postId: '21', address: '/2020/01/phosphate/' });
    const sources = (s: ProjectState) => (s.site.redirects ?? []).map((r) => r.from).sort();
    const before = sources(after);
    expect(before).toEqual(expect.arrayContaining(['/2020/01/phosphate/', '/category/news/']));
    const moved = applyOperations(after, [{ type: 'collection.update', collectionId: 'posts', route: '/journal/' }]).state;
    // Only Nitrate's old address joins them: nothing else under /blog/ was ever on a website.
    expect(sources(moved)).toEqual([...before, '/blog/nitrate/'].sort());
    const to = Object.fromEntries(resolveRedirects(moved, 'website').live.map((r) => [r.from, r.to]));
    expect(to['/blog/nitrate/']).toBe('/journal/nitrate/');
    expect(to['/2020/01/phosphate/']).toBe('/journal/phosphate/');
    expect(to['/category/news/']).toBe('/journal/category/news/');
    expect(to['/blog/category/news/']).toBeUndefined();
  });

  it('keeps an old site’s address the entry took for its own when it moves on again', async () => {
    const source = await readWordPress(
      wxr([item(22, { ...published, title: 'Hello', 'wp:post_name': 'hello', link: 'https://old.example/journal/hello/' })]),
      {}
    );
    const { after } = commit(site(), source);
    expect(after.site.redirects).toContainEqual({ from: '/journal/hello/', entryId: expect.any(String) });
    // At /journal/ the post has that address again; moved on to /notes/, it is kept working once more.
    const back = applyOperations(after, [{ type: 'collection.update', collectionId: 'posts', route: '/journal/' }]).state;
    expect((back.site.redirects ?? []).map((r) => r.from)).not.toContain('/journal/hello/');
    const on = applyOperations(back, [{ type: 'collection.update', collectionId: 'posts', route: '/notes/' }]).state;
    expect((on.site.redirects ?? []).filter((r) => r.entryId).map((r) => r.from)).toEqual(['/journal/hello/']);
  });
});

describe('how far a read has got (#3691)', () => {
  /** Each step's reports, in order: the steps in the order taken, and each moving on, never back. */
  const steps = (seen: ReadProgress[]) => {
    const order: string[] = [];
    for (const [i, p] of seen.entries()) {
      if (order.at(-1) !== p.phase) order.push(p.phase);
      const before = seen[i - 1];
      if (before?.phase === p.phase) expect(p.done).toBeGreaterThanOrEqual(before.done);
      if (p.total !== undefined) expect(p.done).toBeLessThanOrEqual(p.total);
    }
    return order;
  };

  it('a WordPress export says it is reading the file, its XML, sorting it out, its posts, then looking for their pictures', async () => {
    const seen: ReadProgress[] = [];
    const posts = Array.from({ length: 3 }, (_, i) =>
      item(
        i + 1,
        { ...published, title: `Post ${i}` },
        i ? '' : '<img src="https://old.example/wp-content/uploads/a.jpg"><img src="https://old.example/wp-content/uploads/b.jpg">'
      )
    );
    const file = wxr(posts);
    await readWordPress(file, {}, undefined, undefined, false, undefined, (p) => seen.push(p));
    expect(steps(seen)).toEqual(['file', 'parse', 'index', 'items', 'pictures']);
    const size = readFileSync(file).length;
    expect(seen.filter((p) => p.phase === 'file')).toEqual([
      { phase: 'file', done: 0 },
      { phase: 'file', done: size, total: size }
    ]);
    const of = (phase: string) => seen.filter((p) => p.phase === phase).map((p) => [p.done, p.total]);
    expect(of('index')).toEqual([
      [0, 3],
      [1, 3],
      [2, 3]
    ]);
    expect(of('items')).toEqual([
      [0, 3],
      [1, 3],
      [2, 3]
    ]);
    expect(of('pictures')).toEqual([
      [0, 2],
      [1, 2]
    ]);
  });

  it('a folder of Markdown posts says it is looking through the folder, reading the files, then the posts', async () => {
    const seen: ReadProgress[] = [];
    const dir = mdFolder({ 'a.md': '# A', 'b.md': '# B', 'sub/c.md': '# C' });
    // Empty folders are looked through too, and each is a step on.
    for (const e of ['e1', 'e2', 'e3']) mkdirSync(join(dir, e));
    await readMarkdownFolder(dir, {}, undefined, (p) => seen.push(p));
    expect(steps(seen)).toEqual(['folder', 'files', 'index', 'items']);
    const folder = seen.filter((p) => p.phase === 'folder').map((p) => p.done);
    expect(folder[0]).toBe(0);
    expect(new Set(folder).size).toBe(folder.length);
    expect(folder.length).toBeGreaterThanOrEqual(6);
    const of = (phase: string) => seen.filter((p) => p.phase === phase).map((p) => [p.done, p.total]);
    for (const phase of ['files', 'index', 'items'])
      expect(of(phase)).toEqual([
        [0, 3],
        [1, 3],
        [2, 3]
      ]);
  });

  it('a long XML text reports its parse as it goes, from inside it', () => {
    const marks: Array<[number, number]> = [];
    const text = `<root>${'<a>x</a>'.repeat(5000)}</root>`;
    parseXml(text, undefined, (done, total) => marks.push([done, total]));
    expect(marks.length).toBeGreaterThanOrEqual(4);
    expect(marks.every(([done, total]) => total === text.length && done > 0 && done < total)).toBe(true);
    for (const [i, [d]] of marks.entries()) if (i) expect(d).toBeGreaterThan(marks[i - 1][0]);
  });

  it('the reader sends a new step at once, and more of one at most every so often, never the same again', () => {
    let now = 0;
    const sent: ReadProgress[] = [];
    const report = throttledProgress(
      (p) => sent.push(p),
      () => now,
      250
    );
    report({ phase: 'parse', done: 0, total: 10 });
    // An earlier step is never sent.
    report({ phase: 'file', done: 5 });
    now = 100;
    // Too soon after the last.
    report({ phase: 'parse', done: 3, total: 10 });
    now = 300;
    // Not moving on.
    report({ phase: 'parse', done: 0, total: 10 });
    report({ phase: 'parse', done: 4, total: 10 });
    // Too soon again, but a new step.
    report({ phase: 'parse', done: 5, total: 10 });
    now = 310;
    report({ phase: 'items', done: 0, total: 2 });
    expect(sent).toEqual([
      { phase: 'parse', done: 0, total: 10 },
      { phase: 'parse', done: 4, total: 10 },
      { phase: 'items', done: 0, total: 2 }
    ]);
    // The steps' one order: sorting out comes before the posts, and the pictures after them, then a published page's
    // pictures downloaded for its review (#5395).
    expect(POST_READ_PHASES).toEqual([
      'file',
      'archive',
      'folder',
      'parse',
      'database',
      'keep',
      'files',
      'index',
      'items',
      'pictures',
      'download'
    ]);
    // A quarter of a second, unless told otherwise.
    const byDefault: ReadProgress[] = [];
    const clock = { t: 0 };
    const send = throttledProgress(
      (p) => byDefault.push(p),
      () => clock.t
    );
    send({ phase: 'files', done: 0 });
    clock.t = PROGRESS_EVERY_MS - 1;
    send({ phase: 'files', done: 1 });
    clock.t = PROGRESS_EVERY_MS;
    send({ phase: 'files', done: 2 });
    expect(byDefault.map((p) => p.done)).toEqual([0, 2]);
    expect(PROGRESS_EVERY_MS).toBe(250);
  });
});

describe('a Markdown copy’s byline (#4334)', () => {
  const A = 'au_ana12345';
  const B = 'au_ben12345';
  /** The bakery with two authors, Ben retired, and one post imported from a Markdown folder. */
  async function bakery() {
    const dir = mkdtempSync(join(scratch, 'byline-'));
    writeFileSync(join(dir, 'byline.md'), '---\ntitle: "Byline"\ndate: 2024-03-01\nauthor: Sam\n---\n\nHello.\n');
    const authors = applyOperations(site(), [
      { type: 'author.create', authorId: A, name: 'Ana Ruiz' },
      { type: 'author.create', authorId: B, name: 'Ben Ong' },
      { type: 'author.update', authorId: B, retired: true }
    ]).state;
    const { after } = commit(authors, await readMarkdownFolder(dir, pages(authors)));
    const id = Object.values(after.collections.posts.entries).find((e) => e.slug === 'byline')!.id;
    return { dir, authors, after, id };
  }
  const MIXED = [{ authorId: B }, { credit: '@handle; "Co"' }, { authorId: A }, { credit: 'Ana  Ruiz' }];
  /** The state with the post's byline `credits`, copied as Markdown over its file, and the folder read again. */
  async function copied(s: ProjectState, id: string, dir: string, credits: unknown[] = MIXED, edit = (t: string) => t) {
    const credited = applyOperations(s, [
      { type: 'entry.update', collectionId: 'posts', entryId: id, authors: credits }
    ] as EditOperation[]).state;
    writeFileSync(join(dir, 'byline.md'), edit(entryMarkdown(credited, 'posts', id)!.text));
    return { credited, source: await readMarkdownFolder(dir, pages(credited)) };
  }

  it('reads every name in order, each the site’s author only where the file says so', async () => {
    const { dir, after, id } = await bakery();
    const { source } = await copied(after, id, dir);
    expect(source.posts[0].credits).toEqual([
      { name: 'Ben Ong', authorId: B },
      { name: '@handle; "Co"' },
      { name: 'Ana Ruiz', authorId: A },
      { name: 'Ana  Ruiz' }
    ]);
    expect(source.posts[0].notes.join(' ')).not.toMatch(/frontmatter setting/);
    // A plain list of names stays names, however like the site's authors they are, `authors` before `author`.
    const read = async (front: string) => {
      writeFileSync(join(dir, 'byline.md'), `---\ntitle: "Byline"\n${front}\n---\n`);
      return (await readMarkdownFolder(dir, {})).posts[0];
    };
    expect((await read('authors: [Ana Ruiz, "Smith, Jane"]\nauthor: Sam')).credits).toEqual([
      { name: 'Ana Ruiz' },
      { name: 'Smith, Jane' }
    ]);
    expect((await read('author: [Ana Ruiz, Ben Ong]')).credits).toEqual([{ name: 'Ana Ruiz' }, { name: 'Ben Ong' }]);
    expect((await read('author: null')).credits).toBeUndefined();
    // A YAML null or a blank place names no one; a list naming no one leaves the byline to `author`.
    expect((await read('authors: [null, Ana]')).credits).toEqual([{ name: 'Ana' }]);
    expect((await read('authors: [" "]\nauthor: Sam')).credits).toEqual([{ name: 'Sam' }]);
    // A name compares as a credit does: its case and spacing changed, the place still holds the same author.
    const recased = await copied(after, id, dir, [{ authorId: A }], (t) => t.replace('author: "Ana Ruiz"', 'author: "ANA  ruiz"'));
    expect(recased.source.posts[0].credits).toEqual([{ name: 'ANA  ruiz', authorId: A }]);
    // A name written "null" is no one, but keeps its place, so the author after it is still the one at theirs.
    const nulled = await copied(after, id, dir, [{ credit: 'null' }, { authorId: A }]);
    expect(nulled.source.posts[0].credits).toEqual([{ name: 'Ana Ruiz', authorId: A }]);
  });

  it('credits the same people in the same order, imported again or into a new site with the same authors', async () => {
    const { dir, authors, after, id } = await bakery();
    const { source } = await copied(after, id, dir);
    // Updated in place: the copy's byline replaces the one there.
    const { after: updated } = commit(structuredClone(after), source, 'update');
    expect(updated.collections.posts.entries[id].authors).toEqual(MIXED);
    // Into the site before the post was imported: a new post, credited alike, the directory untouched.
    const { plan, after: fresh } = commit(authors, source);
    expect(plan.posts[0].notes).toEqual([]);
    expect(Object.values(fresh.collections.posts.entries).find((e) => e.slug === 'byline')!.authors).toEqual(MIXED);
    expect(fresh.authors).toEqual(authors.authors);
    // Renamed since the copy was made, the author is still the one credited.
    const renamed = applyOperations(after, [{ type: 'author.update', authorId: A, name: 'Ana Ruiz-Bell' }]).state;
    expect(commit(structuredClone(renamed), source, 'update').after.collections.posts.entries[id].authors).toEqual(MIXED);
  });

  it('credits by name an author the site lacks, or a byline edited since the copy, and says so', async () => {
    const { dir, after, id } = await bakery();
    const { source } = await copied(after, id, dir);
    // A site without those authors: every name as written, none of them added to its directory.
    const { plan, after: elsewhere } = commit(site(), source);
    expect(Object.values(elsewhere.collections.posts.entries).find((e) => e.slug === 'byline')!.authors).toEqual([
      { credit: 'Ben Ong' },
      { credit: '@handle; "Co"' },
      { credit: 'Ana Ruiz' }
    ]);
    expect(elsewhere.authors).toBeUndefined();
    // Ana as written is the name written out after her, which a byline credits once.
    expect(plan.posts[0].notes).toEqual([
      '2 names are credited as written: this site has no author profiles the file names for them.',
      'Its byline gives a name it already gave: each is credited once.'
    ]);
    const one = await copied(after, id, dir, [{ authorId: A }]);
    expect(commit(site(), one.source).plan.posts[0].notes).toEqual([
      '“Ana Ruiz” is credited as written: this site has no author profile the file names for them.'
    ]);
    // Names moved after the copy was made: the places the file gave no longer hold them, so they are names.
    const moved = await copied(after, id, dir, [{ authorId: A }, { credit: 'Cy' }], (t) =>
      t.replace('  - "Ana Ruiz"\n  - "Cy"', '  - "Cy"\n  - "Ana Ruiz"')
    );
    expect(moved.source.posts[0].credits).toEqual([{ name: 'Cy' }, { name: 'Ana Ruiz' }]);
    expect(moved.source.posts[0].notes).toContain(
      'A line of its siteorigin_author_profiles setting no longer matches a name in its byline, and was left out: the name is credited as written.'
    );
  });

  it('keeps a byline crediting the site’s authors when a source gives one name, and takes one the source gives in full', async () => {
    const { dir, after, id } = await bakery();
    const enriched = applyOperations(after, [
      { type: 'entry.update', collectionId: 'posts', entryId: id, authors: [{ authorId: A }, { credit: 'Cy' }] }
    ] as EditOperation[]).state;
    // The folder's own file still says "author: Sam": one name never replaces what was credited here.
    const plain = await readMarkdownFolder(dir, pages(enriched));
    const kept = commit(structuredClone(enriched), plain, 'update');
    expect(kept.plan.posts[0].existing?.keepCredits).toBe(true);
    expect(kept.after.collections.posts.entries[id].authors).toEqual([{ authorId: A }, { credit: 'Cy' }]);
    // A byline the file gives in full (several names) replaces it.
    writeFileSync(join(dir, 'byline.md'), '---\ntitle: "Byline"\ndate: 2024-03-01\nauthors: [Sam, Lee]\n---\n\nHello.\n');
    const full = commit(structuredClone(enriched), await readMarkdownFolder(dir, pages(enriched)), 'update');
    expect(full.after.collections.posts.entries[id].authors).toEqual([{ credit: 'Sam' }, { credit: 'Lee' }]);
    // And so does a copy naming one of the site's authors alone.
    const { source } = await copied(after, id, dir, [{ authorId: B }]);
    expect(commit(structuredClone(enriched), source, 'update').after.collections.posts.entries[id].authors).toEqual([{ authorId: B }]);
  });

  it('credits a byline it can’t take as given once each and the first 16 on a new post, and never over a post’s own', async () => {
    const { dir, after, id } = await bakery();
    const planned = async (front: string, s = site()) => {
      writeFileSync(join(dir, 'byline.md'), `---\ntitle: "Byline"\ndate: 2024-03-01\n${front}\n---\n\nHello.\n`);
      return planPostImport(s, await readMarkdownFolder(dir, pages(s)), '2026-11-24').posts[0];
    };
    // More names than an entry credits: the first 16.
    const names = Array.from({ length: 18 }, (_, i) => `Writer ${i}`);
    const crowded = await planned(`authors: [${names.join(', ')}]`);
    expect(crowded.credits).toEqual(names.slice(0, 16).map((credit) => ({ credit })));
    expect(crowded.notes).toEqual(['Its byline gives 18 names, more than a post credits: the first 16 are credited.']);
    // A name given again, in any case, is credited once, and said once for each time.
    const twice = await planned('authors: [Sam, sam, SAM, Lee]');
    expect(twice.credits).toEqual([{ credit: 'Sam' }, { credit: 'Lee' }]);
    expect(twice.notes).toEqual(['Its byline gives 2 names it already gave: each is credited once.']);
    // Two names that are one once shortened: the first, said as such.
    const long = 'A'.repeat(79);
    const cut = await planned(`authors: [${long} Jr, ${long} Sr, Lee]`);
    expect(cut.credits).toEqual([{ credit: `${'A'.repeat(79)}…` }, { credit: 'Lee' }]);
    expect(cut.notes).toEqual([
      'Its author’s name was shortened to 80 characters.',
      'A name in its byline is the same as another once shortened to 80 characters: only the first is credited.'
    ]);
    // A post already here keeps its own byline over any of those.
    const enriched = applyOperations(after, [
      { type: 'entry.update', collectionId: 'posts', entryId: id, authors: [{ authorId: A }, { credit: 'Cy' }] }
    ] as EditOperation[]).state;
    for (const [here, own] of [
      [enriched, [{ authorId: A }, { credit: 'Cy' }]],
      [after, [{ credit: 'Sam' }]]
    ] as const)
      for (const front of [`authors: [${names.join(', ')}]`, 'authors: [Sam, sam, Lee]', `authors: [${long} Jr, ${long} Sr]`]) {
        const p = await planned(front, here);
        expect(p.existing?.keepCredits, front).toBe(true);
        expect(p.notes, front).toContain('Updating the post keeps its own byline.');
        const { after: updated } = commit(structuredClone(here), await readMarkdownFolder(dir, pages(here)), 'update');
        expect(updated.collections.posts.entries[id].authors, front).toEqual(own);
      }
  });
});
