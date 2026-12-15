/**
 * Posts (#395): a collection entry's text is an article, with section headings (h2) and library pictures with captions
 * between its paragraphs. Only entries hold them; the pictures count as uses of their library image (Assets lists and
 * replaces them, a used image cannot be removed), Project health checks them, and the post's page renders them.
 */
import { describe, expect, it } from 'vitest';
import type { AltReview, AssetRecord, EntryDoc, ProjectState, RichText } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations, assetUsages } from '@pipeline/apply';
import { normalizeRichText, MAX_ENTRY_CHARS } from '@engine/values';
import { EngineError } from '@engine/tree';
import { imageUses } from '@engine/image-uses';
import { validateState } from '@pipeline/validate';
import {
  cleanBlocks,
  escapeLineStart,
  isRichBlock,
  parseRichText,
  richTextToMarkdown,
  richTextToPlain,
  spanRuns,
  toRichText
} from '@shared/richtext';
import { generateEntry, resolveRichText } from '@generator/index';
import { todayDate } from '@shared/dates';
import { RICHTEXT_SVELTE } from '@generator/runtime-files';
import { blocksFromDom } from '../../src/renderer/src/lib/richtext';
import { readField, fieldKey, placeOf } from '@shared/held';
import { duplicatePostOps, newPostOps, postCounts, postRows, postsCollection, type PostFilter } from '../../src/renderer/src/lib/posts';
import { imageUseRows } from '../../src/renderer/src/lib/asset-uses';
import { altChecks } from '../../src/renderer/src/lib/alt-review';
import { readAltReviews } from '../../src/renderer/src/lib/alt-review-saved';
import { altStillToCheck } from '@engine/alt-review';

const image = (id: string, altSuggestion?: string): AssetRecord => ({
  id,
  name: `Photo ${id}`,
  file: `static/assets/${id}-1a2b3c4d.png`,
  mime: 'image/png',
  bytes: 10,
  hash: `hash-${id}`,
  kind: 'image',
  createdAt: '2026-01-01T00:00:00.000Z',
  width: 1200,
  height: 800,
  ...(altSuggestion ? { altSuggestion } : {})
});
const doc = (id: string): AssetRecord => ({
  id,
  name: `Guide ${id}`,
  file: `static/assets/${id}-1a2b3c4d.pdf`,
  mime: 'application/pdf',
  bytes: 10,
  hash: `hash-${id}`,
  kind: 'document',
  createdAt: '2026-01-01T00:00:00.000Z'
});

const run = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops).state;

function blog(): ProjectState {
  const s = createStarterState('business', 'Riverside Studio', false);
  s.assets.assets.img_a = image('img_a', 'A potter at the wheel');
  s.assets.assets.img_b = image('img_b', 'Bowls drying on a shelf');
  s.assets.assets.doc_a = doc('doc_a');
  return run(
    s,
    { type: 'collection.create', collectionId: 'posts' },
    {
      type: 'entry.create',
      collectionId: 'posts',
      entryId: 'en_spring',
      title: 'Spring open studio',
      publishedAt: '2027-03-02',
      draft: false
    },
    {
      type: 'entry.create',
      collectionId: 'posts',
      entryId: 'en_winter',
      title: 'Winter hours',
      publishedAt: '2026-11-14',
      authors: [{ credit: 'Ana' }]
    }
  );
}

const ARTICLE: RichText = [
  { type: 'p', spans: [{ text: 'We open the doors.' }] },
  { type: 'h2', spans: [{ text: 'At the workshop' }] },
  { type: 'image', assetId: 'img_a', alt: 'Two potters glazing', caption: 'Saturday at the studio.' },
  { type: 'ul', items: [[{ text: 'Clay' }], [{ text: 'Glaze', strong: true }]] },
  { type: 'image', assetId: 'img_b', alt: '', decorative: true }
];

const withBody = (s: ProjectState, body: unknown, entryId = 'en_spring') =>
  run(s, { type: 'entry.update', collectionId: 'posts', entryId, body });

describe('article text', () => {
  it('reads pictures as blocks of their own, with a description and a caption collapsed to one line', () => {
    expect(isRichBlock({ type: 'image', assetId: 'img_a', alt: '' })).toBe(true);
    expect(isRichBlock({ type: 'image', alt: 'no picture' })).toBe(false);
    expect(isRichBlock({ type: 'image', assetId: 7, alt: '' })).toBe(false);
    // Each field is what it claims to be, so a hand-damaged picture is reported, never read.
    expect(isRichBlock({ type: 'image', assetId: 'img_a', alt: 7 })).toBe(false);
    expect(isRichBlock({ type: 'image', assetId: 'img_a', alt: '', caption: 3 })).toBe(false);
    expect(isRichBlock({ type: 'image', assetId: 'img_a', alt: '', decorative: 'yes' })).toBe(false);
    expect(isRichBlock({ type: 'h2', spans: [] })).toBe(true);
    const clean = cleanBlocks([
      { type: 'image', assetId: 'img_a', alt: '  Two\n potters ', caption: ' Saturday  at the studio. ', decorative: true },
      { type: 'image', assetId: 'img_b', alt: 'x', caption: '   ' },
      { type: 'image', assetId: '', alt: 'gone' }
    ]);
    expect(clean).toEqual([
      { type: 'image', assetId: 'img_a', alt: 'Two potters', caption: 'Saturday at the studio.', decorative: true },
      { type: 'image', assetId: 'img_b', alt: 'x' }
    ]);
    expect(spanRuns(clean[0])).toEqual([]);
    expect(toRichText(ARTICLE)).toEqual(ARTICLE);
  });

  it('reads "## " as a section heading only in an article, and escapes a paragraph that starts with it', () => {
    expect(parseRichText('## Hours', { markdown: true })).toEqual([{ type: 'p', spans: [{ text: '## Hours' }] }]);
    expect(parseRichText('## Hours', { markdown: true, articles: true })).toEqual([{ type: 'h2', spans: [{ text: 'Hours' }] }]);
    expect(parseRichText('##Hours', { markdown: true, articles: true })).toEqual([{ type: 'p', spans: [{ text: '##Hours' }] }]);
    expect(parseRichText('## Hours', { articles: true })).toEqual([{ type: 'p', spans: [{ text: '## Hours' }] }]);
    const md = richTextToMarkdown([{ type: 'p', spans: [{ text: '## not a heading' }] }], {});
    expect(md).toBe('\\## not a heading');
    expect(parseRichText(md, { markdown: true, articles: true })).toEqual([{ type: 'p', spans: [{ text: '## not a heading' }] }]);
    expect(escapeLineStart('### x')).toBe('\\### x');
  });

  it('says a picture in words by its caption, else its description, and in the text form as an image line', () => {
    expect(richTextToPlain(ARTICLE)).toBe('We open the doors.\n\nAt the workshop\n\nSaturday at the studio.\n\nClay\nGlaze');
    const bare: RichText = [
      { type: 'image', assetId: 'img_a', alt: 'A kiln' },
      { type: 'image', assetId: 'img_b', alt: 'Hidden words', decorative: true }
    ];
    expect(richTextToPlain(bare)).toBe('A kiln');
    expect(richTextToMarkdown(bare, {})).toBe('![A kiln](asset:img_a)\n\n![](asset:img_b)');
    const md = richTextToMarkdown(ARTICLE, {});
    expect(md).toContain('## At the workshop');
    expect(md).toContain('![Two potters glazing](asset:img_a "Saturday at the studio.")');
    expect(md).toContain('![](asset:img_b)');
  });
});

