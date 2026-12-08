/**
 * What the code editor completes from the project itself (#4629), apart from the editor: the site's CSS variables with
 * the values they come to, the CSS classes of the code being written and of the site's stylesheets, and the files and
 * packages an import or a stylesheet's `@import` or `url()` may name. Pure, so it is tested without a view.
 *
 * Where the caret is decides what is offered (`completionSpot`), read from the syntax tree of the text as it stands: a
 * Svelte component's markup, script and style, a stylesheet, or a script. TypeScript (code-intel.ts) answers wherever
 * this says nothing.
 */
import { syntaxTree } from '@codemirror/language';
import { cssLanguage } from '@codemirror/lang-css';
import type { EditorState } from '@codemirror/state';
import type { SyntaxNode } from '@lezer/common';
import type { ProjectState } from '@shared/types';
import { tokenVarNames } from '@shared/styles';
import { getTheme, listThemes } from '@catalogue/index';
import { tokenDeclarations } from '@generator/tokens';

/** Where the caret is, for the project's completions. */
export type CompletionSpot =
  /** The variable `var(` reads, or the custom property a declaration sets (`declaring`). */
  | { kind: 'variable'; from: number; to: number; declaring: boolean }
  /** What an import, a stylesheet's `@import` or a `url()` names: `typed` is up to the caret, `full` the whole of it. */
  | { kind: 'path'; from: number; to: number; typed: string; full: string; host: PathHost }
  /** A class in markup's `class="…"` or `class:` directive, or in a stylesheet's selector. */
  | { kind: 'class'; from: number; to: number; where: 'markup' | 'selector' }
  /** A place this answers for that has nothing to offer: a comment, an outside address, a fragment. */
  | { kind: 'none' };

/** What names a path: a script's import, a stylesheet's `@import`, or a `url()` in a stylesheet. */
export type PathHost = 'script' | 'import' | 'url';

/** A CSS variable of the site, with what it comes to once the variables it reads are followed. */
export interface VariableHint {
  name: string;
  /** As declared. */
  value: string;
  /** With every variable it reads replaced by its own value, as far as they are known. */
  resolved: string;
  /** Where it is declared, in words: the theme's tokens, the project's own, the theme's stylesheet, Custom CSS. */
  source: string;
}

/** A class some stylesheet of the site styles, and which one. */
export interface ClassHint {
  name: string;
  source: string;
}

/** What the project offers the editor's completions, gathered once and shared by every editor of the project. */
export interface ProjectIndex {
  variables: VariableHint[];
  classes: ClassHint[];
  /** The project's own files, project-relative (`src/lib/format.ts`). */
  files: string[];
  /** The packages its package.json declares. */
  packages: string[];
  /** Whether the project's files have been read yet: until then, a path finds nothing because nothing is known. */
  ready: boolean;
}

export const EMPTY_INDEX: ProjectIndex = { variables: [], classes: [], files: [], packages: [], ready: false };

// --- Where the caret is ------------------------------------------------------------------------------------------------

const COMMENTS = new Set(['Comment', 'LineComment', 'BlockComment']);

function ancestor(node: SyntaxNode | null, names: string | string[]): SyntaxNode | null {
  const want = typeof names === 'string' ? [names] : names;
  for (let n = node; n; n = n.parent) if (want.includes(n.name)) return n;
  return null;
}

/** Which language the caret is in: a stylesheet (or a component's `<style>`), a script, or a component's markup. */
function regionOf(node: SyntaxNode): 'css' | 'script' | 'markup' | null {
  for (let n: SyntaxNode | null = node; n; n = n.parent) {
    if (n.name === 'StyleSheet') return 'css';
    if (n.name === 'Script') return 'script';
    if (n.name === 'Document') return 'markup';
  }
  return null;
}

/** What follows the caret that is still part of the name or path it is in. */
const after = (state: EditorState, pos: number, rest: RegExp): number => {
  const line = state.doc.lineAt(pos);
  return rest.exec(state.sliceDoc(pos, line.to))?.[0].length ?? 0;
};

