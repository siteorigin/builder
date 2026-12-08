/**
 * What a code component's markup says of videos that start by themselves and of links that open a new tab (#4555),
 * read from the compiler's syntax tree: a `<video autoplay>` with no `muted` (browsers refuse to start it, and sound a
 * visitor did not ask for is an accessibility failure) or with no way to stop it, and an `<a target="_blank">` to
 * another website whose `rel` has no `noopener`. Only what the source says outright is judged: an attribute set from a
 * value the code works out, or that a spread could set, is left alone.
 */
import { svelteCompiler } from './lazy-packages';

type Node = { type: string; start?: number; end?: number; [k: string]: unknown };

export type MarkupProblem = { line: number; column: number } & (
  | { kind: 'video'; missing: Array<'muted' | 'controls'> }
  /** `href` is the address as far as the source spells it out, always through its host. */
  | { kind: 'link'; href: string }
);

export interface MarkupReport {
  problems: MarkupProblem[];
  /** The `.svelte` files the markup renders, as its imports name them. */
  renders: string[];
}

const SKIP = new Set(['type', 'start', 'end', 'loc', 'metadata', 'parent', 'name_loc']);

/** Every node under `root`; `visit` returning false leaves out what is inside. */
function walk(root: unknown, visit: (n: Node) => boolean | void) {
  if (!root || typeof root !== 'object') return;
  if (Array.isArray(root)) {
    for (const r of root) walk(r, visit);
    return;
  }
  const n = root as Node;
  if (typeof n.type === 'string' && visit(n) === false) return;
  for (const k of Object.keys(n)) if (!SKIP.has(k)) walk(n[k], visit);
}

/** What an expression is worth, when the source alone says; `prefix` is the start of a string made up as it runs. */
type Value = { value: unknown } | { prefix: string } | null;

function valueOf(e: Node | null | undefined): Value {
  if (!e) return null;
  if (e.type === 'Literal') return { value: e.value };
  if (e.type === 'Identifier' && e.name === 'undefined') return { value: undefined };
  if (e.type === 'UnaryExpression' && e.operator === '!') {
    const inner = valueOf(e.argument as Node);
    return inner && 'value' in inner ? { value: !inner.value } : null;
  }
  if (e.type === 'TemplateLiteral') {
    const first = ((e.quasis as Array<{ value: { cooked?: string } }>)[0]?.value.cooked ?? '') as string;
    return (e.expressions as Node[]).length ? { prefix: first } : { value: first };
  }
  if (e.type === 'BinaryExpression' && e.operator === '+') {
    const left = valueOf(e.left as Node);
    if (!left) return null;
    if ('prefix' in left) return left;
    if (typeof left.value !== 'string') return null;
    const right = valueOf(e.right as Node);
    return right && 'value' in right ? { value: left.value + String(right.value) } : { prefix: left.value + (right?.prefix ?? '') };
  }
  return null;
}

/** An attribute as an element ends up with it: not there, written as text, set from an expression, or unknowable. */
type Attr = { kind: 'absent' } | { kind: 'text'; text: string } | { kind: 'expression'; value: Value } | { kind: 'unknown' };

/** What a spread written out as an object sets, by key; null when it could set anything. */
function spread(a: Node): Map<string, Node> | null {
  const e = a.expression as Node;
  if (e.type !== 'ObjectExpression') return null;
  const out = new Map<string, Node>();
  for (const p of e.properties as Node[]) {
    const key = p.type === 'Property' && !p.computed ? (nameOf(p.key) ?? String((p.key as Node).value)) : null;
    if (key === null) return null;
    out.set(key.toLowerCase(), p.value as Node);
  }
  return out;
}

