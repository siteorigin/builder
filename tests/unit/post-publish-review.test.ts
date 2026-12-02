/**
 * Publishing a draft article (#3032): what it is missing is said once, before it goes on the website. Pictures with no
 * description are accessibility gaps, an empty excerpt or no featured image only suggestions, and a date after today
 * is folded into the same question. A draft with nothing to say publishes at once.
 */
import { describe, expect, it } from 'vitest';
import type { EntryDoc, ProjectState, RichText } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { futurePublishQuestion, publishFindings, publishReview, publishReviewKey } from '../../src/renderer/src/lib/posts';
import { image, run } from './fixtures/seo-site';

const today = '2026-11-27';
const DESCRIBED: RichText = [
  { type: 'p', spans: [{ text: 'Spring classes open this week.' }] },
  { type: 'image', assetId: 'img_bowls', alt: 'Three glazed bowls', caption: '' }
];

/** A draft article, complete unless `patch` takes something away: described pictures, an excerpt, a featured image. */
function site(patch: Partial<EntryDoc> = {}, settings: Record<string, unknown> = {}): ProjectState {
  const s = createStarterState('blank', 'Riverside Studio', false);
  for (const a of [image('img_bowls'), image('img_cover', { altSuggestion: 'The studio from the river' }), image('img_plain')]) s.assets.assets[a.id] = a;
  const made = run(
    s,
    { type: 'collection.create', collectionId: 'posts' },
    { type: 'entry.create', collectionId: 'posts', entryId: 'en_spring', title: 'Spring classes', publishedAt: '2026-11-20', draft: true, excerpt: 'Six weeks at the wheel.', body: DESCRIBED, featuredImage: 'img_cover' }
  );
  Object.assign(made.collections.posts.settings, settings);
  Object.assign(made.collections.posts.entries.en_spring, patch);
  return made;
}
const entryOf = (s: ProjectState) => s.collections.posts.entries.en_spring;
const findings = (s: ProjectState) => publishFindings(s, s.collections.posts, entryOf(s));
const review = (s: ProjectState) => publishReview(s, s.collections.posts, entryOf(s), 'post', 'en-GB', today);