/** The quoted text a string node holds around the caret: from after its quote to its closing one, or the line's end. */
function stringSpot(state: EditorState, node: SyntaxNode, pos: number) {
  const quote = state.sliceDoc(node.from, node.from + 1);
  if (quote !== '"' && quote !== "'" && quote !== '`') return null;
  const from = node.from + 1;
  if (pos < from) return null;
  const line = state.doc.lineAt(pos);
  const tail = state.sliceDoc(pos, Math.min(line.to, Math.max(pos, node.to)));
  const close = tail.indexOf(quote);
  const to = close < 0 ? pos + tail.length : pos + close;
  const text = state.sliceDoc(from, pos);
  // A template with an expression in it, on any of its lines, names no file this can offer.
  if (quote === '`' && /\$\{/.test(state.sliceDoc(node.from, node.to))) return null;
  return { from, to, typed: text, full: state.sliceDoc(from, to) };
}

/** Whether the caret is in an at-rule's condition (`@media (…)`, `@supports (…)`), not in the block that follows it. */
function inPrelude(node: SyntaxNode, back: string): boolean {
  const plain = masked(back);
  // `@scope (.card) to (.content)` names selectors in its condition.
  if (/@scope\b[^{};]*$/i.test(plain)) return false;
  for (let n: SyntaxNode | null = node; n; n = n.parent) {
    if (n.name === 'Block') return false;
    if (/Statement$/.test(n.name) || n.name === 'AtRule') return true;
  }
  // Parsed as nothing yet: an at-rule whose block has not started.
  return /@[\w-]+\b[^{};]*$/.test(plain);
}

/** How far back a statement is read for what the caret is in: a declaration or call split over lines. */
const LOOK_BACK = 2000;

function cssSpot(state: EditorState, node: SyntaxNode, pos: number): CompletionSpot | null {
  const line = state.doc.lineAt(pos);
  // Bounded, so a long minified line costs no more than a short one.
  const before = state.sliceDoc(Math.max(line.from, pos - LOOK_BACK), pos);
  const back = state.sliceDoc(Math.max(0, pos - LOOK_BACK), pos);
  // What a string holds is text, not a name: `content: "var(--x)"`. Only an `@import`'s string names something.
  const inString = !!ancestor(node, 'StringLiteral') && !ancestor(node, 'ImportStatement');
  const name = (typed: string, declaring: boolean): CompletionSpot => ({
    kind: 'variable',
    from: pos - typed.length,
    to: pos + after(state, pos, /^[\w-]*/),
    declaring
  });
  let m = /(?<![\w\u0080-\uffff-])var\(\s*(-{0,2}[\w-]*)$/i.exec(back);
  if (m) return inString ? null : name(m[1], false);
  // A declaration's name: the first thing after the `{`, `;` or `}` before it, on its line or an earlier one.
  m = /(?:^|[{;}])\s*(--[\w-]*)$/.exec(back);
  if (m && !inString && !ancestor(node, ['CallExpression', 'CallLiteral'])) return name(m[1], true);
  // A path: `@import` names it in quotes (bare, it is no import), `url()` in quotes or not.
  m = /@import\s+(?:url\(\s*(["']?)|(["']))([^"'()\s;]*)$/i.exec(before) ?? /\burl\(\s*(["']?)()([^"'()\s]*)$/i.exec(before);
  if (m) {
    const host: PathHost = m[0].startsWith('@') ? 'import' : 'url';
    const quote = m[1] || m[2];
    // The caret before a quote: what follows is a string of its own, not this path's rest.
    if (!quote && /^\s*["']/.test(state.sliceDoc(pos, pos + 200))) return { kind: 'none' };
    const rest = after(state, pos, quote ? new RegExp(`^[^${quote}\\n]*`) : /^[^)\s;"']*/);
    return { kind: 'path', from: pos - m[3].length, to: pos + rest, typed: m[3], full: m[3] + state.sliceDoc(pos, pos + rest), host };
  }
  // A class in a selector: after a combinator, a tag (`button.`, `h1.`) or another class (`.card.`), never in a number
  // (`0.5`), a value, a string or an at-rule's condition (an at-rule's block holds selectors again).
  m = /(?:^|[\s,>+~(&*\]})]|[a-zA-Z][\w-]*|\.-?[_a-zA-Z][\w-]*)\.(-?[_a-zA-Z][\w-]*|)$/.exec(before.slice(-200));
  if (m && !ancestor(node, ['Declaration', 'StringLiteral', 'ParenthesizedContent', 'CallLiteral']) && !inPrelude(node, back)) {
    return { kind: 'class', from: pos - m[1].length, to: pos + after(state, pos, /^[\w-]*/), where: 'selector' };
  }
  return null;
}

/** The import kinds whose string names a module. */
const IMPORTS = new Set(['ImportDeclaration', 'ExportDeclaration', 'DynamicImport']);

function scriptSpot(state: EditorState, node: SyntaxNode, pos: number): CompletionSpot | null {
  // `import('./' + name)` is no import of a file this knows: its string sits in the sum, not the import.
  const string = ancestor(node, ['String', 'TemplateString']);
  if (!string?.parent || !IMPORTS.has(string.parent.name)) return null;
  const spot = stringSpot(state, string, pos);
  return spot ? { kind: 'path', ...spot, host: 'script' } : { kind: 'none' };
}

/**
 * A class attribute's text read once: its plain words (outside `{…}` expressions), and how deep in expressions its end
 * is. An expression's own strings, template literals and comments are its text, braces and quotes in them included.
 */
function classWords(text: string): { words: Array<{ index: number; word: string }>; depth: number } {
  const words: Array<{ index: number; word: string }> = [];
  let depth = 0;
  let start = -1;
  const end = (i: number) => {
    if (start >= 0) words.push({ index: start, word: text.slice(start, i) });
    start = -1;
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (depth) {
      if (ch === '"' || ch === "'" || ch === '`') {
        for (i++; i < text.length && text[i] !== ch; i++) if (text[i] === '\\') i++;
      } else if (ch === '/' && text[i + 1] === '*') {
        const close = text.indexOf('*/', i + 2);
        i = close < 0 ? text.length : close + 1;
      } else if (ch === '/' && text[i + 1] === '/') {
        const close = text.indexOf('\n', i);
        i = close < 0 ? text.length : close;
      } else if (ch === '{') depth++;
      else if (ch === '}') depth--;
    } else if (ch === '{') {
      end(i);
      depth = 1;
    } else if (/[\s"'}]/.test(ch)) end(i);
    else if (start < 0) start = i;
  }
  end(text.length);
  return { words, depth };
}

function markupSpot(state: EditorState, node: SyntaxNode, pos: number): CompletionSpot | null {
  const target = ancestor(node, 'DirectiveTarget');
  if (target?.parent?.name === 'DirectiveClass') return { kind: 'class', from: target.from, to: target.to, where: 'markup' };
  const value = ancestor(node, 'AttributeValue');
  const attribute = value?.parent;
  if (value && attribute?.name === 'Attribute') {
    const nameNode = attribute.getChild('AttributeName');
    if (!nameNode || state.sliceDoc(nameNode.from, nameNode.to) !== 'class') return null;
    const open = state.sliceDoc(value.from, value.from + 1);
    const start = open === '"' || open === "'" ? value.from + 1 : value.from;
    if (pos < start) return null;
    const before = state.sliceDoc(start, pos);
    // Inside an expression (`class="card {active ? 'on' : ''}"`), however deeply its own braces nest: what it holds is
    // the script's, not a class list.
    if (classWords(before).depth) return { kind: 'none' };
    let begin = before.length;
    while (begin > 0 && !/[\s"'{}]/.test(before[begin - 1])) begin--;
    const word = before.slice(begin);
    return { kind: 'class', from: pos - word.length, to: pos + after(state, pos, /^[^\s"'{}]*/), where: 'markup' };
  }
  // `class:` typed with no name after it yet, in a tag that may run over several lines.
  const m = /<[\w:-](?:[^<>"']|"[^"]*"|'[^']*')*\sclass:([\w-]*)$/.exec(state.sliceDoc(Math.max(0, pos - LOOK_BACK), pos));
  if (m) return { kind: 'class', from: pos - m[1].length, to: pos + after(state, pos, /^[\w-]*/), where: 'markup' };
  return null;
}

/**
 * Where the caret at `pos` is for the project's completions, or null where they have nothing to say and another
 * source (TypeScript) may answer.
 */
export function completionSpot(state: EditorState, pos: number): CompletionSpot | null {
  const node = syntaxTree(state).resolveInner(pos, -1);
  if (ancestor(node, [...COMMENTS])) return null;
  const region = regionOf(node);
  if (region === 'css') return cssSpot(state, node, pos);
  if (region === 'script') return scriptSpot(state, node, pos);
  if (region === 'markup') return markupSpot(state, node, pos);
  return null;
}

// --- Variables -----------------------------------------------------------------------------------------------------------

/**
 * Text with its comments, what its strings hold, and what an unquoted `url(…)` holds blanked out, the same length, so
 * offsets still point into it. Read in one pass: an unfinished comment, string or url() runs to the end, escapes
 * included (`\\)`, a backslash before a line break).
 */
const masked = (css: string): string => {
  let out = '';
  let at = 0;
  const blank = (from: number, to: number) => {
    out += css.slice(at, from) + css.slice(from, to).replace(/[^\n]/g, ' ');
    at = to;
  };
  for (let i = 0; i < css.length; i++) {
    const ch = css[i];
    if (ch === '/' && css[i + 1] === '*') {
      const close = css.indexOf('*/', i + 2);
      const end = close < 0 ? css.length : close + 2;
      blank(i, end);
      i = end - 1;
    } else if (ch === '"' || ch === "'") {
      let j = i + 1;
      while (j < css.length && css[j] !== ch && css[j] !== '\n') j += css[j] !== '\\' ? 1 : css.startsWith('\r\n', j + 1) ? 3 : 2;
      const end = Math.min(j, css.length);
      blank(i + 1, end);
      i = end;
    } else if ((ch === 'u' || ch === 'U') && /^url\(/i.test(css.slice(i, i + 4)) && !/[\w-]/.test(css[i - 1] ?? '')) {
      let j = i + 4;
      while (j < css.length && /\s/.test(css[j])) j++;
      // A quoted url() is a string, read as one above.
      if (css[j] === '"' || css[j] === "'") continue;
      while (j < css.length && css[j] !== ')') j += css[j] === '\\' ? 2 : 1;
      const end = Math.min(j, css.length);
      blank(i + 4, end);
      i = end;
    }
  }
  return out + css.slice(at);
};

/** The custom properties a stylesheet declares, in order, with their values (a string in a value kept whole). */
export function declaredVariables(css: string): Array<[name: string, value: string]> {
  const out: Array<[string, string]> = [];
  for (const m of masked(css).matchAll(/(?:^|[{;\s])(--[\w-]+)\s*:\s*([^;{}]*)/g)) {
    const start = m.index + m[0].length - m[2].length;
    out.push([m[1], css.slice(start, start + m[2].length).trim()]);
  }
  return out;
}

/** The end of the call that opens at `open` (its `(`), or -1 when it never closes. Brackets in a string don't count. */
function closing(text: string, open: number): number {
  return closingIn(masked(text), open);
}

/** closing(), in text already masked. */
function closingIn(plain: string, open: number): number {
  let depth = 0;
  for (let i = open; i < plain.length; i++) {
    if (plain[i] === '(') depth++;
    else if (plain[i] === ')' && --depth === 0) return i;
  }
  return -1;
}

/** The longest value shown: one that grows past it (variables that each read the last twice) is shown as written. */
const LONGEST_VALUE = 400;

/** What following variables shares: what each came to, those in a loop, and how much work is left. */
interface Following {
  memo: Map<string, string | null>;
  looped: ReadonlySet<string>;
  work: number;
  /** How deeply the value being followed nests, var()s and fallbacks together. */
  depth: number;
}

/** How many variables one value may follow before it is shown as written. */
const MOST_WORK = 2000;

/** The variables each variable's value reads, its fallbacks' included. */
const reads = (value: string) => [...masked(value).matchAll(/(?<![\w\u0080-\uffff-])var\(\s*(--[\w-]+)/gi)].map((m) => m[1]);

const loopsOf = new WeakMap<ReadonlyMap<string, string>, ReadonlySet<string>>();

/**
 * The variables that are part of a loop, counting every var() a value reads, its fallbacks' included, as a browser
 * does: each is invalid wherever it is read. Found once for each set of variables (Tarjan's strongly connected
 * components, walked without recursion so a long chain cannot overflow the stack).
 */
export function looped(vars: ReadonlyMap<string, string>): ReadonlySet<string> {
  const known = loopsOf.get(vars);
  if (known) return known;
  const out = new Set<string>();
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const stack: string[] = [];
  const on = new Set<string>();
  const edges = new Map<string, string[]>();
  const next = (n: string) => {
    let e = edges.get(n);
    if (!e) edges.set(n, (e = reads(vars.get(n) ?? '').filter((r) => vars.has(r))));
    return e;
  };
  let counter = 0;
  for (const root of vars.keys()) {
    if (index.has(root)) continue;
    const work: Array<{ n: string; i: number }> = [{ n: root, i: 0 }];
    index.set(root, counter);
    low.set(root, counter++);
    stack.push(root);
    on.add(root);
    while (work.length) {
      const top = work[work.length - 1];
      const e = next(top.n);
      if (top.i < e.length) {
        const m = e[top.i++];
        if (!index.has(m)) {
          index.set(m, counter);
          low.set(m, counter++);
          stack.push(m);
          on.add(m);
          work.push({ n: m, i: 0 });
        } else if (on.has(m)) low.set(top.n, Math.min(low.get(top.n)!, index.get(m)!));
        continue;
      }
      work.pop();
      if (work.length) {
        const parent = work[work.length - 1].n;
        low.set(parent, Math.min(low.get(parent)!, low.get(top.n)!));
      }
      if (low.get(top.n) !== index.get(top.n)) continue;
      const component: string[] = [];
      let m: string;
      do {
        m = stack.pop()!;
        on.delete(m);
        component.push(m);
      } while (m !== top.n);
      if (component.length > 1 || next(top.n).includes(top.n)) for (const c of component) out.add(c);
    }
  }
  loopsOf.set(vars, out);
  return out;
}

/**
 * `value` with each `var()` it reads replaced by that variable's value, followed as far as it goes. A variable that is
 * unknown, or part of a loop (which makes every variable in it invalid, as a browser has it), takes the fallback given
 * where it is read; with none, it is left as written. `seen` names the variables whose declaration `value` is: when
 * one is in a loop, the declaration is invalid and shown as written. Each variable is followed once (`memo`), and a
 * value that grows too long or takes too much following is shown as written.
 */
export function resolveValue(
  value: string,
  vars: ReadonlyMap<string, string>,
  seen: ReadonlySet<string> = new Set(),
  memo: Map<string, string | null> = new Map()
): string {
  const loops = looped(vars);
  for (const n of seen) if (loops.has(n)) return value;
  let shared = budgets.get(memo);
  if (!shared) budgets.set(memo, (shared = { left: MOST_SHARED_WORK }));
  const work = Math.min(MOST_WORK, shared.left);
  const f: Following = { memo, looped: loops, work, depth: 0 };
  const got = resolved(value, vars, seen, f);
  shared.left -= work - Math.max(0, f.work);
  return got === null || got === TOO_LONG || got === CUT ? value : got;
}

/** A variable's value that grew too long to show. */
const TOO_LONG = '\u0000';
/** A value whose following was cut short: nested too deeply, or out of work. */
const CUT = '\u0001';
/** The work left to every value followed with the same memo, so a list of thousands is bounded as a whole too. */
const budgets = new WeakMap<Map<string, string | null>, { left: number }>();
/** How many variables every value followed with one memo may follow between them. */
const MOST_SHARED_WORK = 50_000;

/** What a variable comes to, or null when it comes to nothing (unknown, in a loop, or reading such a variable). */
function variable(name: string, vars: ReadonlyMap<string, string>, seen: ReadonlySet<string>, f: Following): string | null {
  // In a loop, or (with `seen` naming a declaration that was not in `vars`) reading itself.
  if (f.looped.has(name) || seen.has(name)) return null;
  if (f.memo.has(name)) return f.memo.get(name) ?? null;
  const own = vars.get(name);
  // Out of loops, what a variable comes to never depends on where it was reached from: it is kept for every reader.
  const got = own === undefined ? null : resolved(own, vars, new Set([...seen, name]), f);
  // Cut short by how deep or how far it was reached, it may come to more read from elsewhere: that is not kept.
  if (got !== CUT) f.memo.set(name, got);
  return got;
}

/** How deeply var()s and fallbacks may nest before a value is shown as written. */
const DEEPEST = 64;

/** A `var(` that is the function itself, not the end of another's name (`foo-var(`). */
const VAR_CALL = /(?<![\w\u0080-\uffff-])var\(/gi;

/**
 * `value` with its var()s followed, null when one of them comes to nothing and gives no fallback, or TOO_LONG when it
 * grows past what is shown, nests too deeply, or takes too much following.
 */
function resolved(value: string, vars: ReadonlyMap<string, string>, seen: ReadonlySet<string>, f: Following): string | null {
  if (++f.depth > DEEPEST || --f.work < 0) {
    f.depth--;
    return CUT;
  }
  try {
    const plainValue = masked(value);
    let out = '';
    let at = 0;
    let ok = true;
    for (;;) {
      VAR_CALL.lastIndex = at;
      const found = VAR_CALL.exec(plainValue);
      if (!found) break;
      const start = found.index;
      const open = start + 3;
      const end = closingIn(plainValue, open);
      if (end < 0) break;
      const inner = value.slice(open + 1, end);
      const plain = plainValue.slice(open + 1, end);
      let depth = 0;
      let comma = -1;
      for (let i = 0; i < plain.length && comma < 0; i++) {
        if (plain[i] === '(') depth++;
        else if (plain[i] === ')') depth--;
        else if (plain[i] === ',' && depth === 0) comma = i;
      }
      const name = (comma < 0 ? inner : inner.slice(0, comma)).trim();
      const fallback = comma < 0 ? null : inner.slice(comma + 1).trim();
      let replaced = variable(name, vars, seen, f);
      if (replaced === null && fallback !== null) replaced = resolved(fallback, vars, seen, f);
      if (replaced === TOO_LONG || replaced === CUT) return replaced;
      if (replaced === null) {
        ok = false;
        replaced = value.slice(start, end + 1);
      }
      out += value.slice(at, start) + replaced;
      at = end + 1;
      if (out.length > LONGEST_VALUE) return TOO_LONG;
    }
    out += value.slice(at);
    if (out.length > LONGEST_VALUE) return TOO_LONG;
    return ok ? out : null;
  } finally {
    f.depth--;
  }
}

/** The theme's stylesheet, or nothing while no theme pack is loaded (a project still opening, a bare test). */
export function themeCss(themeId: string): string {
  return listThemes().length ? getTheme(themeId).baseCss : '';
}

/**
 * The site's CSS variables: its tokens (the theme's and the project's own) as the token stylesheet declares them, then
 * what the theme's stylesheet and the site's Custom CSS declare, each with the value it comes to.
 */
export function projectVariables(state: ProjectState): VariableHint[] {
  // A project still opening may have no tokens yet: its variables come once it has.
  if (!state.tokens || !listThemes().length) return [];
  const own = tokenVarNames(state.tokens.custom);
  const found: Array<Omit<VariableHint, 'resolved'>> = [];
  const values = new Map<string, string>();
  const add = (pairs: Array<[string, string]>, source: (name: string) => string) => {
    // Within one stylesheet the later declaration wins, as it does on the page.
    const last = new Map(pairs);
    for (const [name, value] of last) {
      if (values.has(name)) continue;
      values.set(name, value);
      found.push({ name, value, source: source(name) });
    }
  };
  add(tokenDeclarations(state).root, (name) => (own.has(name) ? 'Project token' : 'Theme token'));
  add(declaredVariables(themeCss(state.site.themeId)), () => 'Theme stylesheet');
  add(declaredVariables(state.site.globalCss ?? ''), () => 'Custom CSS');
  const memo = new Map<string, string | null>();
  return found.map((v) => ({ ...v, resolved: resolveValue(v.value, values, new Set([v.name]), memo) }));
}

/** Whether every character of `part` is in `name`, in order: what CodeMirror's matching needs at the least. */
function inOrder(part: string, name: string): boolean {
  let at = 0;
  for (const ch of part) {
    at = name.indexOf(ch, at) + 1;
    if (!at) return false;
  }
  return true;
}

/** The most custom properties one file offers of its own: a stylesheet of thousands lists those that match best. */
const MOST_OWN = 2000;

/** A file's stylesheet text: a component's style blocks, as its syntax tree has them, or the whole of a stylesheet. */
export function styleText(state: EditorState, importer: string): string {
  if (!importer.toLowerCase().endsWith('.svelte')) return state.doc.toString();
  let out = '';
  syntaxTree(state).iterate({
    enter: (n) => {
      if (n.name !== 'StyleSheet') return;
      out += `${state.sliceDoc(n.from, n.to)}\n`;
      return false;
    }
  });
  return out;
}

/**
 * The custom properties a file declares of its own (in a component, only in its styles), for a list at `typed`: none
 * the site already has, nor the one being typed. Those `typed` starts come first, then those with its characters in
 * order (as CodeMirror's matching allows), up to a cap; `capped` says some were left out. Each comes to what it reads
 * among the file's and the site's variables together.
 */
export function fileVariables(
  state: EditorState,
  importer: string,
  typed: string,
  site: readonly VariableHint[]
): { own: VariableHint[]; capped: boolean } {
  const declared = new Map(declaredVariables(styleText(state, importer)));
  const known = new Set(site.map((v) => v.name));
  const part = typed.replace(/^-+/, '').toLowerCase();
  const starts: Array<[string, string]> = [];
  const others: Array<[string, string]> = [];
  for (const [name, value] of declared) {
    if (known.has(name) || name === typed) continue;
    const plain = name.replace(/^-+/, '').toLowerCase();
    if (plain.startsWith(part)) starts.push([name, value]);
    else if (inOrder(part, plain)) others.push([name, value]);
  }
  const chosen = [...starts, ...others];
  const values = new Map(site.map((v) => [v.name, v.value]));
  for (const [name, value] of declared) values.set(name, value);
  const memo = new Map<string, string | null>();
  const own = chosen.slice(0, MOST_OWN).map(([name, value]) => ({
    name,
    value,
    resolved: resolveValue(value, values, new Set([name]), memo),
    source: 'This file'
  }));
  return { own, capped: chosen.length > MOST_OWN };
}

// --- Classes -------------------------------------------------------------------------------------------------------------

const classCache = new Map<string, string[]>();

/** The classes a stylesheet's selectors name, each once, in order. */
export function stylesheetClasses(css: string): string[] {
  const hit = classCache.get(css);
  if (hit) return hit;
  const names = new Set<string>();
  cssLanguage.parser.parse(css).iterate({
    enter: (n) => {
      if (n.name === 'ClassName') names.add(css.slice(n.from, n.to));
    }
  });
  const out = [...names];
  if (classCache.size > 64) classCache.clear();
  classCache.set(css, out);
  return out;
}

/**
 * The classes the code being written names itself, apart from the one at the caret (`skip`): its markup's `class`
 * attributes and `class:` directives, and its styles' selectors.
 */
export function documentClasses(state: EditorState, skip: { from: number; to: number }): string[] {
  const names = new Set<string>();
  const add = (from: number, to: number, name: string) => {
    if (name && !(from === skip.from && to === skip.to) && /^-?[_a-zA-Z][\w-]*$/.test(name)) names.add(name);
  };
  syntaxTree(state).iterate({
    enter: (n) => {
      if (n.name === 'ClassName') add(n.from, n.to, state.sliceDoc(n.from, n.to));
      else if (n.name === 'DirectiveTarget' && n.node.parent?.name === 'DirectiveClass') add(n.from, n.to, state.sliceDoc(n.from, n.to));
      else if (n.name === 'AttributeValue') {
        const nameNode = n.node.parent?.getChild('AttributeName');
        if (!nameNode || state.sliceDoc(nameNode.from, nameNode.to) !== 'class') return;
        const text = state.sliceDoc(n.from, n.to);
        // Only the plain words: what an expression in braces gives is not known here.
        for (const { index, word } of classWords(text).words) add(n.from + index, n.from + index + word.length, word);
      }
    }
  });
  return [...names];
}

// --- Paths ---------------------------------------------------------------------------------------------------------------

/** Where a project's code components live (codecheck.ts COMPONENT_DIR). */
const COMPONENT_DIR = 'src/lib/siteorigin/custom';

/** What a script imports: code, components, data and stylesheets. */
const SCRIPT_FILE = /\.(?:[cm]?[jt]sx?|svelte|json|css)$/;
/** What a `url()` may name: anything but code and stylesheets. */
const CODE_FILE = /\.(?:[cm]?[jt]sx?|svelte|css)$/;
/** A TypeScript source, named in an import as the JavaScript it becomes (`./calc.js` for `calc.ts`), as the build finds it. */
const TS_SOURCE = /\.(m?)tsx?$/;

const dirOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf('/')));

/** `to` relative to the folder `from`, always starting `./` or `../`. */
export function relativePath(from: string, to: string): string {
  const a = from ? from.split('/') : [];
  const b = to.split('/');
  let same = 0;
  while (same < a.length && same < b.length - 1 && a[same] === b[same]) same++;
  const up = a.length - same;
  return (up ? '../'.repeat(up) : './') + b.slice(same).join('/');
}

/** Whether the folders a relative path climbs through stay inside the project, read from the importer's folder. */
export function staysInProject(base: string, typed: string): boolean {
  const stack = base ? base.split('/') : [];
  const parts = typed.split('/');
  // The last part is the name still being typed, unless it is already a climb (`../..`).
  for (const [i, part] of parts.entries()) {
    if (i === parts.length - 1 && part !== '..') break;
    if (part === '..') {
      if (!stack.length) return false;
      stack.pop();
    } else if (part && part !== '.') stack.push(part);
  }
  return true;
}

/** Why a path names nothing in the project: an address elsewhere, a site-root path, or a fragment other than `#lib`. */
export function outsidePath(full: string, host: PathHost): boolean {
  if (/^[a-z][a-z\d+.-]*:/i.test(full) || full.startsWith('/') || full.includes('\\')) return true;
  if (full.startsWith('#')) return host === 'url' || !(full === '#lib' || full.startsWith('#lib/') || '#lib'.startsWith(full));
  return full.startsWith('$');
}

/** One path offered: what it inserts, and what it is in words. */
export interface PathOption {
  label: string;
  detail: string;
  kind: 'file' | 'package';
}

/** How a script names a file: TypeScript as the JavaScript it becomes, unless that name is another file's. */
function scriptSpelling(path: string, files: ReadonlySet<string>): string {
  // A declaration file with no code beside it is imported by the name of the module it declares.
  if (/\.d\.[cm]?ts$/.test(path)) return path.replace(/\.d\.([cm]?)ts$/, (_m, m: string) => `.${m}js`);
  const js = path.replace(TS_SOURCE, (_m, m: string) => `.${m}js`);
  return js !== path && !files.has(js) ? js : path;
}

/**
 * The files and packages a path may name from the file at `importer`: `#lib/` files under src/lib, the files beside it
 * and, once `.` is typed, every file of the project by its relative path (none climbing out of the project), and the
 * packages package.json declares. A stylesheet's `@import` names stylesheets alone; a `url()` names files that
 * are not code. A code component's imports stay inside src/lib. Nothing for an outside address or a fragment.
 */
export function pathOptions(spot: Extract<CompletionSpot, { kind: 'path' }>, index: ProjectIndex, importer: string): PathOption[] {
  const { typed, full, host } = spot;
  if (outsidePath(full, host)) return [];
  const base = dirOf(importer);
  if ((typed.startsWith('./') || typed.startsWith('../')) && !staysInProject(base, typed)) return [];
  // A code component's imports stay inside src/lib, as its save check holds them (codecheck.ts, importAllowed).
  const component = importer.startsWith(`${COMPONENT_DIR}/`) && importer.endsWith('.svelte');
  const fits = (p: string) =>
    p !== importer &&
    (!component || host !== 'script' || p.startsWith('src/lib/')) &&
    (host === 'script' ? SCRIPT_FILE.test(p) && !beside(p) : host === 'import' ? p.endsWith('.css') : !CODE_FILE.test(p));
  const all = new Set(index.files);
  // A declaration file is offered only when no code it declares is beside it (`model.d.ts` alone, not `dates.d.ts`
  // beside `dates.js`): TypeScript reads it for the module of that name.
  const beside = (p: string) => {
    const m = /^(.*)\.d\.([cm]?)ts$/.exec(p);
    return !!m && ['ts', 'js', 'tsx', 'jsx'].some((ext) => all.has(`${m[1]}.${m[2]}${ext}`));
  };
  const files = index.files.filter(fits);
  const spell = (p: string) => (host === 'script' ? scriptSpelling(p, all) : p);
  const out: PathOption[] = [];
  const seen = new Set<string>();
  const offer = (label: string, detail: string, kind: PathOption['kind']) => {
    if (seen.has(label)) return;
    seen.add(label);
    out.push({ label, detail, kind });
  };
  const lib = () => {
    if (host === 'url') return;
    for (const p of files) if (p.startsWith('src/lib/')) offer(`#lib/${spell(p).slice('src/lib/'.length)}`, 'Project file', 'file');
  };
  const relative = (everywhere: boolean) => {
    for (const p of files) if (everywhere || dirOf(p) === base) offer(relativePath(base, spell(p)), 'Project file', 'file');
  };
  // A stylesheet's @import of a package resolves to its script entry unless it names a stylesheet: only scripts import
  // packages by name.
  const packages = () => {
    if (host !== 'script') return;
    for (const name of index.packages) offer(name, 'Package', 'package');
  };
  if (typed.startsWith('#')) lib();
  else if (typed.startsWith('.')) relative(true);
  else {
    relative(false);
    lib();
    packages();
  }
  return out;
}
