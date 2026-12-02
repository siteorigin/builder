/**
 * The article writer's length readout (#3029): words counted and minutes rounded as the site's reading time is, and no
 * reading time for text with no words.
 */
import { describe, expect, it } from 'vitest';
import type { RichText } from '@shared/types';
import { minutesForWords, readingMinutes, wordCount } from '@shared/entry-fields';
import { wordCountLabel } from '../../src/renderer/src/lib/word-count';

const words = (n: number): RichText => [{ type: 'p', spans: [{ text: Array.from({ length: n }, () => 'word').join(' ') }] }];

describe('the writer’s word count and reading time', () => {
  it('reads empty text as 0 words, with no reading time', () => {
    expect(wordCount([])).toBe(0);
    expect(wordCount([{ type: 'p', spans: [{ text: '  — … ' }] }])).toBe(0);
    expect(minutesForWords(0)).toBe(0);
    expect(wordCountLabel(0)).toBe('0 words');
  });

  it('reads a single word as one word and a minute', () => {
    expect(wordCount(words(1))).toBe(1);
    expect(wordCountLabel(1)).toBe('1 word · 1 min read');
  });

  it('rounds up at 200 words a minute, as the site does', () => {
    expect(readingMinutes(words(200))).toBe(1);
    expect(readingMinutes(words(201))).toBe(2);
    expect(wordCountLabel(200)).toBe('200 words · 1 min read');
    expect(wordCountLabel(201)).toBe('201 words · 2 min read');
    expect(wordCountLabel(400)).toBe('400 words · 2 min read');
    expect(wordCountLabel(1201)).toBe('1,201 words · 7 min read');
    for (const n of [0, 1, 199, 200, 201, 400, 401, 1000]) expect(minutesForWords(wordCount(words(n)))).toBe(readingMinutes(words(n)));
  });

  it('counts headings, lists, tables, code and captions as the site’s reading time does', () => {
    const body: RichText = [
      { type: 'h2', spans: [{ text: 'A heading' }] },
      { type: 'p', spans: [{ text: 'Some ' }, { text: 'bold', strong: true }, { text: ' words.' }] },
      { type: 'ul', items: [[{ text: 'one' }], [{ text: 'two' }]] },
      { type: 'pre', spans: [{ text: 'const x = 1;' }] },
      { type: 'table', rows: [[[{ text: 'cell a' }], [{ text: 'cell b' }]]] },
      { type: 'hr' },
      { type: 'image', assetId: 'a1', alt: 'alt text', caption: 'A caption here' },
      // A decorative picture without a caption says nothing.
      { type: 'image', assetId: 'a2', alt: 'unsaid', decorative: true }
    ];
    // 2 + 3 + 2 + 3 (`=` is no word) + 4 + 3.
    expect(wordCount(body)).toBe(17);
    expect(readingMinutes(body)).toBe(1);
  });
});
