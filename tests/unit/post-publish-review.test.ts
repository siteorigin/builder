/**
 * Publishing a draft article (#3032): what it is missing is said once, before it goes on the website. Pictures with no
 * description are accessibility gaps, an empty excerpt or no featured image only suggestions, and a date after today
 * is folded into the same question. A draft with nothing to say publishes at once.
 */
import { describe, expect, it } from 'vitest';
import type { EntryDoc, ProjectState, RichText } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { futurePublishQuestion, publishFindings, publishReview } from '../../src/renderer/src/lib/posts';
import { image, run } from './fixtures/seo-site';

const today = '2026-11-27';
const DESCRIBED: RichText = [
  { type: 'p', spans: [{ text: 'Spring classes open this week.' }] },
  { type: 'image', assetId: 'img_bowls', alt: 'Three glazed bowls', caption: '' }
];

/** A draft article, complete unless `patch` takes something away: described pictures, an excerpt, a featured image. */
function site(patch: Partial<EntryDoc> = {}, settings: Record<string, unknown> = {}): ProjectState {
  const s = createStarterState('blank', 'Riverside Studio', false);
  for (const a of [image('img_bowls'), image('img_cover', { altSuggestion: 'The studio from the river' }), image('img_plain')])
    s.assets.assets[a.id] = a;
  const made = run(
    s,
    { type: 'collection.create', collectionId: 'posts' },
    {
      type: 'entry.create',
      collectionId: 'posts',
      entryId: 'en_spring',
      title: 'Spring classes',
      publishedAt: '2026-11-20',
      draft: true,
      excerpt: 'Six weeks at the wheel.',
      body: DESCRIBED,
      featuredImage: 'img_cover'
    }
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
    expect(entryOf(s).seo?.title).toBeUndefined();
    expect(entryOf(s).seo?.description).toBeUndefined();
    expect(findings(s)).toEqual([]);
    expect(review(s)).toBeNull();
  });

  it('says how many pictures in the text have no alt text, as accessibility gaps', () => {
    const one = site({ body: [...DESCRIBED, { type: 'image', assetId: 'img_plain', alt: '  ' }] });
    expect(findings(one)).toEqual([
      { kind: 'risk', text: 'Accessibility: 1 picture in the text has no alt text. Add alt text to it, or mark it decorative.' }
    ]);
    const two = site({
      body: [{ type: 'image', assetId: 'img_plain', alt: '' }, ...DESCRIBED, { type: 'image', assetId: 'img_bowls', alt: '' }]
    });
    expect(findings(two)).toEqual([
      { kind: 'risk', text: 'Accessibility: 2 pictures in the text have no alt text. Add alt text to each, or mark them decorative.' }
    ]);
    const three = site({ body: [0, 1, 2].map(() => ({ type: 'image' as const, assetId: 'img_plain', alt: '' })) });
    expect(findings(three)[0].text).toContain('3 pictures in the text have no alt text');
  });

  it('needs no description of a decorative picture, in the text or featured', () => {
    expect(findings(site({ body: [...DESCRIBED, { type: 'image', assetId: 'img_plain', alt: '', decorative: true }] }))).toEqual([]);
    expect(findings(site({ featuredImage: 'img_plain', featuredImageDecorative: true }))).toEqual([]);
    // A decorative picture beside an undescribed one leaves the other said.
    expect(
      findings(
        site({
          body: [
            { type: 'image', assetId: 'img_bowls', alt: '', decorative: true },
            { type: 'image', assetId: 'img_plain', alt: '' }
          ]
        })
      )
    ).toEqual([{ kind: 'risk', text: 'Accessibility: 1 picture in the text has no alt text. Add alt text to it, or mark it decorative.' }]);
  });

  it('says a featured image with no description, its own or the library’s', () => {
    expect(findings(site({ featuredImage: 'img_plain' }))).toEqual([
      { kind: 'risk', text: 'Accessibility: the featured image has no alt text. Add alt text in Post details, or mark it decorative.' }
    ]);
    // The library's description stands for it, and so does the entry's own.
    expect(findings(site({ featuredImage: 'img_cover' }))).toEqual([]);
    expect(findings(site({ featuredImage: 'img_plain', featuredImageAlt: 'A wheel in the studio' }))).toEqual([]);
    // Both gaps at once are both said.
    expect(
      findings(site({ featuredImage: 'img_plain', body: [{ type: 'image', assetId: 'img_bowls', alt: '' }] })).map((f) => f.kind)
    ).toEqual(['risk', 'risk']);
  });

  it('suggests an excerpt and a featured image, as optional', () => {
    expect(findings(site({ featuredImage: undefined }))).toEqual([
      { kind: 'note', text: 'Optional: add a featured image in Post details to show in lists and shared links.' }
    ]);
    expect(findings(site({ excerpt: '   ' }))).toEqual([
      { kind: 'note', text: 'Optional: add an excerpt in Post details to show in lists and search results.' }
    ]);
    expect(findings(site({ excerpt: undefined, featuredImage: undefined }))).toEqual([
      { kind: 'note', text: 'Optional: add an excerpt in Post details to show in lists and search results.' },
      { kind: 'note', text: 'Optional: add a featured image in Post details to show in lists and shared links.' }
    ]);
  });

  it('leaves a picture missing from the library, and a text the collection does not have, to Project Health', () => {
    expect(findings(site({ featuredImage: 'img_gone', body: [{ type: 'image', assetId: 'img_gone', alt: '' }] }))).toEqual([]);
    // Without a text of its own, the rest of the article is still reviewed.
    expect(findings(site({ excerpt: undefined, body: [{ type: 'image', assetId: 'img_plain', alt: '' }] }, { hasBody: false }))).toEqual([
      { kind: 'note', text: 'Optional: add an excerpt in Post details to show in lists and search results.' }
    ]);
  });

  it('reviews nothing of a record of a structured collection', () => {
    expect(findings(site({ excerpt: undefined, featuredImage: 'img_plain' }, { kind: 'structured' }))).toEqual([]);
    expect(
      findings(site({ featuredImage: 'img_plain', body: [{ type: 'image', assetId: 'img_plain', alt: '' }] }, { kind: 'structured' }))
    ).toEqual([]);
  });

  it('asks once, with Add anyway and Keep as draft, and says the next site publish includes it', () => {
    const q = review(site({ excerpt: undefined, body: [{ type: 'image', assetId: 'img_plain', alt: '' }] }))!;
    expect(q.title).toBe('Add this post as it is?');
    expect(q.body).toBe('It is included the next time you publish the site.');
    expect(q.confirmLabel).toBe('Add anyway');
    expect(q.icon).toBe('warning');
    expect(q.cancelLabel).toBe('Keep as draft');
    expect(q.details).toEqual([
      { kind: 'risk', text: 'Accessibility: 1 picture in the text has no alt text. Add alt text to it, or mark it decorative.' },
      { kind: 'note', text: 'Optional: add an excerpt in Post details to show in lists and search results.' }
    ]);
  });

  it('folds a date after today into the same question, and asks about a date alone as before', () => {
    const q = review(site({ publishedAt: '2026-11-28', excerpt: undefined }))!;
    expect(q.details).toEqual([
      {
        kind: 'risk',
        text: 'It is dated 28 November 2026, which has not come yet. The date alone holds nothing back: to keep it off the website until a time, set Publish at.'
      },
      { kind: 'note', text: 'Optional: add an excerpt in Post details to show in lists and search results.' }
    ]);
    expect(review(site({ publishedAt: '2026-11-28' }))).toEqual(futurePublishQuestion('2026-11-28', 'post', 'en-GB', today));
    // The collection's own noun.
    const s = site({ excerpt: undefined });
    expect(publishReview(s, s.collections.posts, entryOf(s), 'case study', 'en-GB', today)?.title).toBe(
      'Add this case study to the next publish?'
    );
  });

  it('asks about suggestions alone without a warning, naming the action as the writer’s bar does', () => {
    const s = site({ excerpt: undefined });
    const q = publishReview(s, s.collections.posts, entryOf(s), 'case study', 'en-GB', today)!;
    expect(q.icon).toBe('publish');
    expect(q.confirmLabel).toBe('Add to next publish');
    expect(q.details.map((d) => d.kind)).toEqual(['note']);
    // With the project's live setting on (#3069) the answer publishes the site too, named and marked as it does.
    const live = publishReview(s, s.collections.posts, entryOf(s), 'case study', 'en-GB', today, 'bookshop.netlify.app', true)!;
    expect(live).toMatchObject({
      title: 'Publish this case study and the site?',
      confirmLabel: 'Publish case study and site',
      icon: 'publish-site',
      body: 'It goes live on bookshop.netlify.app now, with every other saved change to the site.'
    });
  });

  it('says the next publish to the bound site includes it when the project publishes to a host (#3068)', () => {
    const s = site({ excerpt: undefined });
    const q = publishReview(s, s.collections.posts, entryOf(s), 'post', 'en-GB', today, 'bookshop.netlify.app')!;
    expect(q.body).toBe('It goes live the next time you publish to bookshop.netlify.app.');
    const dated = site({ publishedAt: '2026-11-28' });
    expect(publishReview(dated, dated.collections.posts, entryOf(dated), 'post', 'en-GB', today, 'bookshop.netlify.app')).toEqual(
      futurePublishQuestion('2026-11-28', 'post', 'en-GB', today, 'bookshop.netlify.app')
    );
  });
});
