import { expect, it } from 'vitest';
import { VISITOR_TEXT_KEYS, ownVisitorTextFor, resolveVisitorText, visitorTextPiece } from '@shared/visitor-text';

it('resolves each piece as it appears in the whole dictionary, including hand-edited language codes', () => {
  const site = {
    visitorText: {
      'GA-ie': { entryNext: 'Next from GA-ie', entryNav: 'Elsewhere' },
      'GA-IE': { entryNext: ' Next from GA-IE ', entryNav: 'Other posts' },
      'ga-ie': { entryNext: '\u200b', entryNav: ' More ', readingTime: '   ' },
      ga: { readingTime: 'Read in {count}', notFoundLinkLabel: 'a'.repeat(100) },
      'en-us': null,
      'en-US': ['broken']
    }
  } as unknown as Parameters<typeof resolveVisitorText>[0];
  for (const language of ['ga-IE', 'GA', 'EN-us', 'zh-TW', 'iw', 'ar-EG', 'fr']) {
    const pieces = Object.fromEntries(VISITOR_TEXT_KEYS.map((key) => [key, visitorTextPiece(site, language, key)]));
    expect(pieces).toEqual(resolveVisitorText(site, language).words);
  }
  expect(ownVisitorTextFor(site, 'ga-IE')).toEqual({ entryNext: 'Next from GA-IE', entryNav: 'More' });
  const { words, english } = resolveVisitorText(site, 'ga-IE');
  expect(words.readingTime).toBe('Read in {count}');
  expect(words.notFoundLinkLabel).toBe('a'.repeat(60));
  expect(english).toEqual(VISITOR_TEXT_KEYS.filter((k) => !['entryNext', 'entryNav', 'readingTime', 'notFoundLinkLabel'].includes(k)));
});
