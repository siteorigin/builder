/**
 * Replacing in pieces (#4290): the same result as the engine's own replacement, for short text and for text long
 * enough to be joined in pieces, with a `$` in the replacement put in as written; and character references read the
 * same way however long the text they are in.
 */
import { describe, expect, it } from 'vitest';
import { decodeEntities } from '@shared/html-entities';
import { replaceInPieces, SHORT } from '@shared/replace-in-pieces';

const long = (piece: string) => piece.repeat(Math.ceil((SHORT + 1000) / piece.length));

describe('replacing in pieces', () => {
  it.each([
    ['short', (s: string) => s],
    ['long', long]
  ])('gives what the engine’s own replacement gives, for %s text', (_size, size) => {
    for (const [text, pattern, by] of [
      [size('a  b\t\tc\n'), /\s+/g, ' '],
      [size('x\r\ny\rz\n'), /\r\n?/g, '\n'],
      [size('\u0001a\u0002'), /[\u0000-\u0008]/g, ''],
      [size('😀 é ü '), /\s/g, '-'],
      [size('ab'), /(?:)/g, '.'],
      [size('none here'), /\d+/g, '#']
    ] as const)
      expect(replaceInPieces(text, pattern, by)).toBe(text.replace(pattern, by));
  });

  it('puts a `$` in as written, short or long', () => {
    expect(replaceInPieces('a b', / /g, '$&$1$$')).toBe('a$&$1$$b');
    expect(replaceInPieces(long('a b'), / /g, '$&')).toBe(long('a b').split(' ').join('$&'));
  });

  it('hands a function each match with its groups and place', () => {
    const text = long('k=v; ');
    expect(replaceInPieces(text, /(\w)=(\w)/g, (m) => `${m[2]}:${m[1]}@${m.index % 5}`)).toBe(text.replace(/(\w)=(\w)/g, '$2:$1@0'));
  });

  it('reads character references the same in short and long text', () => {
    const piece = 'a &amp; b &copy c &#x41; d &#0; e &foo; f &lt;g&gt; &nbsp ';
    const decoded = decodeEntities(piece);
    expect(decoded).toBe('a & b © c A d � e &foo; f <g>   ');
    expect(decodeEntities(long(piece))).toBe(long(piece).split(piece).join(decoded));
    expect(decodeEntities(long('?a=1&copy=2 '), true)).toBe(long('?a=1&copy=2 '));
  });
});
