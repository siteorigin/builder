import { describe, expect, it } from 'vitest';
import { enterEdit, matchRanges, parseCode, tokenRanges, type FieldLanguage } from '../../src/renderer/src/lib/code-field-language';

/** Each coloured token as [its text, its class]. */
const coloured = (language: FieldLanguage, text: string) =>
  tokenRanges(parseCode(language, text)).map((r) => [text.slice(r.from, r.to), r.className]);

/** The text marked for a caret at "|", each as [text, offset, class]. */
function marked(language: FieldLanguage, source: string) {
  const at = source.indexOf('|');
  const text = source.slice(0, at) + source.slice(at + 1);
  return matchRanges(language, parseCode(language, text), at).map((r) => [text.slice(r.from, r.to), r.from, r.className]);
}

/** `source` after Enter with the caret at "|" (a selection between two), the new caret shown the same way. */
function entered(language: FieldLanguage, source: string) {
  const [before, middle, after] = source.split('|');
  const text = after === undefined ? before + middle : before + middle + after;
  const to = after === undefined ? before.length : before.length + middle.length;
  const edit = enterEdit(language, text, before.length, to);
  const out = text.slice(0, edit.from) + edit.insert + text.slice(edit.to);
  const caret = edit.from + edit.caret;
  return `${out.slice(0, caret)}|${out.slice(caret)}`;
}

describe('highlighting a field of code', () => {
  it('colours CSS and HTML, with the CSS and script inside HTML read as their own languages', () => {
    expect(coloured('css', '/* a */ a { margin: 2px }')).toEqual(
      expect.arrayContaining([
        ['/* a */', 'tok-comment'],
        ['margin', 'tok-attr'],
        ['2', 'tok-num']
      ])
    );
    expect(coloured('html', '<link rel="preconnect"><style>a { color: red }</style><script>let a = 1</script>')).toEqual(
      expect.arrayContaining([
        ['link', 'tok-tag'],
        ['rel', 'tok-attr'],
        ['"preconnect"', 'tok-str'],
        ['color', 'tok-attr'],
        ['let', 'tok-kw'],
        ['1', 'tok-num']
      ])
    );
  });

  it('reads an edit of a long stylesheet as the same code parsed afresh', () => {
    const long = '.card { margin: 0 }\n'.repeat(3000);
    const edited = `${long.slice(0, 30_000)}/* here */\n${long.slice(30_000)}.last { color: red }\n`;
    const again = parseCode('css', edited, parseCode('css', long));
    expect(again.doc.toString()).toBe(edited);
    expect(tokenRanges(again)).toEqual(tokenRanges(parseCode('css', edited)));
    // Matching works at the far end too, past what an editor parses before it is asked to.
    expect(matchRanges('css', again, edited.length - 1).map((r) => r.className)).toEqual(['code-match', 'code-match']);
  });
});

describe('matching at the caret', () => {
  it('marks a bracket and its partner, and one without a partner', () => {
    expect(marked('css', 'a {| color: red }')).toEqual([
      ['{', 2, 'code-match'],
      ['}', 15, 'code-match']
    ]);
    expect(marked('css', 'a { width: calc(1px)| }').map((r) => r[0])).toEqual(['(', ')']);
    expect(marked('css', 'a {|')).toEqual([['{', 2, 'code-unmatched']]);
    expect(marked('css', 'a { co|lor: red }')).toEqual([]);
  });

  it('marks a tag’s two names from either of them, and a closing tag that closes something else', () => {
    const names = [
      ['div', 1, 'code-match'],
      ['div', 15, 'code-match']
    ];
    expect(marked('html', '<d|iv><br>text</div>')).toEqual(names);
    expect(marked('html', '<div><br>text</div>|')).toEqual(names);
    expect(marked('html', '<div></sp|an>').map((r) => r[2])).toEqual(['code-unmatched', 'code-unmatched']);
    // Void and still-open tags have no partner to show.
    expect(marked('html', '<me|ta charset="utf-8">').map((r) => r[2])).not.toContain('code-unmatched');
    expect(marked('html', '<di|v>').map((r) => r[2])).not.toContain('code-unmatched');
    expect(marked('html', '<style>a {| }</style>').map((r) => r[0])).toEqual(['{', '}']);
    expect(marked('html', '<meta style="width: calc(|1px)">').map((r) => r[0])).toEqual(['(', ')']);
    expect(marked('html', '<p style="width: calc(|1px)">a</p>').map((r) => r[0])).toEqual(['(', ')']);
  });
});

describe('Enter in a field of code', () => {
  it('keeps the line’s indentation', () => {
    expect(entered('css', 'a {\n  color: red;|\n}')).toBe('a {\n  color: red;\n  |\n}');
    expect(entered('html', '\t<meta name="a">|')).toBe('\t<meta name="a">\n\t|');
    expect(entered('css', '  |  a')).toBe('  \n  |  a');
    expect(entered('css', '|')).toBe('\n|');
  });

  it('indents a step after an opening bracket or tag, and gives the closer its own line', () => {
    expect(entered('css', 'a {|')).toBe('a {\n  |');
    expect(entered('css', 'a {| }')).toBe('a {\n  |\n}');
    expect(entered('css', '\ta {|}')).toBe('\ta {\n\t\t|\n\t}');
    expect(entered('html', '<noscript>|</noscript>')).toBe('<noscript>\n  |\n</noscript>');
    expect(entered('html', '<style>\n    a {}\n</style>\n<noscript>|')).toBe('<style>\n    a {}\n</style>\n<noscript>\n    |');
  });

  it('indents inside the style and script elements head code takes', () => {
    expect(entered('html', '<style>|</style>')).toBe('<style>\n  |\n</style>');
    expect(entered('html', '<script>| </SCRIPT>')).toBe('<script>\n  |\n</SCRIPT>');
    expect(entered('html', '<style>\n  a {|}\n</style>')).toBe('<style>\n  a {\n    |\n  }\n</style>');
    // Only the opened tag's own closer moves down.
    expect(entered('html', '<div>|</span>')).toBe('<div>\n  |</span>');
    expect(entered('html', '<style>|</stylesheet>')).toBe('<style>\n  |</stylesheet>');
  });

  it('takes no step after a void tag, a closed tag, or a bracket in a comment or string', () => {
    expect(entered('html', '<meta name="a">|')).toBe('<meta name="a">\n|');
    expect(entered('html', '<br/>|')).toBe('<br/>\n|');
    expect(entered('html', '<title>a</title>|')).toBe('<title>a</title>\n|');
    expect(entered('css', '/* { |*/')).toBe('/* { \n|*/');
    expect(entered('css', 'a::after { content: "(|" }')).toBe('a::after { content: "(\n|" }');
    expect(entered('css', '--x: \\{| }')).toBe('--x: \\{\n| }');
    expect(entered('css', '.a\\\\{|}')).toBe('.a\\\\{\n  |\n}');
  });

  it('replaces what is selected', () => {
    expect(entered('css', '  color: |red|;')).toBe('  color: \n  |;');
    expect(entered('css', 'a {| color: red |}')).toBe('a {\n  |\n}');
  });
});
