/**
 * A Notion page's own text synced into an entry (#5368): read when the mapping reads `body`, from each page's blocks
 * and the blocks inside them, page after page by cursor and paced as every request to Notion is, then turned into an
 * entry's text (headings, paragraphs, lists inside lists, quotes, code, bold, italic, code and web links). The read
 * stays within a fixed number of requests and levels of blocks, and fails whole when any part of a page's text will not
 * load, so no entry is written over with part of it. A fake Notion answers here, on a fake clock: the pace costs nothing.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runSync, type RunDeps } from '../../src/main/sources/run';
import { PictureError } from '../../src/main/sources/registry';
import { ADAPTERS } from '../../src/main/sources/adapters';
import { MAX_TEXT_DEPTH, MAX_TEXT_REQUESTS, readsPageText } from '../../src/main/sources/notion';
import { fieldValue, richTextOf } from '../../src/main/sources/mapping';
import { isNotionBlocks, isPortableText, isStrapiBlocks, notionBlocks, type LinkRead } from '../../src/main/sources/richtext';
import type { Fetch } from '../../src/main/sources/transport';
import {
  imageKey,
  textImages,
  unreadableImageId,
  type NormalizedRecord,
  type SyncReply,
  type SyncRequest
} from '../../src/main/sources/protocol';
import { recordHash } from '../../src/main/sources/hash';
import { NOTION_VERSION } from '@shared/notion-source';
import { withoutArticleForms } from '@shared/richtext';
import { MAX_CAPTION } from '@engine/values';
import type { SourceMapping } from '@shared/types';

const SECRET = 'ntn_5d4c3b2a1f0e9d8c7b6a';
const ID = '1f2e3d4c-5b6a-4978-8695-a4b3c2d1e0f9';
const ORIGIN = 'https://notion.test';
const pageId = (n: number) => `${String(n).padStart(8, '0')}-aaaa-4bbb-8ccc-dddddddddddd`;

/** A run of rich text as Notion sends it. */
const t = (content: string, o: { bold?: boolean; italic?: boolean; code?: boolean; link?: string } = {}) => ({
  type: 'text',
  text: { content, link: o.link ? { url: o.link } : null },
  annotations: { bold: !!o.bold, italic: !!o.italic, strikethrough: false, underline: false, code: !!o.code, color: 'default' },
  plain_text: content,
  href: o.link ?? null
});

/**
 * A block as the Notion reader gives it, the blocks inside it under its own details. `own` is a list of runs for a
 * block of words, or its details as they are.
 */
const nb = (type: string, own: unknown[] | Record<string, unknown> = {}, children?: unknown[]) => ({
  object: 'block',
  id: `${type}-${Math.random().toString(36).slice(2)}`,
  type,
  has_children: !!children?.length,
  in_trash: false,
  [type]: { ...(Array.isArray(own) ? { rich_text: own, color: 'default' } : own), ...(children ? { children } : {}) }
});

/** A Notion file's address, signed anew at each `read` (as Notion signs it for an hour), its path the file's own. */
const signedFile = (file: string, read: number) =>
  `https://prod-files-secure.s3.us-west-2.amazonaws.com/ws-1111/${file}/garden.png?X-Amz-Algorithm=AWS4-HMAC-SHA256` +
  `&X-Amz-Content-Sha256=UNSIGNED-PAYLOAD&X-Amz-Credential=ASIAEXAMPLE${read}%2F20261210%2Fus-west-2%2Fs3%2Faws4_request` +
  `&X-Amz-Date=20261210T0${read}0000Z&X-Amz-Expires=3600&X-Amz-Security-Token=tok${read}&X-Amz-Signature=deadbeef${read}` +
  `&X-Amz-SignedHeaders=host&x-id=GetObject`;

/** A picture block holding a file Notion keeps, as Notion sends it at `read`. */
const notionPicture = (id: string, file: string, read: number, caption: unknown[] = []) => ({
  ...nb('image', { type: 'file', file: { url: signedFile(file, read), expiry_time: `2026-12-10T0${read}:00:00.000Z` }, caption }),
  id
});

