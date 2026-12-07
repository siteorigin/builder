import { css } from '@codemirror/lang-css';
import { html } from '@codemirror/lang-html';
import { ensureSyntaxTree, matchBrackets, syntaxTree } from '@codemirror/language';
import { EditorState } from '@codemirror/state';
import { highlightTree } from '@lezer/highlight';
import type { SyntaxNode } from '@lezer/common';
import { codeClasses } from './code-highlight';

/**
 * What a field of code (a textarea, not the code editor) knows of its language, from the same parsers the editor uses:
 * the colour of each token, what matches the bracket or tag at the caret, and the indentation Enter starts a line with.
 */
export type FieldLanguage = 'html' | 'css';

export interface CodeRange {
  from: number;
  to: number;
  className: string;
}

/** How long a parse may take; code past it (never within the fields' limits) shows plain. */
const PARSE_MS = 200;

/** The one change that turns `was` into `now`: what lies between what they start and end alike with. */
function changeBetween(was: string, now: string) {
  const most = Math.min(was.length, now.length);
  let from = 0;
  while (from < most && was[from] === now[from]) from++;
  let tail = 0;
  while (tail < most - from && was[was.length - 1 - tail] === now[now.length - 1 - tail]) tail++;
  return { from, to: was.length - tail, insert: now.slice(from, now.length - tail) };
}

/**
 * `text`, parsed. Its line breaks are "\n", as a textarea's always are. Given the parse of the text it was edited
 * from, only what changed is read again.
 */
export function parseCode(language: FieldLanguage, text: string, previous?: EditorState): EditorState {
  const state = previous
    ? previous.update({ changes: changeBetween(previous.doc.toString(), text) }).state
    : EditorState.create({ doc: text, extensions: language === 'html' ? html() : css() });
  ensureSyntaxTree(state, state.doc.length, PARSE_MS);
  // The state shows what was parsed for it only from its next update on.
  return state.update({}).state;
}

/** The coloured tokens of the code between `from` and `to`, in order, none overlapping. */
export function tokenRanges(state: EditorState, from = 0, to = state.doc.length): CodeRange[] {
  const out: CodeRange[] = [];
  highlightTree(syntaxTree(state), codeClasses, (a, b, className) => out.push({ from: a, to: b, className }), from, to);
  return out;
}

const TAGS = new Set(['OpenTag', 'CloseTag', 'SelfClosingTag', 'MismatchedCloseTag']);

/** The names of the tag the caret is in and of its partner: none for a tag without one, and null outside a tag. */
function tagMatch(state: EditorState, pos: number): CodeRange[] | null {
  let alone = false;
  for (const side of [-1, 1] as const) {
    // In an attribute's value (a style's calc()), the brackets are what is matched. `resolve` reads the HTML alone,
    // never the CSS or script read inside a value.
    if (/AttributeValue$/.test(syntaxTree(state).resolve(pos, side).name)) return null;
    let node: SyntaxNode | null = syntaxTree(state).resolveInner(pos, side);
    while (node && !TAGS.has(node.name) && node.name !== 'Element') node = node.parent;
    if (!node || node.name === 'Element' || !node.parent) continue;
    const mismatched = node.name === 'MismatchedCloseTag';
    const open = node.parent.getChild('OpenTag');
    const close = mismatched ? node : (node.parent.getChild('CloseTag') ?? node.parent.getChild('MismatchedCloseTag'));
    // A void tag, or one still waiting for its partner, is not marked: half-written HTML is not an error.
    if (node.name === 'SelfClosingTag' || !close) {
      alone = true;
      continue;
    }
    const className = close.name === 'MismatchedCloseTag' ? 'code-unmatched' : 'code-match';
    return [open, close].flatMap((tag) => {
      const name = tag?.getChild('TagName');
      return name ? [{ from: name.from, to: name.to, className }] : [];
    });
  }
  return alone ? [] : null;
}