describe('entry text in the project', () => {
  it('keeps section headings and pictures in an entry', () => {
    const s = withBody(blog(), ARTICLE);
    expect(s.collections.posts.entries.en_spring.body).toEqual(ARTICLE);
    // Written as text too: "## " is a heading there.
    const t = withBody(blog(), '## Hours\nOpen late on Fridays.');
    expect(t.collections.posts.entries.en_spring.body).toEqual([
      { type: 'h2', spans: [{ text: 'Hours' }] },
      { type: 'p', spans: [{ text: 'Open late on Fridays.' }] }
    ]);
  });

  it('refuses section headings and pictures anywhere but an entry', () => {
    const s = blog();
    expect(() => normalizeRichText([{ type: 'h2', spans: [{ text: 'x' }] }], s, 'Text')).toThrow(/collection entry/);
    expect(() => normalizeRichText([{ type: 'image', assetId: 'img_a', alt: 'x' }], s, 'Text')).toThrow(/collection entry/);
    // A component's text keeps reading "## " as words.
    expect(normalizeRichText('## Hours', s, 'Text')).toEqual([{ type: 'p', spans: [{ text: '## Hours' }] }]);
  });

  it('refuses a picture that is not a library image, or a caption over its limit', () => {
    const s = blog();
    expect(() => withBody(s, [{ type: 'image', assetId: 'img_gone', alt: '' }])).toThrow(EngineError);
    expect(() => withBody(s, [{ type: 'image', assetId: 'doc_a', alt: '' }])).toThrow(/not an image/);
    expect(() => withBody(s, [{ type: 'image', assetId: 'img_a', alt: '', caption: 'x'.repeat(301) }])).toThrow(/caption/);
    expect(
      withBody(s, [{ type: 'image', assetId: 'img_a', alt: '', caption: 'x'.repeat(300) }]).collections.posts.entries.en_spring.body
    ).toHaveLength(1);
    expect(() => withBody(s, [{ type: 'image', assetId: 'img_a', alt: 7 }])).toThrow(EngineError);
    expect(() => withBody(s, [{ type: 'image', assetId: 'img_a', alt: '', caption: 4 }])).toThrow(EngineError);
    // Stored as the page shows it: one line, and no empty caption.
    const t = withBody(s, [{ type: 'image', assetId: 'img_a', alt: ' Two\n potters ', caption: ' ' }]);
    expect(t.collections.posts.entries.en_spring.body).toEqual([{ type: 'image', assetId: 'img_a', alt: 'Two potters' }]);
  });

  it('gives an entry room for a long article, and a component its own smaller limit', () => {
    const s = blog();
    const long = Array.from({ length: 60 }, (_, i) => `Paragraph ${i} ${'word '.repeat(80)}`.trim());
    const chars = long.join('').length;
    expect(chars).toBeGreaterThan(20000);
    expect(chars).toBeLessThan(MAX_ENTRY_CHARS);
    expect(withBody(s, long).collections.posts.entries.en_spring.body).toHaveLength(60);
    expect(() => normalizeRichText(long, s, 'Text')).toThrow(/too long/);
  });

  it('holds a 20,000-word long read, and refuses text past what a post holds', () => {
    const s = blog();
    // 168 paragraphs of about 120 words: 20,160 words, near 120,000 characters.
    const read = Array.from({ length: 168 }, (_, i) => `Part ${i} ${'harbour light over water '.repeat(30)}`.trim());
    expect(read.join(' ').split(' ').length).toBeGreaterThanOrEqual(20_000);
    // Past what a post used to hold, so the long read is what is being tested.
    expect(read.join('').length).toBeGreaterThan(100_000);
    const body = withBody(s, read).collections.posts.entries.en_spring.body;
    expect(body.map((b) => ('spans' in b ? b.spans.map((sp) => sp.text).join('') : ''))).toEqual(read);
    expect(() => withBody(s, ['x'.repeat(MAX_ENTRY_CHARS + 1)])).toThrow(/too long/);
  });
});

