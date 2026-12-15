/**
 * The article writer's length readout (#3029): words counted and minutes rounded as the site's reading time is, and no
 * reading time for text with no words. Chinese and Japanese, written without spaces, are counted by character (#5703).
 */
import { describe, expect, it } from 'vitest';
import { frozen } from '@shared/frozen';
import type { RichText } from '@shared/types';
import { minutesToRead, readingMinutes, textLength } from '@shared/entry-fields';
import { wordCountLabel } from '../../src/renderer/src/lib/word-count';

const para = (text: string): RichText => [{ type: 'p', spans: [{ text }] }];
const wordCount = (body: RichText) => textLength(body).words;
const minutesForWords = (words: number) => minutesToRead({ words, characters: 0 });
const words = (n: number): RichText => [{ type: 'p', spans: [{ text: Array.from({ length: n }, () => 'word').join(' ') }] }];

describe('the writer’s word count and reading time', () => {
  it('counts an immutable body once and notices a draft edited inside a shallow freeze', () => {
    let reads = 0;
    const span = {
      get text() {
        reads++;
        return 'hello';
      }
    };
    const body = frozen([{ type: 'p', spans: [span] }]);
    reads = 0;
    expect(readingMinutes(body)).toBe(1);
    expect(reads).toBeGreaterThan(0);
    reads = 0;
    expect(readingMinutes(body)).toBe(1);
    expect(reads).toBe(0);
    const change = { text: 'hello' };
    const draft = Object.freeze([{ type: 'p', spans: [change] }]);
    expect(readingMinutes(draft)).toBe(1);
    change.text = 'word '.repeat(201);
    expect(readingMinutes(draft)).toBe(2);
    expect(readingMinutes(frozen([...draft]))).toBe(2);
    expect(readingMinutes(body)).toBe(1);
  });

  it('counts a run once if it contains a letter or digit anywhere', () => {
    const runs = ['…a—b', '9,000', '🌐Ξ', 'a\u0301', '𐐀', '𝟜', 'ü?', 'x.y/z', '\ud800d'];
    for (const space of [' ', '\n\t', '\u00a0', '\u202f', '\u3000']) {
      expect(textLength(para(runs.join(space)))).toEqual({ words: runs.length, characters: 0 });
    }
    expect(wordCount(para(runs.join('')))).toBe(1);
    expect(wordCount(para('!? … \u0301 🌐 \ud800 \udc00' + '.'.repeat(20_000)))).toBe(0);
    expect(wordCount(para('.'.repeat(20_000) + '…a'))).toBe(1);
  });

  it('recognises a change of script inside otherwise spaced prose', () => {
    const line = '“Crème brûlée” — no, “café”…';
    expect(textLength(para(line))).toEqual({ words: 4, characters: 0 });
    expect(textLength(para(line + 'aﾊﾟb'))).toEqual({ words: 5, characters: 1 });
    expect(textLength(para(line + 'aˊㄈb'))).toEqual({ words: 5, characters: 1 });
    expect(textLength(para(line + 'a𪚥b'))).toEqual({ words: 5, characters: 1 });
    expect(textLength(para(line + 'aมะลิในสวนหลังบ้านb'))).toEqual({ words: 10, characters: 0 });
  });

  it('reads empty text as 0 words, with no reading time', () => {
    expect(wordCount([])).toBe(0);
    expect(wordCount([{ type: 'p', spans: [{ text: '  — … ' }] }])).toBe(0);
    expect(minutesForWords(0)).toBe(0);
    expect(wordCountLabel({ words: 0, characters: 0 })).toBe('0 words');
  });

  it('reads a single word as one word and a minute', () => {
    expect(wordCount(words(1))).toBe(1);
    expect(wordCountLabel({ words: 1, characters: 0 })).toBe('1 word, 1 min read');
  });

  it('rounds up at 200 words a minute, as the site does', () => {
    expect(readingMinutes(words(200))).toBe(1);
    expect(readingMinutes(words(201))).toBe(2);
    expect(wordCountLabel({ words: 200, characters: 0 })).toBe('200 words, 1 min read');
    expect(wordCountLabel({ words: 201, characters: 0 })).toBe('201 words, 2 min read');
    expect(wordCountLabel({ words: 400, characters: 0 })).toBe('400 words, 2 min read');
    expect(wordCountLabel({ words: 1201, characters: 0 })).toBe('1,201 words, 7 min read');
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

  it('counts Japanese written without spaces by character, so a long article reads for minutes (#5703)', () => {
    const sentence = '住宅の設計では、光と風の通り道を考えます。週末の家には小さな庭があります。';
    // 34 characters a sentence, its three marks of punctuation aside.
    expect(textLength(para(sentence))).toEqual({ words: 0, characters: 34 });
    const article = para(sentence.repeat(48));
    expect(textLength(article)).toEqual({ words: 0, characters: 34 * 48 });
    expect(readingMinutes(article)).toBe(6);
    expect(wordCountLabel(textLength(article))).toBe('1,632 characters, 6 min read');
    // Twice the prose is twice the time, where it used to stay a minute.
    expect(readingMinutes(para(sentence.repeat(96)))).toBe(11);
    // The long vowel mark and the repetition mark are part of their words.
    expect(textLength(para('コーヒー々'))).toEqual({ words: 0, characters: 5 });
    // Half-width kana count as their full-width letters, a voicing mark joined to the letter it voices.
    expect(textLength(para('ﾊﾟｰﾃｨｰ'))).toEqual(textLength(para('パーティー')));
    expect(textLength(para('ﾊﾟｰﾃｨｰ'))).toEqual({ words: 0, characters: 5 });
    expect(textLength(para('ﾞ ﾟ'))).toEqual({ words: 0, characters: 0 });
  });

  it('counts Chinese by character, traditional and simplified alike', () => {
    // A Bopomofo syllable is one character, whichever side its tone mark sits.
    expect(textLength(para('ㄇㄚˊ ˙ㄇㄚ'))).toEqual({ words: 0, characters: 4 });
    expect(textLength(para('〇𠮷'))).toEqual({ words: 0, characters: 2 });
    expect(textLength(para('我们今天去公园散步，天气很好。'))).toEqual({ words: 0, characters: 13 });
    expect(textLength(para('我們今天去公園散步。'))).toEqual({ words: 0, characters: 9 });
    expect(readingMinutes(para('中'.repeat(300)))).toBe(1);
    expect(readingMinutes(para('中'.repeat(301)))).toBe(2);
    expect(wordCountLabel({ words: 0, characters: 1 })).toBe('1 character, 1 min read');
  });

  it('counts mixed text as words and characters, each at its own pace', () => {
    // 東京タワーは, です and 漢字: 10 characters; Tokyo, Tower, 333m, and abc and def either side of 漢字: 5 words.
    expect(textLength(para('Tokyo Tower 東京タワーは333mです。abc漢字def'))).toEqual({ words: 5, characters: 10 });
    expect(wordCountLabel({ words: 12, characters: 340 })).toBe('12 words, 340 characters, 2 min read');
    // 100 words (half a minute) and 150 characters (half a minute) are one minute; one more of either is two.
    expect(minutesToRead({ words: 100, characters: 150 })).toBe(1);
    expect(minutesToRead({ words: 101, characters: 150 })).toBe(2);
    expect(minutesToRead({ words: 100, characters: 151 })).toBe(2);
  });

  it('counts Thai written without spaces between words by word, so a long article reads for minutes (#6090)', () => {
    // Two phrases with a space between them, as Thai is written: 29 words, not 2.
    const passage = 'แสงยามเช้าส่องผ่านหน้าต่างบานเล็กเข้ามาในห้องครัว เราปลูกต้นมะลิไว้ริมรั้วเพื่อให้กลิ่นหอมลอยเข้ามาในบ้าน';
    const short = textLength(para('มะลิในสวนหลังบ้าน'));
    expect(short).toEqual({ words: 5, characters: 0 });
    expect(minutesToRead(short)).toBe(1);
    const article = para(Array.from({ length: 36 }, () => passage).join(' '));
    // The runtime's dictionary decides where words break, so the count is checked within a margin.
    const { words: counted, characters } = textLength(article);
    expect(counted).toBeGreaterThan(1000);
    expect(counted).toBeLessThan(1100);
    expect(characters).toBe(0);
    expect(readingMinutes(article)).toBeGreaterThanOrEqual(5);
  });

  it('counts English mixed with Thai, Thai punctuation and digits, and invisible breaks in Thai', () => {
    // Jasmine, garden and 2026 around 5 Thai words, with no space between the two scripts.
    expect(textLength(para('Jasmineมะลิในสวนหลังบ้านgarden 2026'))).toEqual({ words: 8, characters: 0 });
    expect(textLength(para('Tokyo 東京 มะลิในสวนหลังบ้าน'))).toEqual({ words: 6, characters: 2 });
    expect(textLength(para('๏ ๚ ๛ ฿'))).toEqual({ words: 0, characters: 0 });
    // Thai digits are counted as other digits are: a figure is one word.
    expect(textLength(para('๑,๒๓๔.๕๖'))).toEqual({ words: 1, characters: 0 });
    expect(textLength(para('ปี๒๕๖๙'))).toEqual({ words: 2, characters: 0 });
    // So are Khmer and Burmese figures, and the Khmer numerals that are not decimal digits.
    expect(textLength(para('១,២៣៤.៥៦ ၁,၂၃၄.၅၆'))).toEqual({ words: 2, characters: 0 });
    expect(textLength(para('៱ ៲ ៳'))).toEqual({ words: 3, characters: 0 });
  });

  it('reads invisible characters in Thai as the writer sees them', () => {
    // A zero-width space breaks words.
    expect(textLength(para('ต้นไม้'))).toEqual({ words: 1, characters: 0 });
    expect(textLength(para('ต้น\u200Bไม้'))).toEqual({ words: 2, characters: 0 });
    // A soft hyphen or joiner inside a word does not.
    for (const unseen of ['\u00AD', '\u200C', '\u200D', '\u2060']) {
      expect(textLength(para(`ม${unseen}ะลิในสวนหลังบ้าน`))).toEqual({ words: 5, characters: 0 });
    }
  });

  it('counts Lao, Khmer and Burmese by word too, so sustained prose reads for minutes', () => {
    for (const sentence of [
      'ຂ້ອຍມັກອ່ານໜັງສືໃນສວນຫຼັງເຮືອນທຸກຕອນເຊົ້າ',
      'ខ្ញុំចូលចិត្តអានសៀវភៅនៅក្នុងសួនក្រោយផ្ទះរៀងរាល់ព្រឹក',
      'ကျွန်တော်သည်နံနက်တိုင်းအိမ်နောက်ဖေးဥယျာဉ်တွင်စာအုပ်ဖတ်ရသည်ကိုနှစ်သက်ပါသည်'
    ]) {
      // At least 7 words a sentence in any runtime's dictionary, so 1,400 words or more of 200 sentences.
      const article = para(Array.from({ length: 200 }, () => sentence).join(' '));
      expect(textLength(article).words).toBeGreaterThan(1400);
      expect(textLength(article).words).toBeLessThanOrEqual(3200);
      expect(readingMinutes(article)).toBeGreaterThanOrEqual(8);
    }
  });

  it('counts punctuation alone, in any script, as nothing', () => {
    for (const text of ['、。「」！？…・', '  — … ', '（）【】〜', '，。；：！？']) {
      expect(textLength(para(text))).toEqual({ words: 0, characters: 0 });
      expect(readingMinutes(para(text))).toBe(0);
    }
    expect(wordCountLabel(textLength(para('、。')))).toBe('0 words');
  });

  it('leaves spaced writing counted by word: Korean, Cyrillic and accented Latin', () => {
    // Nothing but half-width kana is folded: Latin marks and symbols count as they always have.
    expect(textLength(para('a¨b ™ Ⓐ aˇb'))).toEqual({ words: 2, characters: 0 });
    expect(textLength(para('한국어 문장은 띄어 씁니다'))).toEqual({ words: 4, characters: 0 });
    expect(textLength(para('Привет мир, café crème'))).toEqual({ words: 4, characters: 0 });
  });
});