describe('a Notion page’s blocks as an entry’s text', () => {
  it('reads headings, paragraphs, quotes, code and dividers with their bold, italic, code and web links', () => {
    const read: LinkRead = { dropped: 0 };
    const blocks = [
      nb('heading_1', [t('Spring planting')]),
      nb('paragraph', [
        t('Sow '),
        t('early', { bold: true, italic: true }),
        t(' with '),
        t('these seeds', { link: 'https://example.com/seeds' }),
        t(', then run '),
        t('water()', { code: true })
      ]),
      nb('heading_2', [t('Beds')]),
      nb('heading_3', [t('Raised')]),
      nb('heading_4', [t('Later')]),
      nb('quote', [t('Patience.')]),
      nb('code', { rich_text: [t('plant(beans)\n'), t('  .water()')], language: 'javascript', caption: [] }),
      nb('code', { rich_text: [t('as it is')], language: 'plain text', caption: [] }),
      nb('divider'),
      // Left out: a page inside the page, a table, an equation.
      nb('child_page', { title: 'Another page' }),
      nb('table', { table_width: 2, has_column_header: true }),
      nb('equation', { expression: 'e=mc^2' })
    ];
    expect(richTextOf(blocks, undefined, read)).toEqual([
      { type: 'h2', spans: [{ text: 'Spring planting' }] },
      {
        type: 'p',
        spans: [
          { text: 'Sow ' },
          { text: 'early', strong: true, em: true },
          { text: ' with ' },
          { text: 'these seeds', link: { type: 'url', target: 'https://example.com/seeds' } },
          { text: ', then run ' },
          { text: 'water()', code: true }
        ]
      },
      { type: 'h2', spans: [{ text: 'Beds' }] },
      { type: 'h3', spans: [{ text: 'Raised' }] },
      { type: 'h4', spans: [{ text: 'Later' }] },
      { type: 'blockquote', spans: [{ text: 'Patience.' }] },
      { type: 'pre', spans: [{ text: 'plant(beans)\n  .water()' }], lang: 'javascript' },
      { type: 'pre', spans: [{ text: 'as it is' }] },
      { type: 'hr' }
    ]);
    expect(read.dropped).toBe(0);
  });

  it('keeps each picture where it is, a file Notion keeps known by its block and its file whatever it is signed with (#5369)', () => {
    const blocks = (read: number, file = 'file-1') => [
      nb('paragraph', [t('Before')]),
      notionPicture('img-1', file, read, [t('Our '), t('garden', { bold: true }), t(' ')]),
      nb('image', { type: 'external', external: { url: 'https://images.example/bed.jpg' }, caption: [] }),
      nb('toggle', [t('More')], [notionPicture('img-2', 'file-2', read)]),
      // A list item holds only words: its picture follows its list.
      nb('bulleted_list_item', [t('Item')], [notionPicture('img-3', 'file-3', read)]),
      // No address at all: nothing to show.
      nb('image', { type: 'file_upload', file_upload: { id: 'upload-1' }, caption: [] }),
      nb('paragraph', [t('After')])
    ];
    const first = notionBlocks(blocks(1));
    const named = expect.stringMatching(/^\$image:id:notion%3A[0-9a-f]{64}:https:\/\/prod-files-secure\.s3\.us-west-2\.amazonaws\.com\//);
    expect(first).toEqual([
      { type: 'p', spans: [{ text: 'Before' }] },
      { type: 'image', assetId: named, alt: '', caption: 'Our garden' },
      { type: 'image', assetId: '$image:https://images.example/bed.jpg', alt: '' },
      { type: 'p', spans: [{ text: 'More' }] },
      { type: 'image', assetId: named, alt: '' },
      { type: 'ul', items: [[{ text: 'Item' }]] },
      { type: 'image', assetId: named, alt: '' },
      { type: 'p', spans: [{ text: 'After' }] }
    ]);
    // Fetched from where Notion says the file is now, its signature and all.
    expect(textImages(first).map((i) => i.url)).toEqual([
      signedFile('file-1', 1),
      'https://images.example/bed.jpg',
      signedFile('file-2', 1),
      signedFile('file-3', 1)
    ]);
    const keys = (read: number, file?: string) => textImages(notionBlocks(blocks(read, file))).map(imageKey);
    // Read again at addresses signed anew, each picture is the one it was, and so is the text.
    expect(keys(2)).toEqual(keys(1));
    expect(new Set(keys(1)).size).toBe(4);
    const record = (read: number, file?: string): NormalizedRecord => ({
      externalId: 'p1',
      title: 'Post',
      body: notionBlocks(blocks(read, file))
    });
    expect(recordHash(record(2))).toBe(recordHash(record(1)));
    // Another file put in its block is another picture, and the text has changed.
    expect(keys(2, 'file-9')[0]).not.toBe(keys(1)[0]);
    expect(keys(2, 'file-9').slice(1)).toEqual(keys(1).slice(1));
    expect(recordHash(record(2, 'file-9'))).not.toBe(recordHash(record(1)));
    // The same file in another block, said of in the same words, is a picture of that block; in the same block, the same.
    const sameWords = [t('Our '), t('garden', { bold: true }), t(' ')];
    const alone = (block: string, read: number) =>
      textImages(notionBlocks([notionPicture(block, 'file-1', read, sameWords)])).map(imageKey);
    expect(alone('img-1', 2)).toEqual([keys(1)[0]]);
    expect(alone('img-4', 1)).not.toEqual([keys(1)[0]]);
  });

  it('puts the pictures inside a list’s items after the list, its numbering and depths kept, and cuts a long caption (#5369)', () => {
    const picture = (url: string, caption: unknown[] = []) =>
      nb('image', { type: 'external', external: { url: `https://images.example/${url}` }, caption });
    const blocks = [
      nb('numbered_list_item', [t('Dig')], [picture('dig.jpg'), nb('bulleted_list_item', [t('Deep')], [picture('deep.jpg')])]),
      nb('numbered_list_item', [t('Plant')], [nb('toggle', [t('How')], [picture('plant.jpg')])]),
      // Only where its blocks are, a synced block between a list's items never ends it.
      nb('synced_block', { synced_from: null }, [nb('numbered_list_item', [t('Water')], [picture('water.jpg')])]),
      nb('paragraph', [t('Done.')]),
      picture('long.jpg', [t('word '.repeat(80))]),
      nb('bulleted_list_item', [t('Last')], [picture('last.jpg')])
    ];
    const at = (file: string) => `$image:https://images.example/${file}`;
    const out = notionBlocks(blocks);
    expect(out.slice(0, -3)).toEqual([
      { type: 'ol', items: [[{ text: 'Dig' }]] },
      { type: 'ul', items: [[{ text: 'Deep' }]], depth: 1 },
      { type: 'ol', items: [[{ text: 'Plant\nHow' }], [{ text: 'Water' }]] },
      { type: 'image', assetId: at('dig.jpg'), alt: '' },
      { type: 'image', assetId: at('deep.jpg'), alt: '' },
      { type: 'image', assetId: at('plant.jpg'), alt: '' },
      { type: 'image', assetId: at('water.jpg'), alt: '' },
      { type: 'p', spans: [{ text: 'Done.' }] }
    ]);
    const [long, last, lastPicture] = out.slice(-3) as Array<{ type: string; assetId?: string; caption?: string }>;
    expect(long).toMatchObject({ type: 'image', assetId: at('long.jpg') });
    // Within the longest caption a picture has, cut at a word.
    expect(long.caption!.length).toBeLessThanOrEqual(MAX_CAPTION);
    expect(long.caption!.length).toBeGreaterThan(MAX_CAPTION - 10);
    expect(long.caption).toMatch(/^word( word)+…$/);
    expect(last).toEqual({ type: 'ul', items: [[{ text: 'Last' }]] });
    expect(lastPicture).toEqual({ type: 'image', assetId: at('last.jpg'), alt: '' });
  });

  it('puts a list’s pictures in the order they come, before whatever ends the list, and a caption without its signature (#5369)', () => {
    const picture = (url: string, caption: unknown[] = []) =>
      nb('image', { type: 'external', external: { url: `https://images.example/${url}` }, caption });
    const at = (file: string) => ({ type: 'image', assetId: `$image:https://images.example/${file}`, alt: '' });
    expect(
      notionBlocks([
        // The picture in the list inside the item comes first, as it does in Notion.
        nb('numbered_list_item', [t('One')], [nb('bulleted_list_item', [t('Inner')], [picture('a.jpg')]), picture('b.jpg')]),
        // A list of another kind is another list.
        nb('bulleted_list_item', [t('Other')], [picture('c.jpg')]),
        nb('heading_2', [t('Next')]),
        nb('numbered_list_item', [t('Two')], [picture('d.jpg')]),
        nb('divider'),
        nb('bulleted_list_item', [t('Three')], [picture('e.jpg')]),
        nb('quote', [t('Said')]),
        nb('bulleted_list_item', [t('Four')], [picture('f.jpg')]),
        nb('code', { rich_text: [t('dig()')], language: 'js' }),
        nb('to_do', { rich_text: [t('Five')], checked: false }, [picture('g.jpg')]),
        picture('h.jpg')
      ])
    ).toEqual([
      { type: 'ol', items: [[{ text: 'One' }]] },
      { type: 'ul', items: [[{ text: 'Inner' }]], depth: 1 },
      at('a.jpg'),
      at('b.jpg'),
      { type: 'ul', items: [[{ text: 'Other' }]] },
      at('c.jpg'),
      { type: 'h2', spans: [{ text: 'Next' }] },
      { type: 'ol', items: [[{ text: 'Two' }]] },
      at('d.jpg'),
      { type: 'hr' },
      { type: 'ul', items: [[{ text: 'Three' }]] },
      at('e.jpg'),
      { type: 'blockquote', spans: [{ text: 'Said' }] },
      { type: 'ul', items: [[{ text: 'Four' }]] },
      at('f.jpg'),
      { type: 'pre', spans: [{ text: 'dig()' }], lang: 'js' },
      { type: 'ul', items: [[{ text: '☐ Five' }]] },
      at('g.jpg'),
      at('h.jpg')
    ]);
    // A signed address in a caption loses its signature, and before the caption is cut: cut first, what was left of it
    // would no longer be known as one.
    const captionOf = (words: string) => (notionBlocks([picture('c.jpg', [t(words)])]) as Array<{ caption?: string }>)[0].caption;
    const unsigned = 'https://prod-files-secure.s3.us-west-2.amazonaws.com/ws-1111/file-c/garden.png?x-id=GetObject';
    expect(captionOf(`From ${signedFile('file-c', 1)}, as sent`)).toBe(`From ${unsigned}, as sent`);
    const long = `${'x'.repeat(140)} ${signedFile('file-c', 1)}`;
    expect(long.length).toBeGreaterThan(MAX_CAPTION);
    expect(captionOf(long)).toBe(`${'x'.repeat(140)} ${unsigned}`);
    // A caption that is only an address loses its signature whole, brackets in its name and all.
    const bracketed = signedFile('file-c', 1).replace('garden.png', 'garden[1](2).png');
    expect(captionOf(bracketed)).toBe(unsigned.replace('garden.png', 'garden[1](2).png'));
  });

  it('nests lists inside list items, keeps an item’s own paragraphs as its lines, and says whether a to-do is done', () => {
    const blocks = [
      nb(
        'bulleted_list_item',
        [t('Beans')],
        [
          nb('paragraph', [t('Climbing ones need a frame.')]),
          nb('numbered_list_item', [t('Dig')], [nb('bulleted_list_item', [t('Deep')])]),
          nb('numbered_list_item', [t('Plant')])
        ]
      ),
      nb('bulleted_list_item', [t('Peas')]),
      nb('numbered_list_item', [t('One')]),
      nb('numbered_list_item', [t('Two')]),
      nb('to_do', { rich_text: [t('Order seeds')], checked: true }),
      nb('to_do', { rich_text: [t('Water')], checked: false })
    ];
    expect(richTextOf(blocks, undefined)).toEqual([
      { type: 'ul', items: [[{ text: 'Beans\nClimbing ones need a frame.' }]] },
      { type: 'ol', items: [[{ text: 'Dig' }]], depth: 1 },
      { type: 'ul', items: [[{ text: 'Deep' }]], depth: 2 },
      { type: 'ol', items: [[{ text: 'Plant' }]], depth: 1 },
      { type: 'ul', items: [[{ text: 'Peas' }]] },
      { type: 'ol', items: [[{ text: 'One' }], [{ text: 'Two' }]] },
      { type: 'ul', items: [[{ text: '☑ Order seeds' }], [{ text: '☐ Water' }]] }
    ]);
  });

  it('keeps what a list item holds as its lines, so a quote, code or synced block inside it never ends its list', () => {
    const blocks = [
      nb(
        'numbered_list_item',
        [t('Prepare')],
        [
          nb('paragraph', [t('Clear the bed.')]),
          nb('paragraph', [t('Rake it level.')]),
          nb('quote', [t('Use gloves.')]),
          nb('code', { rich_text: [t('mix(soil,\n    compost)')], language: 'js' }),
          nb('numbered_list_item', [t('Mix')]),
          nb('synced_block', { synced_from: null }, [
            nb('numbered_list_item', [t('Count stock')]),
            nb('to_do', { rich_text: [t('Order seeds')], checked: false })
          ])
        ]
      ),
      nb('numbered_list_item', [t('Apply')]),
      nb('bulleted_list_item', [], [nb('paragraph', [t('Only a paragraph inside')])])
    ];
    expect(richTextOf(blocks, undefined)).toEqual([
      { type: 'ol', items: [[{ text: 'Prepare\nClear the bed.\nRake it level.\nUse gloves.\nmix(soil,\ncompost)' }]] },
      { type: 'ol', items: [[{ text: 'Mix' }], [{ text: 'Count stock' }]], depth: 1 },
      { type: 'ul', items: [[{ text: '☐ Order seeds' }]], depth: 1 },
      { type: 'ol', items: [[{ text: 'Apply' }]] },
      { type: 'ul', items: [[{ text: 'Only a paragraph inside' }]] }
    ]);
  });

  it('reads what toggles, callouts, folding headings, columns, synced blocks and tabs hold after their own words', () => {
    const blocks = [
      nb('toggle', [t('Details')], [nb('paragraph', [t('Hidden words')]), nb('quote', [t('And a quote')])]),
      nb('callout', { rich_text: [t('Note')], icon: { type: 'emoji', emoji: '💡' } }, [nb('bulleted_list_item', [t('Inside')])]),
      nb('heading_2', { rich_text: [t('Folds')], is_toggleable: true }, [nb('paragraph', [t('Under it')])]),
      nb('column_list', {}, [nb('column', {}, [nb('paragraph', [t('Left')])]), nb('column', {}, [nb('paragraph', [t('Right')])])]),
      nb('synced_block', { synced_from: null }, [nb('paragraph', [t('Shared')])]),
      nb('paragraph', [t('Then')], [nb('paragraph', [t('Indented')])]),
      // A set of tabs: each tab a paragraph naming it, holding its own blocks.
      nb('tab', {}, [nb('paragraph', [t('Summer')], [nb('bulleted_list_item', [t('Water daily')])]), nb('paragraph', [t('Winter')])])
    ];
    expect(richTextOf(blocks, undefined)).toEqual([
      { type: 'p', spans: [{ text: 'Details' }] },
      { type: 'p', spans: [{ text: 'Hidden words' }] },
      { type: 'blockquote', spans: [{ text: 'And a quote' }] },
      { type: 'p', spans: [{ text: 'Note' }] },
      { type: 'ul', items: [[{ text: 'Inside' }]] },
      { type: 'h2', spans: [{ text: 'Folds' }] },
      { type: 'p', spans: [{ text: 'Under it' }] },
      { type: 'p', spans: [{ text: 'Left' }] },
      { type: 'p', spans: [{ text: 'Right' }] },
      { type: 'p', spans: [{ text: 'Shared' }] },
      { type: 'p', spans: [{ text: 'Then' }] },
      { type: 'p', spans: [{ text: 'Indented' }] },
      { type: 'p', spans: [{ text: 'Summer' }] },
      { type: 'ul', items: [[{ text: 'Water daily' }]] },
      { type: 'p', spans: [{ text: 'Winter' }] }
    ]);
  });

  it('keeps a mention’s or a lost link’s words, counting each such link once however many runs it marks', () => {
    const read: LinkRead = { dropped: 0 };
    const mention = {
      type: 'mention',
      mention: { type: 'page', page: { id: pageId(9) } },
      annotations: { bold: false, italic: false, code: false },
      plain_text: 'Our guide',
      href: `https://app.notion.com/p/${pageId(9).replace(/-/g, '')}`
    };
    const preview = {
      type: 'mention',
      mention: { type: 'link_preview', link_preview: { url: 'https://example.com/post' } },
      annotations: { bold: false, italic: false, code: false },
      plain_text: 'a post',
      href: 'https://example.com/post'
    };
    /** A page mention Notion gives no address, as it does for a page the integration cannot open. */
    const untitled = (id: string) => ({
      type: 'mention',
      mention: { type: 'page', page: { id } },
      annotations: { bold: false, italic: false, code: false },
      plain_text: 'Untitled',
      href: null
    });
    // A link Notion keeps only in the text's own link, with no href beside it.
    const ownLink = { ...t('docs', { link: 'https://example.com/docs' }), href: null };
    // Words only in the text's content, and a link only in the href, its own link empty.
    const { plain_text: _, ...contentOnly } = t('kept');
    const hrefOnly = { ...t('site'), text: { content: 'site', link: { url: '' } }, href: 'https://example.com/site' };
    const blocks = [
      nb('paragraph', [
        t('See '),
        mention,
        t(', '),
        t('the other ', { link: '/0f1e2d3c4b5a69788796a5b4c3d2e1f0' }),
        t('page', { bold: true, link: '/0f1e2d3c4b5a69788796a5b4c3d2e1f0' }),
        t(', '),
        t('this', { link: 'javascript:alert(1)' }),
        t(', '),
        t('write ', { link: 'mailto:hi@example.com' }),
        t('to us', { italic: true, link: 'mailto:hi@example.com' }),
        t(' or read '),
        preview,
        t(', '),
        ownLink,
        t(', '),
        contentOnly,
        t(' '),
        hrefOnly,
        t('; '),
        untitled(pageId(7)),
        untitled(pageId(8)),
        t(' and '),
        t('again', { link: 'javascript:alert(1)' })
      ])
    ];
    expect(notionBlocks(blocks, read)).toEqual([
      {
        type: 'p',
        spans: [
          { text: 'See Our guide, the other ' },
          { text: 'page', strong: true },
          { text: ', this, ' },
          { text: 'write ', link: { type: 'email', target: 'hi@example.com' } },
          { text: 'to us', em: true, link: { type: 'email', target: 'hi@example.com' } },
          { text: ' or read ' },
          { text: 'a post', link: { type: 'url', target: 'https://example.com/post' } },
          { text: ', ' },
          { text: 'docs', link: { type: 'url', target: 'https://example.com/docs' } },
          { text: ', kept ' },
          { text: 'site', link: { type: 'url', target: 'https://example.com/site' } },
          { text: '; UntitledUntitled and again' }
        ]
      }
    ]);
    // The page mention, the link to another page of the workspace (over two runs), the script, the two pages with no
    // address (one each, though named alike), and the script again after other words.
    expect(read.dropped).toBe(6);
  });

  it('is told from Sanity’s and Strapi’s blocks, and read into a rich text field without an article’s forms', () => {
    const blocks = [
      nb('heading_1', [t('Title')]),
      nb('code', { rich_text: [t('x()')], language: 'js' }),
      nb('paragraph', [t('Run '), t('dig()', { code: true })])
    ];
    expect(isNotionBlocks(blocks)).toBe(true);
    expect(isPortableText(blocks)).toBe(false);
    expect(isStrapiBlocks(blocks)).toBe(false);
    expect(isNotionBlocks([{ type: 'paragraph', children: [{ type: 'text', text: 'Strapi' }] }])).toBe(false);
    expect(isNotionBlocks([{ _type: 'block', children: [] }])).toBe(false);
    // Without an ID it is no block Notion sent, whatever it says it is.
    expect(isNotionBlocks([{ object: 'block', type: 'paragraph', children: [{ type: 'text', text: 'Opening hours' }] }])).toBe(false);
    expect(richTextOf([{ object: 'block', type: 'paragraph', children: [{ type: 'text', text: 'Opening hours' }] }], undefined)).toEqual([
      { type: 'p', spans: [{ text: 'Opening hours' }] }
    ]);
    // A Notion block that would pass for Strapi's too is read as Notion's.
    const both = [{ ...nb('paragraph', [t('From Notion')]), children: [{ type: 'text', text: 'From Strapi' }] }];
    expect(isStrapiBlocks(both)).toBe(true);
    expect(richTextOf(both, undefined)).toEqual([{ type: 'p', spans: [{ text: 'From Notion' }] }]);
    const field = fieldValue(blocks, 'richtext');
    expect(field).toEqual(withoutArticleForms(notionBlocks(blocks)));
    expect(field).toEqual([
      { type: 'h3', spans: [{ text: 'Title' }] },
      { type: 'p', spans: [{ text: 'x()' }] },
      { type: 'p', spans: [{ text: 'Run dig()' }] }
    ]);
  });
});

describe('whether a mapping reads a page’s text', () => {
  it('is any path it names that starts at body, never a list’s cells inside its rows', () => {
    expect(readsPageText(undefined)).toBe(false);
    expect(readsPageText({ title: 'title' })).toBe(false);
    expect(readsPageText({ title: 'body.0.paragraph.rich_text.0.plain_text' })).toBe(true);
    expect(readsPageText({ body: 'body' })).toBe(true);
    expect(readsPageText({ body: 'body', bodyFormat: 'html' })).toBe(true);
    expect(readsPageText({ excerpt: 'body[0]' })).toBe(true);
    expect(readsPageText({ values: { story: 'body' } })).toBe(true);
    expect(readsPageText({ values: { steps: { path: 'body', fields: { text: 'paragraph.rich_text' } } } })).toBe(true);
    expect(readsPageText({ terms: { tags: 'body.0' } })).toBe(true);
    expect(readsPageText({ body: 'properties.body', excerpt: 'bodyText' })).toBe(false);
    expect(readsPageText({ values: { steps: { path: 'properties.Steps', fields: { text: 'body' } } } })).toBe(false);
  });
});

interface Seen {
  method: string;
  url: URL;
  headers: Record<string, string>;
  at: number;
}

/**
 * A fake Notion: its data source's pages in replies of `queryPer` to a query, and each page's or block's children in
 * replies of `per`, each but the last with a cursor of its own, every reply taking `latency` to come; `fail` answers a
 * request for a block's children instead.
 */
function fakeNotion(world: {
  pages: unknown[];
  children: Record<string, unknown[]>;
  per?: number;
  queryPer?: number;
  latency?: number;
  fail?: (id: string, at: number) => Response | undefined;
}) {
  const seen: Seen[] = [];
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const fetch: Fetch = async (address, init) => {
    const url = new URL(address);
    seen.push({ method: init.method, url, headers: init.headers, at: Date.now() });
    if (world.latency) await new Promise((r) => setTimeout(r, world.latency));
    if (init.headers.authorization !== `Bearer ${SECRET}`) return json({ object: 'error', code: 'unauthorized' }, 401);
    if (url.pathname === `/v1/data_sources/${ID}/query`) {
      const start = (JSON.parse(String(init.body ?? '{}')) as { start_cursor?: string }).start_cursor;
      const at = start ? Number(start.slice(2)) : 0;
      const per = world.queryPer ?? 100;
      const next = at + per < world.pages.length ? `q-${at + per}` : null;
      return json({ object: 'list', results: world.pages.slice(at, at + per), next_cursor: next, has_more: next !== null });
    }
    const m = /^\/v1\/blocks\/([^/]+)\/children$/.exec(url.pathname);
    if (!m) return json({ object: 'error', code: 'object_not_found' }, 404);
    const id = decodeURIComponent(m[1]);
    const cursor = url.searchParams.get('start_cursor');
    const at = cursor ? Number(cursor.split('@')[1]) : 0;
    const failed = world.fail?.(id, at);
    if (failed) return failed;
    if (!Object.hasOwn(world.children, id)) return json({ object: 'error', code: 'object_not_found' }, 404);
    const all = world.children[id];
    const per = world.per ?? 100;
    const next = at + per < all.length ? `${id.slice(0, 4)}@${at + per}` : null;
    return json({ object: 'list', results: all.slice(at, at + per), next_cursor: next, has_more: next !== null, type: 'block', block: {} });
  };
  return { fetch, seen, blockAsks: () => seen.filter((s) => s.url.pathname.startsWith('/v1/blocks/')) };
}

/** A Notion page of the data source, titled "Post n". */
const page = (n: number) => ({
  object: 'page',
  id: pageId(n),
  created_time: `2026-03-${String(n % 28 || 28).padStart(2, '0')}T09:00:00.000Z`,
  last_edited_time: '2026-03-30T10:30:00.000Z',
  in_trash: false,
  url: `https://www.notion.so/Post-${n}`,
  properties: { Name: { id: 'title', type: 'title', title: [t(`Post ${n}`)] } }
});

/**
 * Blocks as Notion sends them, each with an ID of its own (its parent's, then its place), the blocks inside each kept by
 * `children` for the fake to answer with (never inside the block itself, where Notion never puts them).
 */
function tree(children: Record<string, unknown[]>, parent: string, specs: Array<[string, unknown[] | Record<string, unknown>, Spec[]?]>) {
  children[parent] = specs.map(([type, own, kids], i) => {
    const id = `${parent}.${i}`;
    if (kids?.length) tree(children, id, kids);
    return {
      object: 'block',
      id,
      type,
      has_children: !!kids?.length,
      in_trash: false,
      [type]: Array.isArray(own) ? { rich_text: own, color: 'default' } : own
    };
  });
  return children;
}
type Spec = [string, unknown[] | Record<string, unknown>, Spec[]?];

const request = (more: Partial<SyncRequest> = {}): SyncRequest => ({
  id: 1,
  adapter: 'notion',
  config: { dataSourceId: ID, credentials: { token: { $secret: 'notion-token' } } },
  mapping: { body: 'body' },
  secrets: { 'notion-token': SECRET },
  known: {},
  ...more
});

/** A sync of the fake Notion, its clock run on until the sync is done. */
async function sync(
  fetch: Fetch,
  more: Partial<SyncRequest> = {},
  deps: Pick<RunDeps, 'checkHost'> & { fetchImage?: (url: string) => Promise<{ bytes: Uint8Array; mime: string }> } = {}
): Promise<SyncReply> {
  let done = false;
  const p = runSync(request(more), {
    adapters: ADAPTERS,
    env: { endpoints: { notion: ORIGIN } },
    fetch,
    fetchImage: async () => {
      throw new Error('no picture is fetched here');
    },
    ...deps
  }).finally(() => (done = true));
  while (!done) await vi.advanceTimersByTimeAsync(500);
  return p;
}

const records = (r: SyncReply): NormalizedRecord[] => {
  if (!r.ok) throw new Error(`${r.code}: ${r.detail}`);
  return r.records;
};

describe('a Notion source’s pages’ text', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('is read page after page by cursor, with the blocks inside blocks, paced, when the mapping reads body', async () => {
    const children = tree({}, pageId(1), [
      ['heading_1', [t('Spring')]],
      ['paragraph', [t('Sow '), t('early', { bold: true }), t('.')]],
      ['bulleted_list_item', [t('Beans')], [['numbered_list_item', [t('Dig')]]]],
      ['toggle', [t('More')], [['paragraph', [t('Hidden')]]]],
      ['quote', [t('Patience.')]]
    ]);
    tree(children, pageId(2), [['paragraph', [t('Second')]]]);
    const notion = fakeNotion({ pages: [page(1), page(2)], children, per: 2, queryPer: 1, latency: 200 });
    const start = Date.now();
    const out = records(await sync(notion.fetch));
    // The first request waits for nothing.
    expect(notion.seen[0].at - start).toBeLessThan(340);
    expect(notion.seen.filter((s) => s.method === 'POST').length).toBe(2);
    expect(out.map((r) => [r.title, r.body])).toEqual([
      [
        'Post 1',
        [
          { type: 'h2', spans: [{ text: 'Spring' }] },
          { type: 'p', spans: [{ text: 'Sow ' }, { text: 'early', strong: true }, { text: '.' }] },
          { type: 'ul', items: [[{ text: 'Beans' }]] },
          { type: 'ol', items: [[{ text: 'Dig' }]], depth: 1 },
          { type: 'p', spans: [{ text: 'More' }] },
          { type: 'p', spans: [{ text: 'Hidden' }] },
          { type: 'blockquote', spans: [{ text: 'Patience.' }] }
        ]
      ],
      ['Post 2', [{ type: 'p', spans: [{ text: 'Second' }] }]]
    ]);
    const asks = notion.blockAsks();
    expect(
      asks.map((s) => [s.method, s.url.pathname, s.url.searchParams.get('page_size'), s.url.searchParams.get('start_cursor')])
    ).toEqual([
      ['GET', `/v1/blocks/${pageId(1)}/children`, '100', null],
      ['GET', `/v1/blocks/${pageId(1)}/children`, '100', '0000@2'],
      ['GET', `/v1/blocks/${pageId(1)}/children`, '100', '0000@4'],
      ['GET', `/v1/blocks/${pageId(1)}.2/children`, '100', null],
      ['GET', `/v1/blocks/${pageId(1)}.3/children`, '100', null],
      ['GET', `/v1/blocks/${pageId(2)}/children`, '100', null]
    ]);
    for (const s of asks) expect(s.headers).toMatchObject({ authorization: `Bearer ${SECRET}`, 'notion-version': NOTION_VERSION });
    // Every request after the first starts its turn after the one before it started, as Notion asks: the time a reply
    // took counts towards the wait, never on top of it.
    for (let i = 1; i < notion.seen.length; i++) {
      expect(notion.seen[i].at - notion.seen[i - 1].at).toBeGreaterThanOrEqual(340);
      expect(notion.seen[i].at - notion.seen[i - 1].at).toBeLessThan(340 + 200);
    }
  });

  it('is read for a rich text field that reads body too, without an article’s forms', async () => {
    const children = tree({}, pageId(1), [
      ['heading_1', [t('Spring')]],
      ['code', { rich_text: [t('dig()')], language: 'js' }],
      ['tab', {}, [['paragraph', [t('Summer')], [['paragraph', [t('Water daily')]]]]]]
    ]);
    const notion = fakeNotion({ pages: [page(1)], children });
    const out = records(await sync(notion.fetch, { mapping: { values: { story: 'body' } }, fields: { story: 'richtext' } }));
    expect(out[0].body).toBeUndefined();
    expect(out[0].values).toEqual({
      story: [
        { type: 'h3', spans: [{ text: 'Spring' }] },
        { type: 'p', spans: [{ text: 'dig()' }] },
        { type: 'p', spans: [{ text: 'Summer' }] },
        { type: 'p', spans: [{ text: 'Water daily' }] }
      ]
    });
  });

  it('is never asked for when nothing reads body, nor by a read the assistant inspects, nor for a converter', async () => {
    const children = tree({}, pageId(1), [['paragraph', [t('Words')]]]);
    const notion = fakeNotion({ pages: [page(1)], children });
    for (const mapping of [undefined, { body: 'properties.Body' }, { excerpt: 'bodyText' }] as Array<SourceMapping | undefined>) {
      expect(records(await sync(notion.fetch, { mapping }))[0].body).toBeUndefined();
    }
    expect((await sync(notion.fetch, { mode: 'inspect' })).ok).toBe(true);
    // A converter's records are its own, whatever mapping the source also has.
    const converted = await sync(notion.fetch, {
      converter: 'export function convert(items) { return items.map((p) => ({ externalId: p.id, title: p.title })); }'
    });
    expect(records(converted).map((r) => r.title)).toEqual(['Post 1']);
    expect(notion.seen.length).toBe(5);
    expect(notion.blockAsks()).toEqual([]);
  });

  it('reads a page’s pictures as Notion signs them, keyed by their blocks, and fails a picture that names no address (#5369)', async () => {
    const children = tree({}, pageId(1), [
      ['paragraph', [t('Beds')]],
      ['image', { type: 'file', file: { url: signedFile('file-1', 1), expiry_time: '2026-12-10T01:00:00.000Z' }, caption: [t('Ours')] }],
      ['toggle', [t('More')], [['image', { type: 'external', external: { url: 'https://images.example/bed.jpg' } }]]]
    ]);
    const notion = fakeNotion({ pages: [page(1)], children });
    // A Test fetches no picture, and reads its address as a sync would.
    const [r] = records(await sync(notion.fetch, { mode: 'sample' }));
    expect(r.body).toEqual([
      { type: 'p', spans: [{ text: 'Beds' }] },
      { type: 'image', assetId: expect.stringMatching(/^\$image:id:notion%3A[0-9a-f]{64}:https:/), alt: '', caption: 'Ours' },
      { type: 'p', spans: [{ text: 'More' }] },
      { type: 'image', assetId: '$image:https://images.example/bed.jpg', alt: '' }
    ]);
    expect(textImages(r.body).map((i) => i.url)).toEqual([signedFile('file-1', 1), 'https://images.example/bed.jpg']);
    // A picture block that names no address for its file (as a file attached through Notion's API is written to it,
    // never as it is read back) fails the read, rather than leave the picture out of the text without a word. One whose
    // address is no web address is a broken picture, left out by the sync (#5656).
    for (const image of [
      { type: 'file_upload', file_upload: { id: 'upload-1' } },
      { type: 'file', file: { expiry_time: '2026-12-10T01:00:00.000Z' } },
      { type: 'external', external: { url: '  ' } },
      { type: 'external', external: { url: `https://images.example/${'a'.repeat(4096)}.jpg` } },
      { type: 'external', external: 'pictures/polytunnel.jpg' },
      'image'
    ]) {
      tree(children, pageId(1), [['image', image as Record<string, unknown>]]);
      expect(await sync(fakeNotion({ pages: [page(1)], children }).fetch, { mode: 'sample' })).toMatchObject({
        ok: false,
        code: 'invalid',
        detail: 'Notion sent a picture in a page’s text that names no address for its file'
      });
    }
  });

  it('leaves out a picture whose address is no web address, as Notion’s Markdown import writes one it found no file for, and syncs the rest (#5656)', async () => {
    const broken: Array<['file' | 'external', string]> = [
      ['external', 'pictures/polytunnel.jpg'],
      ['file', 'pictures/shed.jpg'],
      // Spelled as a picture in text that says who it is, and as a web address WHATWG would read: still only an address.
      ['external', 'id:other:https://images.example/bed.jpg'],
      ['external', 'https:images.example/bed.jpg'],
      ['external', 'notion://nowhere'],
      ['external', 'https://'],
      ['external', 'https://?size=2']
    ];
    const pictures = (urls: Array<['file' | 'external', string]>): Spec[] =>
      urls.map(([kind, url]): Spec => ['image', { type: kind, [kind]: { url } }]);
    const children = tree({}, pageId(1), [
      ['paragraph', [t('Beds')]],
      ...pictures(broken),
      ['image', { type: 'external', external: { url: 'https://images.example/bed.jpg' } }]
    ]);
    tree(children, pageId(2), [['paragraph', [t('Second')]]]);
    const asked: string[] = [];
    const fetchImage = async (url: string) => {
      asked.push(url);
      return { bytes: new Uint8Array([1, 2, 3]), mime: 'image/png' };
    };
    // A host this computer's network will not vouch for is refused, as the app's own check refuses it.
    const hosts: string[] = [];
    const checkHost = async (url: string) => (hosts.push(url), url.startsWith('https://images.example/') ? null : 'a host refused');
    const reply = await sync(fakeNotion({ pages: [page(1), page(2)], children }).fetch, {}, { fetchImage });
    const out = records(reply);
    expect(out.map((r) => r.title)).toEqual(['Post 1', 'Post 2']);
    // The broken pictures stay in the page's text, where the sync names its post as one written without them.
    expect(textImages(out[0].body).map((i) => i.url)).toEqual([...broken.map(([, url]) => url), 'https://images.example/bed.jpg']);
    // Each known as a picture no sync fetches, by its address.
    expect(textImages(out[0].body).map((i) => i.id)).toEqual([...broken.map(([, url]) => unreadableImageId(url)), undefined]);
    expect(reply.ok && reply.missingImages).toEqual(broken.map(([, url]) => `id:${unreadableImageId(url)}`));
    expect(reply.ok && reply.missingImages && reply.missingImages[0]).toMatch(/^id:unreadable:[0-9a-f]{64}$/);
    expect(reply.ok && reply.images.map((i) => i.key)).toEqual(['url:https://images.example/bed.jpg']);
    // Never fetched: only the picture at a web address is.
    expect(asked).toEqual(['https://images.example/bed.jpg']);
    // A Test says nothing of them either, nor asks after their hosts: a sync would not fail over them.
    const tested = await sync(fakeNotion({ pages: [page(1)], children }).fetch, { mode: 'sample' }, { checkHost });
    expect(records(tested)[0].title).toBe('Post 1');
    expect(hosts).toEqual(['https://images.example/bed.jpg']);

    // One that holds a secret is refused whole, in a Test as in a sync, though it would never be fetched.
    tree(
      children,
      pageId(1),
      pictures([['external', `pictures/${SECRET.slice(0, 6)}%${SECRET.charCodeAt(6).toString(16)}${SECRET.slice(7)}.jpg`]])
    );
    for (const mode of ['sample', 'sync'] as const)
      expect(await sync(fakeNotion({ pages: [page(1)], children }).fetch, { mode }, { fetchImage, checkHost })).toMatchObject({
        ok: false,
        code: 'image',
        detail: 'a picture’s address holds a secret'
      });

    // Nor does one say the network is up: with no picture's host answering, the sync fails as the network being down.
    tree(children, pageId(1), [
      ...pictures([['external', 'pictures/polytunnel.jpg']]),
      ['image', { type: 'external', external: { url: 'https://images.example/bed.jpg' } }]
    ]);
    const down = await sync(
      fakeNotion({ pages: [page(1)], children }).fetch,
      {},
      {
        fetchImage: async () => {
          throw new PictureError('network', 'a picture’s host could not be reached', true);
        }
      }
    );
    expect(down).toMatchObject({ ok: false, code: 'network' });
    // With only pictures that have no web address, the page lands without them.
    tree(children, pageId(1), pictures([['external', 'pictures/polytunnel.jpg']]));
    expect(await sync(fakeNotion({ pages: [page(1)], children }).fetch, {}, { fetchImage })).toMatchObject({
      ok: true,
      images: [],
      missingImages: [`id:${unreadableImageId('pictures/polytunnel.jpg')}`]
    });
  });

  it(`reads blocks ${MAX_TEXT_DEPTH} levels deep, and fails a page whose blocks go deeper, never asking for them`, async () => {
    /** Items inside items, `levels` of them, the deepest holding one more when `more`. */
    const nested = (levels: number, more: boolean): Spec[] => {
      let spec: Spec = ['bulleted_list_item', [t(`Level ${levels}`)], more ? [['paragraph', [t('Too deep')]]] : undefined];
      for (let l = levels - 1; l >= 1; l--) spec = ['bulleted_list_item', [t(`Level ${l}`)], [spec]];
      return [spec];
    };
    const fits = fakeNotion({ pages: [page(1)], children: tree({}, pageId(1), nested(MAX_TEXT_DEPTH, false)) });
    const body = records(await sync(fits.fetch))[0].body ?? [];
    expect(body.map((b) => ('depth' in b ? (b.depth ?? 0) : 0))).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    expect(fits.blockAsks().length).toBe(MAX_TEXT_DEPTH);

    const deep = fakeNotion({ pages: [page(1)], children: tree({}, pageId(1), nested(MAX_TEXT_DEPTH, true)) });
    const r = await sync(deep.fetch);
    expect(r).toMatchObject({ ok: false, code: 'too-large' });
    expect(!r.ok && r.detail).toContain(`more than ${MAX_TEXT_DEPTH} levels deep`);
    expect(deep.blockAsks().length).toBe(MAX_TEXT_DEPTH);

    // Toggles inside toggles count their levels as list items do.
    const toggles = (more: boolean): Spec[] => {
      let spec: Spec = ['toggle', [t(`Level ${MAX_TEXT_DEPTH}`)], more ? [['paragraph', [t('Too deep')]]] : undefined];
      for (let l = MAX_TEXT_DEPTH - 1; l >= 1; l--) spec = ['toggle', [t(`Level ${l}`)], [spec]];
      return [spec];
    };
    const flat = fakeNotion({ pages: [page(1)], children: tree({}, pageId(1), toggles(false)) });
    expect((records(await sync(flat.fetch))[0].body ?? []).length).toBe(MAX_TEXT_DEPTH);
    const over = fakeNotion({ pages: [page(1)], children: tree({}, pageId(1), toggles(true)) });
    expect(await sync(over.fetch)).toMatchObject({ ok: false, code: 'too-large' });
    expect(over.blockAsks().length).toBe(MAX_TEXT_DEPTH);
  });

  it('reads a synced copy’s blocks from the block it copies, and fails when Notion will not give them', async () => {
    const children = tree({}, pageId(1), [
      ['paragraph', [t('Before')]],
      ['synced_block', { synced_from: { type: 'block_id', block_id: 'original-block' } }],
      // A second copy of the same block beside the first is read again, never taken for one copying itself.
      ['synced_block', { synced_from: { type: 'block_id', block_id: 'original-block' } }]
    ]);
    children['original-block'] = tree({}, 'original-block', [['paragraph', [t('Shared words')]]])['original-block'];
    const notion = fakeNotion({ pages: [page(1)], children });
    expect(records(await sync(notion.fetch))[0].body).toEqual([
      { type: 'p', spans: [{ text: 'Before' }] },
      { type: 'p', spans: [{ text: 'Shared words' }] },
      { type: 'p', spans: [{ text: 'Shared words' }] }
    ]);
    expect(notion.blockAsks().map((s) => s.url.pathname)).toEqual([
      `/v1/blocks/${pageId(1)}/children`,
      '/v1/blocks/original-block/children',
      '/v1/blocks/original-block/children'
    ]);

    delete children['original-block'];
    const r = await sync(fakeNotion({ pages: [page(1)], children }).fetch);
    expect(r).toMatchObject({ ok: false, code: 'failed' });
    expect(!r.ok && r.detail).toContain('connect the integration to the page they are on');

    // One that copies a block it is inside is said, never read round and round.
    const round = tree({}, pageId(1), [
      ['toggle', [t('Outer')], [['synced_block', { synced_from: { type: 'block_id', block_id: `${pageId(1)}.0` } }]]]
    ]);
    const looping = fakeNotion({ pages: [page(1)], children: round });
    expect(await sync(looping.fetch)).toMatchObject({ ok: false, code: 'invalid' });
    expect(looping.blockAsks().map((s) => s.url.pathname)).toEqual([
      `/v1/blocks/${pageId(1)}/children`,
      `/v1/blocks/${pageId(1)}.0/children`
    ]);
  });

  it('fails the whole read when any block’s children will not load or cannot be read, so no entry gets part of its text', async () => {
    const make = () =>
      tree(
        tree({}, pageId(1), [
          ['bulleted_list_item', [t('Beans')], [['paragraph', [t('Runner')]]]],
          ['paragraph', [t('After')]]
        ]),
        pageId(2),
        [['paragraph', [t('Second')]]]
      );
    const item = `${pageId(1)}.0`;
    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    const list = (...results: unknown[]) => json({ object: 'list', results, next_cursor: null, has_more: false });
    const block = (type: string) => ({ object: 'block', id: `${item}.0`, type, has_children: false });
    const cases: Array<[(id: string) => Response | undefined, string, string?]> = [
      [(id) => (id === item ? json({ object: 'error', code: 'internal_server_error' }, 500) : undefined), 'network'],
      [(id) => (id === item ? json({ object: 'error', code: 'object_not_found' }, 404) : undefined), 'failed', 'a page’s text'],
      [
        (id) => (id === item ? json({ object: 'list', results: [{ object: 'block', type: 'paragraph' }], has_more: false }) : undefined),
        'invalid'
      ],
      [(id) => (id === item ? json({ object: 'list', results: [], has_more: true, next_cursor: null }) : undefined), 'invalid'],
      [(id) => (id === item ? json({ object: 'list', results: [] }) : undefined), 'invalid'],
      // A block that does not say whether it holds others, words that are no list of runs, a synced copy naming nothing.
      [(id) => (id === item ? list({ object: 'block', id: 'x', type: 'toggle', toggle: { rich_text: [] } }) : undefined), 'invalid'],
      [(id) => (id === item ? list({ ...block('quote'), quote: { rich_text: { plain_text: 'Updated' } } }) : undefined), 'invalid'],
      [
        (id) => (id === item ? list({ ...block('synced_block'), synced_block: { synced_from: { type: 'block_id' } } }) : undefined),
        'invalid'
      ]
    ];
    for (const [fail, code, detail] of cases) {
      const notion = fakeNotion({ pages: [page(1), page(2)], children: make(), fail });
      const r = await sync(notion.fetch);
      expect(r).toMatchObject({ ok: false, code });
      if (detail) expect(!r.ok && r.detail).toContain(detail);
      // It stops at the request that failed: the next page's text is never asked for.
      expect(notion.blockAsks().map((s) => s.url.pathname)).toEqual([`/v1/blocks/${pageId(1)}/children`, `/v1/blocks/${item}/children`]);
    }
  });

  it(`fails as too large before reading any page’s text when its pages alone need more than ${MAX_TEXT_REQUESTS} requests`, async () => {
    const pages = Array.from({ length: MAX_TEXT_REQUESTS - 1 }, (_, i) => page(i + 1));
    const notion = fakeNotion({ pages, children: {} });
    const r = await sync(notion.fetch);
    expect(r).toMatchObject({ ok: false, code: 'too-large' });
    expect(!r.ok && r.detail).toContain('take body out of its mapping');
    expect(notion.seen.length).toBe(2);
    expect(notion.blockAsks()).toEqual([]);
    // The same pages without their text sync.
    expect(records(await sync(notion.fetch, { mapping: {} })).length).toBe(MAX_TEXT_REQUESTS - 1);
    // One page fewer, with nothing in them, is every request a read may make, and syncs.
    const fewer = pages.slice(1);
    const fits = fakeNotion({ pages: fewer, children: Object.fromEntries(fewer.map((p) => [p.id, []])) });
    expect(records(await sync(fits.fetch)).length).toBe(MAX_TEXT_REQUESTS - 2);
    expect(fits.seen.length).toBe(MAX_TEXT_REQUESTS);
  });

  it(`stops at the ${MAX_TEXT_REQUESTS}th request, never sending the one past it`, async () => {
    const children = tree(
      {},
      pageId(1),
      Array.from({ length: MAX_TEXT_REQUESTS + 10 }, (_, i): Spec => ['paragraph', [t(`Line ${i}`)]])
    );
    tree(children, pageId(2), [['paragraph', [t('Second')]]]);
    const notion = fakeNotion({ pages: [page(1), page(2)], children, per: 1 });
    const r = await sync(notion.fetch);
    expect(r).toMatchObject({ ok: false, code: 'too-large' });
    expect(notion.seen.length).toBe(MAX_TEXT_REQUESTS);
  });
});