/** What to mark for the caret at `pos`: the two tags it is in, or the bracket beside it and its partner. */
export function matchRanges(language: FieldLanguage, state: EditorState, pos: number): CodeRange[] {
  const at = Math.min(pos, state.doc.length);
  const tags = language === 'html' ? tagMatch(state, at) : null;
  if (tags) return tags;
  // In the order the editor's own bracketMatching() looks.
  const match =
    matchBrackets(state, at, -1) ||
    (at > 0 ? matchBrackets(state, at - 1, 1) : null) ||
    matchBrackets(state, at, 1) ||
    (at < state.doc.length ? matchBrackets(state, at + 1, -1) : null);
  if (!match) return [];
  const className = match.matched ? 'code-match' : 'code-unmatched';
  return [match.start, ...(match.end ? [match.end] : [])].map(({ from, to }) => ({ from, to, className })).sort((a, b) => a.from - b.from);
}

/** One step of indentation as the code already writes it: tabs, or its narrowest run of spaces, else two. */
function indentStep(text: string): string {
  if (/^\t/m.test(text)) return '\t';
  // A lone space is a comment's " *", not a step.
  const widths = [...text.matchAll(/^( {2,8})(?![ *])/gm)].map((m) => m[1].length);
  return ' '.repeat(widths.length ? widths.reduce((a, b) => Math.min(a, b)) : 2);
}

const CLOSERS: Record<string, string> = { '{': '}', '(': ')', '[': ']' };

/** What the code ending at `end` opens, as what would close it: a bracket's partner or "</name" for a tag. */
function opened(language: FieldLanguage, state: EditorState, end: number): string | null {
  const char = state.doc.sliceString(end - 1, end);
  const node = syntaxTree(state).resolveInner(end, -1);
  if (char in CLOSERS) {
    // An escaped brace is part of a name or value.
    // One of an odd run of backslashes escapes it; an even run is backslashes alone.
    const escaped = /\\*$/.exec(state.doc.sliceString(Math.max(0, end - 20), end - 1))![0].length % 2 === 1;
    return escaped || /comment|string|AttributeValue/i.test(node.name) ? null : CLOSERS[char];
  }
  const name = language === 'html' && node.name === 'EndTag' && node.parent?.name === 'OpenTag' && node.parent.getChild('TagName');
  return name ? `</${state.doc.sliceString(name.from, name.to)}` : null;
}

export interface EnterEdit {
  /** The text to replace: the selection, and the spaces a closer would be left behind. */
  from: number;
  to: number;
  insert: string;
  /** Where the caret goes, from `from`. */
  caret: number;
}

/**
 * What Enter puts in place of the selection: a new line indented as the current one is, a step further after an opening
 * bracket or tag, with its closer moved to a line of its own when the caret is between the two.
 */
export function enterEdit(language: FieldLanguage, text: string, from: number, to: number): EnterEdit {
  const lineStart = text.lastIndexOf('\n', from - 1) + 1;
  const before = text.slice(lineStart, from);
  const indent = /^[ \t]*/.exec(before)![0];
  const code = before.trimEnd();
  // Parsed only where something could have been opened.
  const closer = /[{([>]$/.test(code) ? opened(language, parseCode(language, text), lineStart + code.length) : null;
  if (!closer) return { from, to, insert: `\n${indent}`, caret: 1 + indent.length };
  const deeper = `\n${indent}${indentStep(text)}`;
  const gap = /^[ \t]*/.exec(text.slice(to))![0].length;
  const next = text.slice(to + gap, to + gap + closer.length + 1);
  // A tag's closer ends its name there: "</stylesheet>" closes no <style>.
  const closes =
    next.toLowerCase().startsWith(closer.toLowerCase()) && (!closer.startsWith('</') || /^[\s/>]?$/.test(next.slice(closer.length)));
  return { from, to: closes ? to + gap : to, insert: closes ? `${deeper}\n${indent}` : deeper, caret: deeper.length };
}
