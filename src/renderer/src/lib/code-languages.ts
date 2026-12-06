/**
 * The code a GraphQL source is set with, as its editors read it (#3051): GraphQL coloured token by token, and the
 * variables checked as JSON while they are typed, with where the first slip is.
 */
import { LanguageSupport, StreamLanguage } from '@codemirror/language';
import { jsonLanguage } from '@codemirror/lang-json';

const GRAPHQL_KEYWORDS = new Set([
  'query',
  'mutation',
  'subscription',
  'fragment',
  'on',
  'schema',
  'type',
  'interface',
  'union',
  'enum',
  'input',
  'scalar',
  'directive',
  'extend',
  'implements',
  'repeatable'
]);

interface GraphqlState {
  /** Inside a block string ("""…"""), which runs across lines. */
  block: boolean;
  /** How many brackets are open: what a new line is indented by. */
  depth: number;
}

/** Reads a block string's text up to its closing quotes, or to the line's end when they are on a later line. */
function blockString(stream: { eol: () => boolean; match: (s: string) => unknown; next: () => unknown }, state: GraphqlState): string {
  while (!stream.eol()) {
    if (stream.match('\\"""')) continue;
    if (stream.match('"""')) {
      state.block = false;
      return 'string';
    }
    stream.next();
  }
  return 'string';
}

const graphqlParser = StreamLanguage.define<GraphqlState>({
  name: 'graphql',
  startState: () => ({ block: false, depth: 0 }),
  copyState: (s) => ({ ...s }),
  token(stream, state) {
    if (state.block) return blockString(stream, state);
    if (stream.eatSpace()) return null;
    if (stream.eat('#')) {
      stream.skipToEnd();
      return 'comment';
    }
    if (stream.match('"""')) {
      state.block = true;
      return blockString(stream, state);
    }
    if (stream.eat('"')) {
      while (!stream.eol()) {
        const c = stream.next();
        if (c === '\\') stream.next();
        else if (c === '"') break;
      }
      return 'string';
    }
    if (stream.match(/^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/)) return 'number';
    if (stream.match(/^\$[_A-Za-z][_0-9A-Za-z]*/)) return 'variableName.special';
    if (stream.match(/^@[_A-Za-z][_0-9A-Za-z]*/)) return 'meta';
    if (stream.match(/^[_A-Za-z][_0-9A-Za-z]*/)) {
      const word = stream.current();
      if (GRAPHQL_KEYWORDS.has(word)) return 'keyword';
      if (word === 'true' || word === 'false') return 'bool';
      if (word === 'null') return 'null';
      // Types and operations are named in capitals by convention; fields and arguments are not.
      return /^[A-Z]/.test(word) ? 'typeName' : 'propertyName';
    }
    if (stream.match('...')) return 'punctuation';
    const c = stream.next();
    if (c === '{' || c === '(' || c === '[') state.depth++;
    else if (c === '}' || c === ')' || c === ']') state.depth = Math.max(0, state.depth - 1);
    return c && '{}()[]'.includes(c) ? 'bracket' : 'punctuation';
  },
  // A block string's lines are its value, spaces and all: they are never reindented.
  indent: (state, textAfter, cx) => (state.block ? null : Math.max(0, state.depth - (/^\s*[}\])]/.test(textAfter) ? 1 : 0)) * cx.unit),
  languageData: { commentTokens: { line: '#' }, indentOnInput: /^\s*[}\])]$/ }
});

/** GraphQL for a code editor: its keywords, names, $variables, strings and comments, and indentation by bracket. */
export function graphqlLanguage(): LanguageSupport {
  return new LanguageSupport(graphqlParser);
}

/** What is wrong with GraphQL variables as typed (JSON, an object): the words, and where (`at`, its `line`). Null when nothing is, or nothing is typed. */
export function variablesProblem(text: string): { line: number; at: number; text: string } | null {
  if (!text.trim()) return null;
  const lineAt = (at: number) => text.slice(0, at).split('\n').length;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    // JSON.parse says where it stopped in words that differ from engine to engine: the parse tree's first slip says it
    // the same everywhere, else the text's end is where it ran out.
    let at = -1;
    jsonLanguage.parser.parse(text).iterate({
      enter: (n) => {
        if (at >= 0) return false;
        if (n.type.isError) at = n.from;
        return undefined;
      }
    });
    // The slip is the first thing after it that can be seen, not the space before it; past the last, the last thing.
    if (at >= 0) while (at < text.length && /\s/.test(text.charAt(at))) at++;
    if (at < 0 || at >= text.trimEnd().length) at = Math.max(0, text.trimEnd().length - 1);
    return {
      line: lineAt(at),
      at,
      text: 'This can’t be read as JSON. The slip may be here or just before it: a missing comma, quote or bracket.'
    };
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    const at = text.length - text.trimStart().length;
    return { line: lineAt(at), at, text: 'The variables are a JSON object: { "first": 50 }.' };
  }
  return null;
}
