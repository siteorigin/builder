/** Which typed characters complete Markdown within a line, and which stay as typed (#4204). */
import { describe, expect, it } from 'vitest';
import { CODE_CHAR, inlineMarkdown } from '../../src/renderer/src/lib/inline-markdown';

/** The mark and the words it takes, as `mark:words` (and a link's address), or null. */
const read = (line: string, next = '') => {
  const m = inlineMarkdown(line, next);
  return m && `${m.mark}:${line.slice(m.from, m.to)}${m.mark === 'link' ? ` > ${m.address}` : ''}`;
};

describe('inline Markdown', () => {
  it.each([
    ['**words**', 'strong:words'],
    ['Say **two words**', 'strong:two words'],
    ['(**in brackets**', 'strong:in brackets'],
    ['**2 * 3**', 'strong:2 * 3'],
    ['**use *.js files**', 'strong:use *.js files'],
    ['*words*', 'em:words'],
    ['**bold *and italic*', 'em:and italic'],
    ['_words_', 'em:words'],
    ['这是**重要**', 'strong:重要'],
    ['**https://example.com**', 'strong:https://example.com'],
    ['![a](b.png)_tail_', 'em:tail'],
    ['**Visit https://example.com/**', 'strong:Visit https://example.com/'],
    ['*see /docs/*', 'em:see /docs/'],
    ['_see /docs/_', 'em:see /docs/'],
    ['Say `a` then *words*', 'em:words'],
    ['[a](<https://example.com>)', 'link:a > https://example.com'],
    [`**run ${CODE_CHAR}${CODE_CHAR} now**`, `strong:run ${CODE_CHAR}${CODE_CHAR} now`],
    ['\\\\*words*', 'em:words'],
    ['[a link](https://example.com)', 'link:a link > https://example.com'],
    ['See [one [two]](/about/)', 'link:one [two] > /about/'],
    ['[wiki](https://example.com/a_(b))', 'link:wiki > https://example.com/a_(b)']
  ])('reads %s', (line, want) => expect(read(line)).toBe(want));

  it.each([
    // A lone marker, arithmetic and globs.
    '2 * 3 *',
    '2*3*',
    'a**2 + b**',
    '*.js and *',
    'snake_case_',
    // Nothing, or only spaces, between the markers, and spaces beside them.
    '**',
    '****',
    '__',
    'x ** **',
    '* a*',
    '*a *',
    // A longer run, and bold still being typed.
    '**words*',
    '*one **two*',
    '***words***',
    '__words__',
    // Escaped.
    '\\*words*',
    '*words\\*',
    '\\**words**',
    '\\[a](https://example.com)',
    '[a\\](https://example.com)',
    '[a](https://example.com\\)',
    // Code being typed, and an address's own characters.
    '`**words**',
    '`[a](b)',
    '[a](https://example.com/_x_',
    'https://example.com/_x_',
    // Paths and patterns of file names, and code opened between the markers.
    './*.js or ./*',
    '/home/_cache_',
    'a/**/b/**',
    '*/foo*',
    '*.log or tmp/*',
    '*.log or /tmp/*',
    'ls *report input/*',
    '**/docs/**',
    // A lone star never reaches back past bold still being typed before a path.
    '*Read **/docs*',
    '*.txt or https://example.com/*',
    '*Use `npm*',
    '[Use `npm](example.com)',
    // An eligible opener before an address being typed.
    '_see [a](x_',
    '_see https://example.com/a_',
    // Not a link.
    '[](https://example.com)',
    '[ ](https://example.com)',
    '[a]()',
    '[a] (https://example.com)',
    '[a](two words)',
    '![a](https://example.com)',
    '[a](https://example.com/a_(b)',
    'a)',
    `${CODE_CHAR}${CODE_CHAR}`
  ])('leaves %s as typed', (line) => expect(read(line)).toBeNull());

  it('says where the markers are, and looks no further back than a shortcut spans', () => {
    expect(inlineMarkdown('Say **two**')).toEqual({ mark: 'strong', start: 4, from: 6, to: 9 });
    const long = `${'a'.repeat(100_000)} *words*`;
    expect(inlineMarkdown(long)).toEqual({ mark: 'em', start: 100_001, from: 100_002, to: 100_007 });
    expect(read(`*${'a'.repeat(3000)}*`)).toBeNull();
    expect(read(`[${'a'.repeat(3000)}](example.com)`)).toBeNull();
    // What came before still counts: code still open, and an escaped marker.
    expect(read(`\`${'a '.repeat(2000)}*words*`)).toBeNull();
  });

  it('waits when the closer is typed in the middle of a word, or before more of its run', () => {
    expect(read('_foo_', 'b')).toBeNull();
    expect(read('**foo**', '*')).toBeNull();
    expect(read('*foo*', ' ')).toBe('em:foo');
  });
});