describe('pictures in posts as uses of the library', () => {
  it('counts each picture, featured or in the text, and keeps a used image from being removed', () => {
    const s = run(withBody(blog(), ARTICLE), {
      type: 'entry.update',
      collectionId: 'posts',
      entryId: 'en_winter',
      featuredImage: 'img_a',
      body: [{ type: 'image', assetId: 'img_a', alt: 'Again' }]
    });
    expect(assetUsages(s).img_a).toBe(3);
    expect(assetUsages(s).img_b).toBe(1);
    expect(() => run(s, { type: 'asset.remove', assetId: 'img_b' })).toThrow(EngineError);
  });

  it('numbers the pictures of a post as its text shows them, and lists picture fields too', () => {
    const s0 = withBody(blog(), [
      { type: 'image', assetId: 'img_b', alt: 'Other' },
      { type: 'image', assetId: 'img_a', alt: 'First' },
      { type: 'p', spans: [{ text: 'Between' }] },
      { type: 'image', assetId: 'img_a', alt: 'Second' }
    ]);
    const s = run(
      s0,
      {
        type: 'collection.update',
        collectionId: 'posts',
        fields: { cover: { type: 'image', label: 'Cover', default: { assetId: 'img_a', alt: '' } } }
      },
      { type: 'entry.update', collectionId: 'posts', entryId: 'en_winter', values: { cover: { assetId: 'img_a', alt: 'Snow' } } }
    );
    const rows = imageUseRows(s, 'img_a').filter((r) => r.icon === 'post');
    expect(rows.map((r) => [r.where, r.what])).toEqual([
      ['Posts', 'Cover: starting picture for new entries'],
      ['Spring open studio', 'Picture 2 in the text'],
      ['Spring open studio', 'Picture 3 in the text'],
      ['Winter hours', 'Cover']
    ]);
    expect(rows.map((r) => r.post)).toEqual([
      undefined,
      { collectionId: 'posts', entryId: 'en_spring', n: 2 },
      { collectionId: 'posts', entryId: 'en_spring', n: 3 },
      { collectionId: 'posts', entryId: 'en_winter' }
    ]);
    expect(new Set(rows.map((r) => r.key)).size).toBe(4);
  });

  it('lists the uses in Assets by post, and opens the post from each', () => {
    const s = run(withBody(blog(), ARTICLE), { type: 'entry.update', collectionId: 'posts', entryId: 'en_winter', featuredImage: 'img_a' });
    const uses = imageUses(s, 'img_a').filter((u) => u.entry);
    expect(uses.map((u) => u.entry)).toEqual([
      { collectionId: 'posts', entryId: 'en_spring', title: 'Spring open studio', field: 'body', n: 1 },
      { collectionId: 'posts', entryId: 'en_winter', title: 'Winter hours', field: 'featured' }
    ]);
    // Changed only with every other use: no place a replacement in some places can name.
    expect(uses.every((u) => u.target === null)).toBe(true);
    const rows = imageUseRows(s, 'img_a').filter((r) => r.post);
    expect(rows.map((r) => [r.where, r.what, r.post])).toEqual([
      ['Spring open studio', 'Picture 1 in the text', { collectionId: 'posts', entryId: 'en_spring', n: 1 }],
      ['Winter hours', 'Featured image', { collectionId: 'posts', entryId: 'en_winter' }]
    ]);
    expect(new Set(imageUseRows(s, 'img_a').map((r) => r.key)).size).toBe(imageUseRows(s, 'img_a').length);
  });

  it('replaces a picture in a post with every other use, its suggested description following, its own kept', () => {
    const s0 = withBody(blog(), [
      { type: 'image', assetId: 'img_a', alt: 'A potter at the wheel' },
      { type: 'image', assetId: 'img_a', alt: 'My own words', caption: 'Kept' }
    ]);
    const s = run(s0, { type: 'asset.replace', assetId: 'img_a', withAssetId: 'img_b' });
    expect(s.collections.posts.entries.en_spring.body).toEqual([
      { type: 'image', assetId: 'img_b', alt: 'Bowls drying on a shelf' },
      { type: 'image', assetId: 'img_b', alt: 'My own words', caption: 'Kept' }
    ]);
    expect(assetUsages(s).img_a).toBeUndefined();
  });

  it('changes pictures in posts only with every other use, keeping a decorative one and a kept description as they are', () => {
    const start = withBody(blog(), [
      { type: 'image', assetId: 'img_a', alt: 'A potter at the wheel' },
      { type: 'image', assetId: 'img_a', alt: 'Shown as nothing', decorative: true },
      { type: 'image', assetId: 'img_b', alt: 'Unrelated' }
    ]);
    const page = start.site.homePageId;
    // Placed on a page too, so a replacement can choose that place alone.
    const s0 = run(start, { type: 'page.update', pageId: page, socialImage: 'img_a' } as EditOperation);
    expect(s0.pages[page].seo.socialImage).toBe('img_a');
    const some = run(s0, { type: 'asset.replace', assetId: 'img_a', withAssetId: 'img_b', uses: [{ kind: 'pageSharing', pageId: page }] });
    expect(some.collections.posts.entries.en_spring.body).toEqual(s0.collections.posts.entries.en_spring.body);
    const all = run(s0, { type: 'asset.replace', assetId: 'img_a', withAssetId: 'img_b' });
    expect(all.collections.posts.entries.en_spring.body).toEqual([
      { type: 'image', assetId: 'img_b', alt: 'Bowls drying on a shelf' },
      { type: 'image', assetId: 'img_b', alt: 'Shown as nothing', decorative: true },
      { type: 'image', assetId: 'img_b', alt: 'Unrelated' }
    ]);
    const kept = run(s0, { type: 'asset.replace', assetId: 'img_a', withAssetId: 'img_b', keepAlt: true });
    expect(kept.collections.posts.entries.en_spring.body[0]).toEqual({ type: 'image', assetId: 'img_b', alt: 'A potter at the wheel' });
  });

  it('lists the pictures in a post that keep their own description or are left with none for the author to check (#1862)', () => {
    const page = blog();
    const home = page.site.homePageId;
    const s0 = withBody(run(page, { type: 'page.update', pageId: home, socialImage: 'img_a' } as EditOperation), [
      { type: 'p', spans: [{ text: 'Intro' }] },
      { type: 'image', assetId: 'img_a', alt: 'A potter at the wheel' },
      { type: 'image', assetId: 'img_a', alt: 'Ana throwing a bowl for the spring fair' },
      { type: 'image', assetId: 'img_a', alt: 'Shown as nothing', decorative: true },
      { type: 'image', assetId: 'img_a', alt: '' },
      { type: 'image', assetId: 'img_a', alt: 'Bowls drying on a shelf' }
    ]);
    const r = applyOperations(s0, [{ type: 'asset.replace', assetId: 'img_a', withAssetId: 'img_b' }]);
    const review = r.results[0].altReview as AltReview[];
    // The suggestion that followed, the decorative one and one already describing the new picture need no check.
    expect(review).toEqual([
      { collectionId: 'posts', entryId: 'en_spring', path: ['body', 2], reason: 'custom', alt: 'Ana throwing a bowl for the spring fair' },
      { collectionId: 'posts', entryId: 'en_spring', path: ['body', 4], reason: 'missing', alt: '' }
    ]);
    // Each is named as the writer shows it and opens that picture there.
    expect(altChecks(r.state, 'img_b', review).map((c) => [c.icon, c.where, c.what, c.post])).toEqual([
      ['post', 'Spring open studio', 'Picture 2 in the text', { collectionId: 'posts', entryId: 'en_spring', n: 2 }],
      ['post', 'Spring open studio', 'Picture 4 in the text', { collectionId: 'posts', entryId: 'en_spring', n: 4 }]
    ]);
    // A description written since, or a picture changed again, drops out of the list.
    const body = structuredClone(r.state.collections.posts.entries.en_spring.body) as unknown as Array<Record<string, unknown>>;
    body[2] = { ...body[2], alt: 'Bowls drying on a shelf in the kiln room' };
    expect(altStillToCheck(withBody(r.state, body), 'img_b', review)).toEqual([review[1]]);
    // A replacement that suggests nothing leaves the picture that had the old suggestion with no description: listed.
    const bare = run(s0, { type: 'asset.add', asset: image('img_c') });
    const cleared = applyOperations(bare, [{ type: 'asset.replace', assetId: 'img_a', withAssetId: 'img_c' }]);
    expect(cleared.state.collections.posts.entries.en_spring.body[1]).toEqual({ type: 'image', assetId: 'img_c', alt: '' });
    expect((cleared.results[0].altReview as AltReview[]).filter((x) => 'collectionId' in x).map((x) => [x.path, x.reason, x.alt])).toEqual([
      [['body', 1], 'missing', ''],
      [['body', 2], 'custom', 'Ana throwing a bowl for the spring fair'],
      [['body', 4], 'missing', ''],
      [['body', 5], 'custom', 'Bowls drying on a shelf']
    ]);
    // A copy of the same picture keeps every description, and lists none.
    expect(
      applyOperations(s0, [{ type: 'asset.replace', assetId: 'img_a', withAssetId: 'img_b', keepAlt: true }]).results[0].altReview
    ).toEqual([]);
    // Replaced in some places only, the post is not changed, so nothing in it is listed.
    expect(
      applyOperations(s0, [
        { type: 'asset.replace', assetId: 'img_a', withAssetId: 'img_b', uses: [{ kind: 'pageSharing', pageId: home }] }
      ]).results[0].altReview
    ).toEqual([]);
    // Saved with the workspace, the check comes back as it was.
    const snap = { revision: 1, history: { entries: [] }, state: r.state, aiBusy: false } as unknown as Parameters<
      typeof readAltReviews
    >[0];
    const damaged = [
      { ...review[0], path: ['body', 'x'] },
      { ...review[0], path: ['values', 0] },
      { ...review[0], entryId: undefined }
    ];
    expect(
      readAltReviews(snap, [{ entryId: 'h1', assetId: 'img_a', withId: 'img_b', review: [...review, ...damaged] }])[0]?.review
    ).toEqual(review);
  });

  it('lists a picture with its own description in a draft post too (#1862)', () => {
    const s0 = withBody(blog(), [{ type: 'image', assetId: 'img_a', alt: 'Winter light in the studio' }], 'en_winter');
    expect(s0.collections.posts.entries.en_winter.draft).toBe(true);
    const r = applyOperations(s0, [{ type: 'asset.replace', assetId: 'img_a', withAssetId: 'img_b' }]);
    expect(r.results[0].altReview).toEqual([
      { collectionId: 'posts', entryId: 'en_winter', path: ['body', 0], reason: 'custom', alt: 'Winter light in the studio' }
    ]);
    expect(r.state.collections.posts.entries.en_winter.body).toEqual([
      { type: 'image', assetId: 'img_b', alt: 'Winter light in the studio' }
    ]);
    expect(altChecks(r.state, 'img_b', r.results[0].altReview as AltReview[]).map((c) => c.post)).toEqual([
      { collectionId: 'posts', entryId: 'en_winter', n: 1 }
    ]);
  });

  it('lists every picture in a post that Locate file gives another file, with its description or none (#1862)', () => {
    const s0 = withBody(blog(), [
      { type: 'image', assetId: 'img_a', alt: 'Two potters glazing' },
      { type: 'image', assetId: 'img_a', alt: 'Shown as nothing', decorative: true },
      { type: 'image', assetId: 'img_a', alt: '' }
    ]);
    const r = applyOperations(s0, [
      { type: 'asset.relink', assetId: 'img_a', file: 'static/assets/img_a-9f8e7d6c.png', mime: 'image/png', bytes: 12, hash: 'hash-new' }
    ]);
    expect(r.results[0].altReview).toEqual([
      { collectionId: 'posts', entryId: 'en_spring', path: ['body', 0], reason: 'custom', alt: 'Two potters glazing' },
      { collectionId: 'posts', entryId: 'en_spring', path: ['body', 2], reason: 'missing', alt: '' }
    ]);
    // Every description is carried over as it was, for the author to check.
    expect(r.state.collections.posts.entries.en_spring.body).toEqual(s0.collections.posts.entries.en_spring.body);
  });

  it('follows a suggested description written with doubled spaces, as the picture stores it on one line', () => {
    const s0 = blog();
    s0.assets.assets.img_a.altSuggestion = 'A potter  at the wheel';
    const s = run(withBody(s0, [{ type: 'image', assetId: 'img_a', alt: 'A potter  at the wheel' }]), {
      type: 'asset.replace',
      assetId: 'img_a',
      withAssetId: 'img_b'
    });
    expect(s.collections.posts.entries.en_spring.body).toEqual([{ type: 'image', assetId: 'img_b', alt: 'Bowls drying on a shelf' }]);
  });

  it('reports a damaged picture as damaged text, without failing to open the project', () => {
    const s = withBody(blog(), ARTICLE);
    (s.collections.posts.entries.en_spring.body as unknown[])[2] = { type: 'image', assetId: 'img_a', alt: { toString: null } };
    const found = validateState(s).filter((d) => d.code === 'ENTRY_INVALID');
    expect(found.map((d) => d.message)).toEqual(['The Posts collection: the entry en_spring is damaged.']);
    // The page leaves it out rather than showing what it holds.
    const resolved = resolveRichText(s.collections.posts.entries.en_spring.body, { state: s }) as Array<{ type: string }>;
    expect(resolved.map((b) => b.type)).toEqual(['p', 'h2', 'ul', 'image']);
  });

  it("warns about a section heading or picture in a page's text, which only a post holds", () => {
    const s = blog();
    const home = s.pages[s.site.homePageId];
    const node = home.nodes[home.rootIds[0]] as unknown as { id: string; props: Record<string, unknown> };
    expect(validateState(s).filter((d) => d.code === 'ARTICLE_BLOCK')).toEqual([]);
    node.props.sneaked = [
      { type: 'h2', spans: [{ text: 'Sneaked in' }] },
      { type: 'image', assetId: 'img_a', alt: 'x' }
    ];
    expect(
      validateState(s)
        .filter((d) => d.code === 'ARTICLE_BLOCK')
        .map((d) => [d.nodeId, /section heading|picture/.exec(d.message)?.[0]])
    ).toEqual([
      [node.id, 'section heading'],
      [node.id, 'picture']
    ]);
  });

  it('reports a picture that is no longer in the library, and one left undescribed', () => {
    const s = withBody(blog(), [
      { type: 'image', assetId: 'img_b', alt: 'Described' },
      { type: 'image', assetId: 'img_a', alt: '' },
      { type: 'image', assetId: 'img_b', alt: '', decorative: true }
    ]);
    const body = (t: ProjectState) =>
      validateState(t)
        .filter((d) => /in its text/.test(d.message))
        .map((d) => [d.code, d.message]);
    expect(body(s)).toEqual([['ALT_MISSING', 'Posts: “Spring open studio”: picture 2 in its text has no alt text.']]);
    delete s.assets.assets.img_a;
    s.assets.assets.img_b = { ...s.assets.assets.img_b, kind: 'document', mime: 'application/pdf' };
    expect(body(s)).toEqual([
      ['ASSET_NOT_IMAGE', 'Posts: “Spring open studio”: picture 1 in its text is “Photo img_b”, which is a document, not a picture.'],
      ['ASSET_MISSING', 'Posts: “Spring open studio”: picture 2 in its text is not in the library.'],
      ['ASSET_NOT_IMAGE', 'Posts: “Spring open studio”: picture 3 in its text is “Photo img_b”, which is a document, not a picture.']
    ]);
  });
});