function attribute(el: Node, name: string): Attr {
  let out: Attr = { kind: 'absent' };
  for (const a of (el.attributes ?? []) as Node[]) {
    // The last to set it wins.
    if (a.type === 'BindDirective' && a.name === name) out = { kind: 'unknown' };
    if (a.type === 'SpreadAttribute') {
      const set = spread(a);
      if (!set) out = { kind: 'unknown' };
      else if (set.has(name)) out = { kind: 'expression', value: valueOf(set.get(name)) };
    }
    if (a.type !== 'Attribute' || String(a.name).toLowerCase() !== name) continue;
    if (a.value === true) {
      out = { kind: 'text', text: '' };
      continue;
    }
    const parts = (Array.isArray(a.value) ? a.value : [a.value]) as Node[];
    if (parts.every((p) => p.type === 'Text')) out = { kind: 'text', text: parts.map((p) => String(p.data)).join('') };
    else if (parts.length === 1) out = { kind: 'expression', value: valueOf(parts[0].expression as Node) };
    else {
      const head = parts[0].type === 'Text' ? String(parts[0].data) : '';
      out = { kind: 'expression', value: { prefix: head } };
    }
  }
  return out;
}

/** Whether a boolean attribute is set: null when the source cannot say. */
function flag(el: Node, name: string): boolean | null {
  const a = attribute(el, name);
  if (a.kind === 'absent') return false;
  if (a.kind === 'text') return true;
  if (a.kind === 'unknown' || !a.value || !('value' in a.value)) return null;
  // Svelte renders no attribute for an empty string it works out, yet the browser reads one written as text.
  return a.value.value === '' ? null : Boolean(a.value.value);
}

/** An attribute's whole text, or null when the source cannot say. */
function text(a: Attr): string | null {
  if (a.kind === 'text') return a.text;
  if (a.kind === 'expression' && a.value && 'value' in a.value && typeof a.value.value === 'string') return a.value.value;
  return null;
}

/** The tag an element renders: its own, or the one `<svelte:element>` names outright. */
function tagOf(n: Node): string | null {
  if (n.type === 'RegularElement') return String(n.name).toLowerCase();
  if (n.type !== 'SvelteElement') return null;
  const tag = valueOf(n.tag as Node);
  return tag && 'value' in tag && typeof tag.value === 'string' ? tag.value.toLowerCase() : null;
}

/** The elements of the markup a visitor can be shown, each with whether `hidden` or `inert` keeps them from it. */
function elements(root: unknown, used: ReadonlySet<string>, visit: (n: Node, kept: boolean) => void, kept = false) {
  if (!root || typeof root !== 'object') return;
  if (Array.isArray(root)) {
    for (const r of root) elements(r, used, visit, kept);
    return;
  }
  const n = root as Node;
  if (n.type === 'SnippetBlock' && !used.has(nameOf(n.expression) ?? '')) return;
  if (n.type === 'IfBlock') {
    // A branch the source rules out is never shown.
    const test = valueOf(n.test as Node);
    if (!test || !('value' in test) || test.value) elements(n.consequent, used, visit, kept);
    if (!test || !('value' in test) || !test.value) elements(n.alternate, used, visit, kept);
    return;
  }
  const tag = tagOf(n);
  if (tag === 'template') return;
  const inside = kept || (tag !== null && (flag(n, 'hidden') === true || flag(n, 'inert') === true));
  if (typeof n.type === 'string') visit(n, inside);
  for (const k of Object.keys(n)) if (!SKIP.has(k)) elements(n[k], used, visit, inside);
}

const nameOf = (n: unknown): string | null =>
  n && typeof n === 'object' && (n as Node).type === 'Identifier' ? String((n as Node).name) : null;