describe('reviewing a draft article before it is published (#3032)', () => {
  it('asks nothing of a complete draft, empty search settings included', () => {
    const s = site();
    expect(entryOf(s).seoTitle).toBeUndefined();
    expect(entryOf(s).seoDescription).toBeUndefined();
    expect(findings(s)).toEqual([]);
    expect(review(s)).toBeNull();
  });

  it('says how many pictures in the text have no description, as accessibility gaps', () => {
    const one = site({ body: [...DESCRIBED, { type: 'image', assetId: 'img_plain', alt: '  ' }] });
    expect(findings(one)).toEqual([{ kind: 'risk', text: 'Accessibility: 1 picture in the text has no description. Describe it, or mark it decorative.' }]);
    const two = site({ body: [{ type: 'image', assetId: 'img_plain', alt: '' }, ...DESCRIBED, { type: 'image', assetId: 'img_bowls', alt: '' }] });
    expect(findings(two)).toEqual([{ kind: 'risk', text: 'Accessibility: 2 pictures in the text have no description. Describe each, or mark them decorative.' }]);
  });

  it('needs no description of a decorative picture, in the text or featured', () => {
    expect(findings(site({ body: [...DESCRIBED, { type: 'image', assetId: 'img_plain', alt: '', decorative: true }] }))).toEqual([]);
    expect(findings(site({ featuredImage: 'img_plain', featuredImageDecorative: true }))).toEqual([]);
  });

  it('says a featured image with no description, its own or the library’s', () => {
    expect(findings(site({ featuredImage: 'img_plain' }))).toEqual([{ kind: 'risk', text: 'Accessibility: the featured image has no description. Describe it in Assets, or mark it decorative.' }]);
    // The library's description stands for it, and so does the entry's own.
    expect(findings(site({ featuredImage: 'img_cover' }))).toEqual([]);
    expect(findings(site({ featuredImage: 'img_plain', featuredImageAlt: 'A wheel in the studio' }))).toEqual([]);
  });

  it('suggests an excerpt and a featured image, as optional', () => {
    expect(findings(site({ excerpt: '   ' }))).toEqual([{ kind: 'note', text: 'Optional: add an excerpt, the summary lists and search results show.' }]);
    expect(findings(site({ excerpt: undefined, featuredImage: undefined }))).toEqual([
      { kind: 'note', text: 'Optional: add an excerpt, the summary lists and search results show.' },
      { kind: 'note', text: 'Optional: add a featured image, the picture lists and shared links show.' }
    ]);
  });

  it('leaves a picture missing from the library, and a text the collection does not have, to Project Health', () => {
    expect(findings(site({ featuredImage: 'img_gone', body: [{ type: 'image', assetId: 'img_gone', alt: '' }] }))).toEqual([]);
    expect(findings(site({ body: [{ type: 'image', assetId: 'img_plain', alt: '' }] }, { hasBody: false }))).toEqual([]);
  });

  it('reviews nothing of a record of a structured collection', () => {
    expect(findings(site({ excerpt: undefined, featuredImage: 'img_plain' }, { kind: 'structured' }))).toEqual([]);
  });

  it('asks once, with Publish anyway and Keep as draft, and says the next export includes it', () => {
    const q = review(site({ excerpt: undefined, body: [{ type: 'image', assetId: 'img_plain', alt: '' }] }))!;
    expect(q.title).toBe('Publish this post as it is?');
    expect(q.body).toContain('Published now, it is included in the next export.');
    expect(q.confirmLabel).toBe('Publish anyway');
    expect(q.cancelLabel).toBe('Keep as draft');
    expect(q.details).toEqual([
      { kind: 'risk', text: 'Accessibility: 1 picture in the text has no description. Describe it, or mark it decorative.' },
      { kind: 'note', text: 'Optional: add an excerpt, the summary lists and search results show.' },
      { kind: 'keep', text: 'Kept as a draft, it stays off the website until you publish it.' }
    ]);
  });

  it('folds a date after today into the same question, and asks about a date alone as before', () => {
    const q = review(site({ publishedAt: '2026-11-28', excerpt: undefined }))!;
    expect(q.details.map((d) => d.text)).toEqual([
      'It is dated 28 November 2026, which has not come yet. A future date doesn’t schedule publishing.',
      'Optional: add an excerpt, the summary lists and search results show.',
      'Kept as a draft, it stays off the website until you publish it.'
    ]);
    expect(review(site({ publishedAt: '2026-11-28' }))).toEqual(futurePublishQuestion('2026-11-28', 'post', 'en-GB', today));
  });

  it('tells a change to what was reviewed from one to anything else', () => {
    const s = site({ body: [{ type: 'image', assetId: 'img_plain', alt: '' }] });
    const key = publishReviewKey(s, entryOf(s));
    // The title and the project's other parts were not reviewed.
    expect(publishReviewKey(s, { ...entryOf(s), title: 'Spring classes, again' })).toBe(key);
    // One undescribed picture swapped for another, the excerpt, the date, the featured image or its library description.
    expect(publishReviewKey(s, { ...entryOf(s), body: [{ type: 'image', assetId: 'img_bowls', alt: '' }] })).not.toBe(key);
    expect(publishReviewKey(s, { ...entryOf(s), excerpt: 'Another' })).not.toBe(key);
    expect(publishReviewKey(s, { ...entryOf(s), publishedAt: '2026-11-21' })).not.toBe(key);
    expect(publishReviewKey(s, { ...entryOf(s), featuredImageDecorative: true })).not.toBe(key);
    const relabelled = structuredClone(s);
    relabelled.assets.assets.img_cover.altSuggestion = '';
    expect(publishReviewKey(relabelled, entryOf(relabelled))).not.toBe(key);
  });
});