describe('the post page', () => {
  it('renders a picture with its caption, and a section heading, through the site runtime', () => {
    const s = withBody(blog(), ARTICLE);
    const resolved = resolveRichText(s.collections.posts.entries.en_spring.body, { state: s }) as Array<Record<string, unknown>>;
    expect(resolved[2]).toMatchObject({
      type: 'image',
      caption: 'Saturday at the studio.',
      image: { src: '/assets/img_a-1a2b3c4d.png', alt: 'Two potters glazing', width: 1200, height: 800 }
    });
    expect(resolved[4]).toMatchObject({ type: 'image', image: { decorative: true } });
    expect(resolved[4]).not.toHaveProperty('caption');
    const page = generateEntry(s, 'posts', 'en_spring');
    expect(page).toContain('SoRichText');
    expect(page).toContain('Saturday at the studio.');
    expect(page).toContain('.so-rich__figure');
    // An entry whose text has no section heading or picture gets no article rules.
    expect(generateEntry(blog(), 'posts', 'en_spring')).not.toContain('.so-rich__figure');
    expect(RICHTEXT_SVELTE).toContain("import SoImage from './Image.svelte';");
    expect(RICHTEXT_SVELTE).toMatch(
      /block\.type === 'image'[\s\S]*<figure class="so-rich__figure">[\s\S]*<figcaption>\{block\.caption\}<\/figcaption>/
    );
    expect(RICHTEXT_SVELTE).toContain('<h2 id={block.id}>{@render inline(block.spans)}</h2>');
  });

  it('shows a placeholder, never a broken file, for a picture no longer in the library', () => {
    const s = withBody(blog(), ARTICLE);
    delete s.assets.assets.img_a;
    const resolved = resolveRichText(s.collections.posts.entries.en_spring.body, { state: s }) as Array<Record<string, unknown>>;
    expect(resolved[2]).toMatchObject({ type: 'image', image: { src: null } });
  });
});

