import { HighlightStyle } from '@codemirror/language';
import { tagHighlighter, tags as t, type Tag } from '@lezer/highlight';

/** The colour each kind of token takes, wherever the app shows code: --cm-* in panels/SourceModal.css. */
const TOKENS: ReadonlyArray<{ token: string; tag: Tag[] }> = [
  { token: 'tag', tag: [t.tagName, t.angleBracket] },
  { token: 'attr', tag: [t.attributeName, t.propertyName] },
  { token: 'str', tag: [t.string, t.special(t.string)] },
  { token: 'kw', tag: [t.keyword, t.controlKeyword, t.operatorKeyword, t.definitionKeyword, t.modifier] },
  { token: 'comment', tag: [t.comment, t.blockComment, t.lineComment] },
  { token: 'num', tag: [t.number, t.bool, t.null] },
  { token: 'fn', tag: [t.function(t.variableName), t.function(t.propertyName)] }
];

/** The code editor's highlighting (components/CodeEditor.tsx). */
export const codeHighlight = HighlightStyle.define(
  TOKENS.map(({ token, tag }) =>
    token === 'comment' ? { tag, color: 'var(--text-3)', fontStyle: 'italic' } : { tag, color: `var(--cm-${token})` }
  )
);

/** The same kinds of token as class names (`tok-*` in primitives.css), for code painted outside the editor. */
export const codeClasses = tagHighlighter(TOKENS.map(({ token, tag }) => ({ tag, class: `tok-${token}` })));