/** The snippets something renders or hands on: named somewhere, or written inside a component that receives them. */
function usedSnippets(ast: Node): Set<string> {
  const used = new Set<string>();
  const declared = new Set<unknown>();
  walk([ast.module, ast.instance, ast.fragment], (n) => {
    if (n.type === 'SnippetBlock') declared.add(n.expression);
    if (n.type === 'Identifier' && !declared.has(n)) used.add(String(n.name));
    const boundary = n.type === 'SvelteBoundary';
    if (n.type === 'Component' || n.type === 'SvelteComponent' || boundary)
      for (const child of (n.fragment as Node).nodes as Node[]) {
        const name = child.type === 'SnippetBlock' ? (nameOf(child.expression) ?? '') : null;
        // A boundary renders only these two of its own.
        if (name !== null && (!boundary || name === 'failed' || name === 'pending')) used.add(name);
      }
  });
  return used;
}

/** A name or a chain of members as one string (`player`, `refs.video`, `video['pause']`), else null. */
function pathOf(n: unknown): string | null {
  const e = n as Node | null;
  if (e?.type !== 'MemberExpression') return nameOf(e);
  const object = pathOf(e.object);
  const property = e.property as Node;
  const key = e.computed ? (property.type === 'Literal' ? String(property.value) : null) : nameOf(property);
  return object !== null && key !== null ? `${object}.${key}` : null;
}

const isFunction = (n: Node | null | undefined) =>
  n?.type === 'ArrowFunctionExpression' || n?.type === 'FunctionExpression' || n?.type === 'FunctionDeclaration';

/** The functions the component's scripts declare by name. */
function functionsOf(ast: Node): Map<string, Node> {
  const out = new Map<string, Node>();
  walk([ast.module, ast.instance], (n) => {
    if (n.type === 'FunctionDeclaration' && nameOf(n.id)) out.set(nameOf(n.id)!, n);
    if (n.type === 'VariableDeclarator' && nameOf(n.id) && isFunction(n.init as Node)) out.set(nameOf(n.id)!, n.init as Node);
  });
  return out;
}

/**
 * Whether running a handler can pause the video: it calls `pause()` on the video's `bind:this`, or sets what its
 * `bind:paused` holds, itself or through a function of the component's own.
 */
function pauses(handler: Node, video: { ref: string | null; paused: string | null }, functions: Map<string, Node>): boolean {
  const seen = new Set<Node>();
  const runs = (code: Node): boolean => {
    const named = nameOf(code);
    if (named) {
      const fn = functions.get(named);
      return !!fn && !seen.has(fn) && (seen.add(fn), runs(fn.body as Node));
    }
    let found = false;
    walk(code, (n) => {
      if (found) return false;
      // Setting it to false plays the video.
      if (n.type === 'AssignmentExpression' && video.paused && pathOf(n.left) === video.paused) {
        const to = valueOf(n.right as Node);
        if (!to || !('value' in to) || to.value) found = true;
      }
      if (n.type !== 'CallExpression') return;
      const callee = n.callee as Node;
      if (video.ref && pathOf(callee) === `${video.ref}.pause`) found = true;
      else if (nameOf(callee) && runs(callee)) found = true;
    });
    return found;
  };
  return runs(handler);
}

const bound = (el: Node, name: string): string | null => {
  const b = ((el.attributes ?? []) as Node[]).find((a) => a.type === 'BindDirective' && a.name === name);
  return b ? pathOf(b.expression) : null;
};

/** The click handlers of the buttons a visitor can press. */
function pressed(el: Node): Node[] {
  return ((el.attributes ?? []) as Node[]).flatMap((a) => {
    if (a.type === 'OnDirective' && a.name === 'click' && a.expression) return [a.expression as Node];
    if (a.type !== 'Attribute' || a.name !== 'onclick' || a.value === true) return [];
    const part = (Array.isArray(a.value) ? a.value[0] : a.value) as Node;
    return part?.type === 'ExpressionTag' ? [part.expression as Node] : [];
  });
}