describe('the Posts writer reads its text', () => {
  const s = blog();
  const article = { link: (href: string) => (href.startsWith('entry:') ? { type: 'entry' as const, target: href.slice(6) } : null) };
  it('keeps section headings, pictures and links to posts in article mode', () => {
    const { blocks } = blocksFromDom(
      [
        { tag: 'h2', children: ['Hours'] },
        { tag: 'p', children: ['See ', { tag: 'a', href: 'entry:en_winter', children: ['winter'] }, '.'] },
        { tag: 'figure', image: { assetId: 'img_a', alt: 'Potter', caption: 'At work' }, children: [] },
        { tag: 'p', children: ['After'] }
      ],
      s.pages,
      article
    );
    expect(blocks).toEqual([
      { type: 'h2', spans: [{ text: 'Hours' }] },
      { type: 'p', spans: [{ text: 'See ' }, { text: 'winter', link: { type: 'entry', target: 'en_winter' } }, { text: '.' }] },
      { type: 'image', assetId: 'img_a', alt: 'Potter', caption: 'At work' },
      { type: 'p', spans: [{ text: 'After' }] }
    ]);
  });

  it('leaves the canvas as it was: a heading there is a page section (h3), and a picture is read as its words', () => {
    const { blocks } = blocksFromDom(
      [
        { tag: 'h2', children: ['Hours'] },
        { tag: 'figure', image: { assetId: 'img_a', alt: 'x' }, children: [{ tag: 'figcaption', children: ['Kiln at night'] }] }
      ],
      s.pages
    );
    expect(blocks).toEqual([
      { type: 'h3', spans: [{ text: 'Hours' }] },
      { type: 'p', spans: [{ text: 'Kiln at night' }] }
    ]);
  });
});

describe('checked writes of a post', () => {
  it('reads each field an entry update writes, and names the post', () => {
    const s = withBody(blog(), ARTICLE);
    const op: EditOperation = { type: 'entry.update', collectionId: 'posts', entryId: 'en_spring', body: [] };
    expect(readField(s, op)).toEqual({ found: true, value: { body: ARTICLE } });
    expect(readField(s, { ...op, body: undefined, title: 'x', excerpt: null, draft: true } as EditOperation)).toEqual({
      found: true,
      value: { title: 'Spring open studio', excerpt: undefined, draft: false }
    });
    expect(fieldKey([op])).not.toBe(fieldKey([{ ...op, collectionId: 'news' } as EditOperation]));
    expect(fieldKey([op])).not.toBe(fieldKey([{ ...op, body: undefined, title: 'x' } as EditOperation]));
    expect(readField(s, { ...op, entryId: 'en_gone' } as EditOperation)).toEqual({ found: false, what: 'post' });
    expect(placeOf(s, op)).toBe('Spring open studio');
    // Typing in one post's text never replaces a held edit of another's.
    expect(fieldKey([op])).not.toBe(fieldKey([{ ...op, entryId: 'en_winter' } as EditOperation]));
    expect(fieldKey([op])).toBe(fieldKey([{ ...op, body: ARTICLE } as EditOperation]));
  });
});

