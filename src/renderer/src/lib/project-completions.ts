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
import { getTheme } from '@catalogue/index';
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
}

export const EMPTY_INDEX: ProjectIndex = { variables: [], classes: [], files: [], packages: [] };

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
  // A template with an expression in it names no file this can offer.
  if (quote === '`' && /\$\{/.test(state.sliceDoc(from, to))) return null;
  return { from, to, typed: text, full: state.sliceDoc(from, to) };
}

function cssSpot(state: EditorState, node: SyntaxNode, pos: number): CompletionSpot | null {
  const line = state.doc.lineAt(pos);
  const before = state.sliceDoc(line.from, pos);
  const name = (typed: string, declaring: boolean): CompletionSpot => ({
    kind: 'variable',
    from: pos - typed.length,
    to: pos + after(state, pos, /^[\w-]*/),
    declaring
  });
  let m = /\bvar\(\s*(-{0,2}[\w-]*)$/i.exec(before);
  if (m) return name(m[1], false);
  // A declaration's name: at the start of a line, or after the `{` or `;` before it.
  m = /(?:^|[{;])\s*(--[\w-]*)$/.exec(before);
  if (m && !ancestor(node, ['CallExpression', 'CallLiteral'])) return name(m[1], true);
  m = /@import\s+(?:url\(\s*)?(["']?)([^"'()\s;]*)$/i.exec(before) ?? /\burl\(\s*(["']?)([^"'()\s]*)$/i.exec(before);
  if (m) {
    const host: PathHost = m[0].startsWith('@') ? 'import' : 'url';
    const quote = m[1];
    const rest = after(state, pos, quote ? new RegExp(`^[^${quote}\\n]*`) : /^[^)\s;]*/);
    return { kind: 'path', from: pos - m[2].length, to: pos + rest, typed: m[2], full: m[2] + state.sliceDoc(pos, pos + rest), host };
  }
  // A class in a selector, never a number (`0.5`) or anything in a declaration's value.
  m = /(?:^|[^\w\-.\\])\.(-?[_a-zA-Z][\w-]*|)$/.exec(before);
  if (m && !ancestor(node, ['Declaration', 'StringLiteral', 'ParenthesizedContent', 'CallLiteral'])) {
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
    // Inside an expression (`class="card {active ? 'on' : ''}"`): what it holds is the script's, not a class list.
    if (before.lastIndexOf('{') > before.lastIndexOf('}')) return { kind: 'none' };
    const word = /[^\s"'{}]*$/.exec(before)?.[0] ?? '';
    return { kind: 'class', from: pos - word.length, to: pos + after(state, pos, /^[^\s"'{}]*/), where: 'markup' };
  }
  // `class:` typed with no name after it yet.
  const line = state.doc.lineAt(pos);
  const m = /<[\w:-][^<>]*\sclass:([\w-]*)$/.exec(state.sliceDoc(line.from, pos));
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

/** Text with its comments blanked out, the same length. */
const withoutComments = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '));

/** The custom properties a stylesheet declares, in order, with their values. */
export function declaredVariables(css: string): Array<[name: string, value: string]> {
  return [...withoutComments(css).matchAll(/(?:^|[{;\s])(--[\w-]+)\s*:\s*([^;{}]*)/g)].map((m) => [m[1], m[2].trim()]);
}

/** The end of the call that opens at `open` (its `(`), or -1 when it never closes. */
function closing(text: string, open: number): number {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === '(') depth++;
    else if (text[i] === ')' && --depth === 0) return i;
  }
  return -1;
}

/** `value` with each `var()` it reads replaced by that variable's value, followed as far as it goes; a loop stops it. */
export function resolveValue(value: string, vars: ReadonlyMap<string, string>, seen: ReadonlySet<string> = new Set()): string {
  let out = '';
  let at = 0;
  for (;;) {
    const found = value.slice(at).search(/\bvar\(/i);
    if (found < 0) return out + value.slice(at);
    const start = at + found;
    const open = start + 3;
    const end = closing(value, open);
    if (end < 0) return out + value.slice(at);
    const inner = value.slice(open + 1, end);
    let depth = 0;
    let comma = -1;
    for (let i = 0; i < inner.length && comma < 0; i++) {
      if (inner[i] === '(') depth++;
      else if (inner[i] === ')') depth--;
      else if (inner[i] === ',' && depth === 0) comma = i;
    }
    const name = (comma < 0 ? inner : inner.slice(0, comma)).trim();
    const fallback = comma < 0 ? null : inner.slice(comma + 1).trim();
    const own = vars.get(name);
    let replaced: string;
    if (own !== undefined && !seen.has(name)) replaced = resolveValue(own, vars, new Set([...seen, name]));
    else if (fallback !== null && !seen.has(name)) replaced = resolveValue(fallback, vars, seen);
    // Unknown, or a loop: left as it is written.
    else replaced = value.slice(start, end + 1);
    out += value.slice(at, start) + replaced;
    at = end + 1;
  }
}

/**
 * The site's CSS variables: its tokens (the theme's and the project's own) as the token stylesheet declares them, then
 * what the theme's stylesheet and the site's Custom CSS declare, each with the value it comes to.
 */
export function projectVariables(state: ProjectState): VariableHint[] {
  const own = tokenVarNames(state.tokens.custom);
  const found: Array<Omit<VariableHint, 'resolved'>> = [];
  const values = new Map<string, string>();
  const add = (name: string, value: string, source: string) => {
    if (values.has(name)) return;
    values.set(name, value);
    found.push({ name, value, source });
  };
  for (const [name, value] of tokenDeclarations(state).root) add(name, value, own.has(name) ? 'Project token' : 'Theme token');
  for (const [name, value] of declaredVariables(getTheme(state.site.themeId).baseCss)) add(name, value, 'Theme stylesheet');
  for (const [name, value] of declaredVariables(state.site.globalCss ?? '')) add(name, value, 'Custom CSS');
  return found.map((v) => ({ ...v, resolved: resolveValue(v.value, values, new Set([v.name])) }));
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
        let depth = 0;
        for (const m of text.matchAll(/[{}]|[^\s"'{}]+/g)) {
          if (m[0] === '{') depth++;
          else if (m[0] === '}') depth = Math.max(0, depth - 1);
          else if (!depth) add(n.from + m.index, n.from + m.index + m[0].length, m[0]);
        }
      }
    }
  });
  return [...names];
}

// --- Paths ---------------------------------------------------------------------------------------------------------------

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
  // The last part is the name still being typed.
  for (const part of parts.slice(0, -1)) {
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
  if (/\.d\.[cm]?ts$/.test(path)) return path;
  const js = path.replace(TS_SOURCE, (_m, m: string) => `.${m}js`);
  return js !== path && !files.has(js) ? js : path;
}

/**
 * The files and packages a path may name from the file at `importer`: `#lib/` files under src/lib, the files beside it
 * and, once `.` is typed, every file of the project by its relative path (none climbing out of the project), and the
 * packages package.json declares. A stylesheet's `@import` names stylesheets and packages; a `url()` names files that
 * are not code. Nothing for an outside address or a fragment.
 */
export function pathOptions(spot: Extract<CompletionSpot, { kind: 'path' }>, index: ProjectIndex, importer: string): PathOption[] {
  const { typed, full, host } = spot;
  if (outsidePath(full, host)) return [];
  const base = dirOf(importer);
  if ((typed.startsWith('./') || typed.startsWith('../')) && !staysInProject(base, typed)) return [];
  const fits = (p: string) =>
    p !== importer &&
    (host === 'script' ? SCRIPT_FILE.test(p) && !/\.d\.[cm]?ts$/.test(p) : host === 'import' ? p.endsWith('.css') : !CODE_FILE.test(p));
  const files = index.files.filter(fits);
  const all = new Set(index.files);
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
  const packages = () => {
    if (host === 'url') return;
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
