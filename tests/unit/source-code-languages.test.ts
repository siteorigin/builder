/**
 * The GraphQL source's code as its editors read it (#3051): its variables checked as JSON while typed, with where the
 * first slip is, and its query coloured by GraphQL's tokens.
 */
import { EditorState } from '@codemirror/state';
import { ensureSyntaxTree, getIndentation } from '@codemirror/language';
import { describe, expect, it } from 'vitest';
import { graphqlLanguage, variablesProblem } from '../../src/renderer/src/lib/code-languages';

describe('the variables of a GraphQL source as typed', () => {
  it('finds nothing in an object, or in nothing typed', () => {
    expect(variablesProblem('')).toBeNull();
    expect(variablesProblem('  \n')).toBeNull();
    expect(variablesProblem('{ "first": 100, "where": { "tags": ["a"] } }')).toBeNull();
  });

  it('places a slip on the line and at the character it is found', () => {
    // However the lines are indented (an editor indents them as they are typed), the slip is a character that shows.
    for (const indent of ['  ', '    ', '\t']) {
      const text = `{\n${indent}"first": 100\n${indent}"after": null\n${indent}}`;
      const p = variablesProblem(text);
      expect(p).toMatchObject({ line: 3, text: expect.stringContaining('can’t be read as JSON') });
      expect(text.slice(p!.at)).toMatch(/^"after"/);
    }
    // Cut short, the slip is where it runs out.
    expect(variablesProblem('{ "first": ')).toMatchObject({ line: 1 });
    expect(variablesProblem('{ "a": 1, }')).toMatchObject({ line: 1, text: expect.stringContaining('JSON') });
  });

  it('asks for an object when the JSON is some other value', () => {
    for (const text of ['[1]', 'null', '  42', '"first"'])
      expect(variablesProblem(text)).toMatchObject({
        line: 1,
        at: text.length - text.trimStart().length,
        text: 'The variables are a JSON object: { "first": 50 }.'
      });
  });
});

describe('a GraphQL query in its editor', () => {
  const tokens = (doc: string) => {
    const state = EditorState.create({ doc, extensions: [graphqlLanguage()] });
    const tree = ensureSyntaxTree(state, doc.length, 5000)!;
    const out: string[] = [];
    tree.iterate({ enter: (n) => void (n.name !== 'Document' && n.from < n.to && out.push(`${n.name}:${doc.slice(n.from, n.to)}`)) });
    return out;
  };

  it('tells its keywords, names, variables, strings and comments apart', () => {
    const seen = tokens('query People($first: Int = 10) { # the team\n  people(first: $first, note: "a { b") { id } }');
    expect(seen).toEqual(
      expect.arrayContaining([
        'keyword:query',
        'typeName:People',
        'variableName.special:$first',
        'typeName:Int',
        'number:10',
        'comment:# the team',
        'propertyName:people',
        'string:"a { b"'
      ])
    );
  });

  it('reads a block string across lines as one string, braces and all', () => {
    const seen = tokens('{ a(note: """one {\ntwo } \\""" three""") { id } }');
    expect(seen.filter((t) => t.startsWith('string:'))).toEqual(['string:"""one {', 'string:two } \\""" three"""']);
    expect(seen).toContain('propertyName:id');
  });

  it('indents by its brackets, and leaves a block string’s lines as they are', () => {
    const doc = '{\n  a(note: """\n      kept\n  """) {\n    id\n  }\n}';
    const state = EditorState.create({ doc, extensions: [graphqlLanguage()] });
    ensureSyntaxTree(state, doc.length, 5000);
    const at = (n: number) => getIndentation(state, state.doc.line(n).from);
    expect(at(2)).toBe(2);
    expect(at(3)).toBeNull();
    expect(at(5)).toBe(4);
    expect(at(7)).toBe(0);
  });
});