describe('the Posts list', () => {
  it('finds posts by their words and sorts them, ties in the collection order', () => {
    const s = run(blog(), {
      type: 'entry.create',
      collectionId: 'posts',
      entryId: 'en_autumn',
      title: 'Autumn kiln firing',
      publishedAt: '2027-03-02',
      excerpt: 'Glaze tests'
    });
    const c = s.collections.posts;
    expect(postRows(c, '', 'newest').map((r) => r.id)).toEqual(['en_autumn', 'en_spring', 'en_winter']);
    expect(postRows(c, '', 'oldest').map((r) => r.id)).toEqual(['en_winter', 'en_autumn', 'en_spring']);
    expect(postRows(c, '', 'title').map((r) => r.title)).toEqual(['Autumn kiln firing', 'Spring open studio', 'Winter hours']);
    expect(postRows(c, 'GLAZE', 'newest').map((r) => r.id)).toEqual(['en_autumn']);
    expect(postRows(c, 'kiln', 'newest').map((r) => r.id)).toEqual(['en_autumn']);
    expect(postRows(c, 'open-studio', 'newest').map((r) => r.id)).toEqual(['en_spring']);
    // A chosen order decides between posts of the same day, and is the order of its own.
    const ordered = run(s, { type: 'entry.reorder', collectionId: 'posts', entryIds: ['en_spring', 'en_winter', 'en_autumn'] }).collections
      .posts;
    expect(postRows(ordered, '', 'newest').map((r) => r.id)).toEqual(['en_spring', 'en_autumn', 'en_winter']);
    expect(postRows(ordered, '', 'order').map((r) => r.id)).toEqual(['en_spring', 'en_winter', 'en_autumn']);
    expect(postRows(c, 'ana', 'newest').map((r) => r.id)).toEqual(['en_winter']);
    expect(postRows(c, '', 'newest').find((r) => r.id === 'en_spring')).toMatchObject({
      draft: false,
      date: '2027-03-02',
      route: '/blog/spring-open-studio/'
    });
    expect(postRows(c, '', 'newest').find((r) => r.id === 'en_winter')?.draft).toBe(true);
  });

  it('lists entries of the same day, or of none, in their titles natural order rather than by their IDs (#2848)', () => {
    const ids = ['en_q7', 'en_b2', 'en_x9', 'en_a1', 'en_m4', 'en_c3', 'en_z0', 'en_k5', 'en_d6', 'en_y8', 'en_f1', 'en_r2'];
    const s = run(
      blog(),
      { type: 'collection.create', collectionId: 'studies', name: 'Studies' },
      // Added out of sequence, so only the order itself puts them in it.
      ...ids
        .map((entryId, i): EditOperation => ({
          type: 'entry.create',
          collectionId: 'studies',
          entryId,
          title: `Study ${String(i + 1).padStart(i % 2 ? 2 : 1, '0')}`,
          publishedAt: '2026-12-01'
        }))
        .reverse()
    );
    const c = s.collections.studies;
    const inSequence = ids.map((_, i) => `Study ${String(i + 1).padStart(i % 2 ? 2 : 1, '0')}`);
    expect(postRows(c, '', 'newest').map((r) => r.title)).toEqual(inSequence);
    expect(postRows(c, '', 'oldest').map((r) => r.title)).toEqual(inSequence);
    expect(postRows(c, '', 'order').map((r) => r.title)).toEqual(inSequence);
    const undated = structuredClone(c);
    for (const e of Object.values(undated.entries)) delete (e as Partial<EntryDoc>).publishedAt;
    expect(postRows(undated, '', 'newest').map((r) => r.title)).toEqual(inSequence);
    // Distinct dates still decide first.
    const later = run(s, { type: 'entry.update', collectionId: 'studies', entryId: 'en_q7', publishedAt: '2026-11-30' }).collections
      .studies;
    expect(postRows(later, '', 'newest').map((r) => r.title)).toEqual([...inSequence.slice(1), 'Study 1']);
    expect(postRows(later, '', 'oldest').map((r) => r.title)).toEqual(inSequence);
  });

  it('says which field each post was found by, finding its whole address and its words without their accents', () => {
    const s = run(
      blog(),
      {
        type: 'entry.create',
        collectionId: 'posts',
        entryId: 'en_autumn',
        title: 'Autumn kiln firing',
        publishedAt: '2027-03-02',
        excerpt: 'Glaze tests'
      },
      { type: 'entry.create', collectionId: 'posts', entryId: 'en_kowhai', title: 'Kōwhai Street', publishedAt: '2027-01-02' },
      { type: 'entry.create', collectionId: 'posts', entryId: 'en_greek', title: 'ΦΩΣ', publishedAt: '2027-01-03' }
    );
    const c = s.collections.posts;
    const found = (q: string) => postRows(c, q, 'newest').map((r) => [r.id, r.matched, r.matchedText]);
    expect(found('autumn')).toEqual([['en_autumn', 'title', 'Autumn kiln firing']]);
    expect(found('/blog/spring')).toEqual([['en_spring', 'route', '/blog/spring-open-studio/']]);
    expect(found('ana')).toEqual([['en_winter', 'author', 'Ana']]);
    expect(found('glaze')).toEqual([['en_autumn', 'excerpt', 'Glaze tests']]);
    expect(found('kowhai')).toEqual([['en_kowhai', 'title', 'Kōwhai Street']]);
    // Compared a character at a time, as the list marks it: a final sigma is a sigma.
    expect(found('φως').map(([id]) => id)).toEqual(['en_greek']);
    expect(postRows(c, '', 'newest').every((r) => r.matched === undefined)).toBe(true);
  });

  it('narrows to published posts or drafts and to one category, together with its words (#396)', () => {
    let s = run(
      blog(),
      {
        type: 'collection.update',
        collectionId: 'posts',
        taxonomies: {
          categories: { label: 'Categories', terms: { news: { label: 'News' }, craft: { label: 'Craft' } } },
          tags: { label: 'Tags', terms: {} }
        }
      },
      {
        type: 'entry.create',
        collectionId: 'posts',
        entryId: 'en_autumn',
        title: 'Autumn kiln firing',
        publishedAt: '2027-04-02',
        terms: { categories: ['craft'] }
      }
    );
    s = run(s, { type: 'entry.update', collectionId: 'posts', entryId: 'en_spring', terms: { categories: ['news', 'craft'] } });
    const c = s.collections.posts;
    const ids = (filter: PostFilter, q = '') => postRows(c, q, 'newest', filter).map((r) => r.id);
    const cat = (termId: string) => ({ taxonomyId: 'categories', termId });
    expect(ids({})).toEqual(['en_autumn', 'en_spring', 'en_winter']);
    expect(ids({ status: 'all' })).toEqual(['en_autumn', 'en_spring', 'en_winter']);
    expect(ids({ status: 'published' })).toEqual(['en_spring']);
    expect(ids({ status: 'drafts' })).toEqual(['en_autumn', 'en_winter']);
    expect(ids({ groupings: [cat('craft')] })).toEqual(['en_autumn', 'en_spring']);
    expect(ids({ groupings: [cat('news')] })).toEqual(['en_spring']);
    expect(ids({ groupings: [cat('craft')], status: 'drafts' })).toEqual(['en_autumn']);
    expect(ids({ groupings: [cat('craft')] }, 'spring')).toEqual(['en_spring']);
    expect(ids({ groupings: [cat('news')] }, 'autumn')).toEqual([]);
    expect(ids({ groupings: [cat('gone')] })).toEqual([]);
    expect(postCounts(c)).toEqual({ all: 3, published: 1, scheduled: 0, drafts: 2 });
  });

  it('finds posts by their text, the terms they are filed under and their field values (#2224)', () => {
    const long = `${'Before the change 🧪, '.repeat(20)}the doublewrite buffer keeps torn pages out. ${'After it, more words. '.repeat(20)}`;
    let s = run(
      blog(),
      {
        type: 'collection.update',
        collectionId: 'posts',
        taxonomies: {
          categories: { label: 'Categories', terms: { news: { label: 'News' } } },
          tags: { label: 'Tags', terms: { 'memory-models': { label: 'Concurrency' } } }
        }
      },
      {
        type: 'entry.create',
        collectionId: 'posts',
        entryId: 'en_essay',
        title: 'On storage engines',
        publishedAt: '2027-02-01',
        terms: { tags: ['memory-models'] }
      }
    );
    s = withBody(s, [{ type: 'p', spans: [{ text: long }] }], 'en_essay');
    s = withBody(s, ARTICLE, 'en_spring');
    const c = s.collections.posts;
    const found = (q: string) => postRows(c, q, 'newest').map((r) => [r.id, r.matched, r.matchedLabel]);
    // The post's own text, the part around the words given to show (never the whole of it).
    expect(found('doublewrite')).toEqual([['en_essay', 'body', undefined]]);
    const text = postRows(c, 'DOUBLEWRITE', 'newest')[0].matchedText!;
    expect(text).toMatch(/^….*the doublewrite buffer keeps torn pages out.*…$/);
    expect(text.length).toBeLessThan(200);
    // Spaces typed twice are one, as in the text.
    expect(found('doublewrite  buffer')).toEqual([['en_essay', 'body', undefined]]);
    // Rich text's lists, headings and picture captions too.
    expect(found('at the workshop')).toEqual([['en_spring', 'body', undefined]]);
    expect(postRows(c, 'at the workshop', 'newest')[0].matchedText).toBe(
      'We open the doors. At the workshop Saturday at the studio. Clay Glaze'
    );
    // A term by its name, or by its address said beside its name.
    expect(found('concurrency')).toEqual([['en_essay', 'terms', 'Tags']]);
    expect(postRows(c, 'memory-models', 'newest').map((r) => [r.id, r.matchedText])).toEqual([['en_essay', 'Concurrency (memory-models)']]);
    // The title still comes first.
    expect(found('storage')).toEqual([['en_essay', 'title', undefined]]);
  });

  it('finds records by their field values, the entries they name by their titles (#2224)', () => {
    let s = run(
      blog(),
      { type: 'collection.create', collectionId: 'team', kind: 'structured' },
      { type: 'entry.create', collectionId: 'team', entryId: 'en_mara', title: 'Mara Lind', publishedAt: '2026-01-01' },
      { type: 'entry.create', collectionId: 'team', entryId: 'en_teodor', title: 'Teo Vance', publishedAt: '2026-01-01' },
      { type: 'collection.create', collectionId: 'workshops', kind: 'structured' }
    );
    s = run(
      s,
      {
        type: 'collection.update',
        collectionId: 'workshops',
        taxonomies: { level: { label: 'Skill Level', terms: { beginner: { label: 'Beginner' }, advanced: { label: 'Advanced' } } } },
        fields: {
          sku: { type: 'string', label: 'SKU', default: '' },
          glaze: {
            type: 'enum',
            label: 'Glaze',
            default: 'celadon',
            options: [
              { value: 'celadon', label: 'Celadon' },
              { value: 'tenmoku', label: 'Tenmoku' }
            ]
          },
          seats: { type: 'number', label: 'Seats', default: 0 },
          notes: { type: 'richtext', label: 'Notes', default: [] },
          instructor: { type: 'reference', label: 'Instructor', collection: 'team', default: '' },
          hosts: { type: 'reference', label: 'Hosts', collection: 'team', multiple: true, default: [] },
          room: { type: 'link', label: 'Room', default: { type: 'none', target: '' } },
          booked: { type: 'boolean', label: 'Booked', default: false }
        }
      },
      {
        type: 'entry.create',
        collectionId: 'workshops',
        entryId: 'en_bowls',
        title: 'Throwing bowls',
        publishedAt: '2027-01-01',
        terms: { level: ['beginner'] }
      },
      {
        type: 'entry.create',
        collectionId: 'workshops',
        entryId: 'en_vases',
        title: 'Tall vases',
        publishedAt: '2027-01-02',
        terms: { level: ['advanced'] }
      }
    );
    s = run(
      s,
      {
        type: 'entry.update',
        collectionId: 'workshops',
        entryId: 'en_bowls',
        values: {
          sku: 'WS-1042',
          glaze: 'tenmoku',
          seats: 12,
          instructor: 'en_mara',
          notes: [{ type: 'p', spans: [{ text: 'Bring an apron and a towel.' }] }]
        }
      },
      {
        type: 'entry.update',
        collectionId: 'workshops',
        entryId: 'en_vases',
        values: { sku: 'WS-2001', hosts: ['en_mara', 'en_teodor'], room: { type: 'anchor', target: 'north-studio' } }
      }
    );
    const c = s.collections.workshops;
    const found = (q: string) => postRows(c, q, 'newest', {}, s.collections).map((r) => [r.id, r.matched, r.matchedLabel, r.matchedText]);
    expect(found('ws-1042')).toEqual([['en_bowls', 'values', 'SKU', 'WS-1042']]);
    expect(found('tenmoku')).toEqual([['en_bowls', 'values', 'Glaze', 'Tenmoku']]);
    expect(found('mara')).toEqual([
      ['en_vases', 'values', 'Hosts', 'Mara Lind'],
      ['en_bowls', 'values', 'Instructor', 'Mara Lind']
    ]);
    // Every entry a field names, not only its first.
    expect(found('teo')).toEqual([['en_vases', 'values', 'Hosts', 'Teo Vance']]);
    expect(found('north-studio')).toEqual([['en_vases', 'values', 'Room', 'north-studio']]);
    expect(found('apron')).toEqual([['en_bowls', 'values', 'Notes', 'Bring an apron and a towel.']]);
    expect(found('advanced')).toEqual([['en_vases', 'terms', 'Skill Level', 'Advanced']]);
    // A value an entry never set is its default, which is not its own: nothing finds the vases by their glaze.
    expect(found('celadon')).toEqual([]);
    // Without the project's collections, a reference names nothing to find.
    expect(postRows(c, 'mara', 'newest').map((r) => r.id)).toEqual([]);
    // An option is found by its stored value too, when that is not its name.
    const relabelled = run(s, {
      type: 'collection.update',
      collectionId: 'workshops',
      fields: {
        ...c.settings.fields,
        glaze: {
          type: 'enum',
          label: 'Glaze',
          default: 'celadon',
          options: [
            { value: 'celadon', label: 'Celadon' },
            { value: 'tenmoku', label: 'Iron black' }
          ]
        }
      }
    });
    expect(postRows(relabelled.collections.workshops, 'tenmoku', 'newest').map((r) => [r.id, r.matchedText])).toEqual([
      ['en_bowls', 'tenmoku']
    ]);
    expect(postRows(relabelled.collections.workshops, 'iron', 'newest').map((r) => [r.id, r.matchedText])).toEqual([
      ['en_bowls', 'Iron black']
    ]);
    // Blocks not as they should be are found by none of their words, and stop nothing else being found.
    const broken = structuredClone(c);
    broken.entries.en_bowls.values.notes = [{ type: 'p', spans: [null] }] as unknown as RichText;
    broken.entries.en_bowls.body = [{ type: 'p', spans: [null] }] as unknown as RichText;
    expect(postRows(broken, 'ws-', 'newest').map((r) => r.id)).toEqual(['en_vases', 'en_bowls']);
    expect(postRows(broken, 'apron', 'newest').map((r) => r.id)).toEqual([]);
    // A renamed entry is found by its new title.
    const renamed = run(s, { type: 'entry.update', collectionId: 'team', entryId: 'en_mara', title: 'Mara Ekström' });
    expect(postRows(renamed.collections.workshops, 'ekstrom', 'newest', {}, renamed.collections).map((r) => r.id)).toEqual([
      'en_vases',
      'en_bowls'
    ]);
    // Narrowed to a term of the collection's own grouping, together with its words.
    expect(postRows(c, '', 'newest', { groupings: [{ taxonomyId: 'level', termId: 'advanced' }] }).map((r) => r.id)).toEqual(['en_vases']);
    expect(postRows(c, 'ws-', 'newest', { groupings: [{ taxonomyId: 'level', termId: 'beginner' }] }).map((r) => r.id)).toEqual([
      'en_bowls'
    ]);
    // The same term ID in another grouping is another term.
    expect(postRows(c, '', 'newest', { groupings: [{ taxonomyId: 'tags', termId: 'advanced' }] }).map((r) => r.id)).toEqual([]);
  });

  it('creates the blog with the first post, and puts later ones in the collection shown', () => {
    const empty = createStarterState('business', 'Riverside Studio', false);
    const first = newPostOps(empty, null, '  Opening day ');
    expect(first.ops[0]).toEqual({ type: 'collection.create', collectionId: 'posts' });
    const s = run(empty, ...first.ops);
    expect(s.collections.posts.entries[first.ref.entryId]).toMatchObject({ title: 'Opening day', draft: true });
    const next = newPostOps(s, 'posts', 'Second');
    expect(next.ops).toHaveLength(1);
    expect(postsCollection(s, null)?.settings.id).toBe('posts');
    // Into the collection shown, when the project has several.
    const two = run(s, { type: 'collection.create', collectionId: 'case-studies' });
    const study = newPostOps(two, 'case-studies', 'Harbour house');
    expect(study.ref.collectionId).toBe('case-studies');
    expect(run(two, ...study.ops).collections['case-studies'].entries[study.ref.entryId].title).toBe('Harbour house');
  });

  it('duplicates a post as a dated draft with its text, pictures and byline', () => {
    const s = run(
      withBody(blog(), ARTICLE),
      {
        type: 'collection.update',
        collectionId: 'posts',
        taxonomies: { categories: { label: 'Categories', terms: { news: { label: 'News' } } } },
        fields: { mood: { type: 'string', label: 'Mood', default: '' } }
      },
      {
        type: 'entry.update',
        collectionId: 'posts',
        entryId: 'en_spring',
        authors: [{ credit: 'Ana' }],
        excerpt: 'Doors open',
        featuredImage: 'img_b',
        publishedAt: '2020-01-02',
        terms: { categories: ['news'] },
        values: { mood: 'Warm' }
      }
    );
    const plan = duplicatePostOps(s, { collectionId: 'posts', entryId: 'en_spring' })!;
    const t = run(s, ...plan.ops);
    const copy = t.collections.posts.entries[plan.ref.entryId];
    expect(copy).toMatchObject({
      title: 'Spring open studio (copy)',
      draft: true,
      authors: [{ credit: 'Ana' }],
      excerpt: 'Doors open',
      featuredImage: 'img_b',
      body: ARTICLE,
      terms: { categories: ['news'] },
      values: { mood: 'Warm' }
    });
    // Dated the day it is made, not the day of the post it copies.
    expect(copy.publishedAt).toBe(todayDate());
    expect(copy.slug).not.toBe(s.collections.posts.entries.en_spring.slug);
    expect(assetUsages(t).img_a).toBe(2);
  });
});