/** The start of a web address naming another host: whole when `complete`, else only once the host has ended. */
const WEB = /^(?:https?:)?\/\/[^/?#\s]+/i;
const WEB_ENDED = /^(?:https?:)?\/\/[^/?#\s]+[/?#]/i;

function webAddress(a: Attr): string | null {
  const whole = text(a)?.trim();
  if (whole !== undefined) return WEB.test(whole) ? whole : null;
  const value = a.kind === 'expression' ? a.value : null;
  const head = value && 'prefix' in value ? value.prefix.trimStart() : '';
  return WEB_ENDED.test(head) ? head : null;
}

const EMPTY: MarkupReport = { problems: [], renders: [] };

/**
 * What `source`'s markup says (see above). Nothing for source that does not parse, which the code checks report, or
 * that is too deeply nested to follow: advice never stops a project from opening.
 */
export function markupReport(source: string): MarkupReport {
  try {
    return read(source);
  } catch {
    return EMPTY;
  }
}

function read(source: string): MarkupReport {
  const ast = svelteCompiler().parse(source, { modern: true }) as unknown as Node;
  const imports = new Map<string, string>();
  walk([ast.module, ast.instance], (n) => {
    if (n.type !== 'ImportDeclaration') return;
    const from = String((n.source as Node).value);
    if (!from.endsWith('.svelte')) return;
    for (const s of n.specifiers as Node[]) if (s.type === 'ImportDefaultSpecifier') imports.set(nameOf(s.local)!, from);
  });

  const videos: Array<{ el: Node; missing: Array<'muted' | 'controls'>; ref: string | null; paused: string | null }> = [];
  const links: Array<{ el: Node; href: string }> = [];
  const handlers: Node[] = [];
  const renders = new Set<string>();
  elements(ast.fragment, usedSnippets(ast), (n, kept) => {
    if (n.type === 'Component' || n.type === 'SvelteComponent') {
      const name = n.type === 'Component' ? String(n.name) : nameOf(n.expression);
      if (name && imports.has(name)) renders.add(imports.get(name)!);
      return;
    }
    const tag = tagOf(n);
    if (tag === 'video' && flag(n, 'autoplay') === true) {
      const missing = (['muted', 'controls'] as const).filter((name) => flag(n, name) === false);
      if (missing.length) videos.push({ el: n, missing, ref: bound(n, 'this'), paused: bound(n, 'paused') });
    }
    if (tag === 'button' && !kept && flag(n, 'disabled') !== true) handlers.push(...pressed(n));
    if (tag === 'a' && !kept && text(attribute(n, 'target'))?.toLowerCase() === '_blank') {
      const rel = attribute(n, 'rel');
      const set = text(rel) ?? (rel.kind === 'expression' && rel.value && 'prefix' in rel.value ? rel.value.prefix : null);
      const safe = set?.toLowerCase().split(/\s+/).includes('noopener');
      // A rel the code works out may well hold it.
      const unknown =
        rel.kind === 'unknown' ||
        (rel.kind === 'expression' && text(rel) === null && !(rel.value && 'value' in rel.value && !rel.value.value));
      const href = webAddress(attribute(n, 'href'));
      if (!safe && !unknown && href) links.push({ el: n, href });
    }
  });

  const at = (n: Node) => {
    const before = source.slice(0, n.start ?? 0).split('\n');
    return { line: before.length, column: before[before.length - 1].length + 1 };
  };
  const functions = videos.length ? functionsOf(ast) : new Map<string, Node>();
  const problems: Array<MarkupProblem & { start: number }> = [];
  for (const v of videos) {
    // A button of the component's own that pauses it is a control too.
    const missing = v.missing.filter((m) => m !== 'controls' || !handlers.some((h) => pauses(h, v, functions)));
    if (missing.length) problems.push({ kind: 'video', missing, ...at(v.el), start: v.el.start ?? 0 });
  }
  for (const l of links) problems.push({ kind: 'link', href: l.href, ...at(l.el), start: l.el.start ?? 0 });
  return { problems: problems.sort((a, b) => a.start - b.start).map(({ start: _, ...p }) => p), renders: [...renders] };
}
