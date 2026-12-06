/**
 * The tag of an item's title one level below its section's heading (#2884), as Foundation's card, step, tab, person
 * and plan sections derive it from their `headingLevel`: `h2` to `h6` whatever the level holds (an unknown one counts as
 * `h2`). Builder's outline reads those titles at that level (generator/shipped-outlines.ts), and code reading a
 * section's markup takes `<svelte:element this={name}>` for a heading where `name` is derived exactly so.
 */
export const ITEM_HEADING = '`h${Math.min(Number(/^h([1-6])$/.exec(headingLevel)?.[1] ?? 2) + 1, 6)}`';

/** The tag ITEM_HEADING gives an item's title for a section's `headingLevel`. */
export function itemHeadingFor(headingLevel: unknown): string {
  const level = typeof headingLevel === 'string' ? /^h([1-6])$/.exec(headingLevel)?.[1] : undefined;
  return `h${Math.min(Number(level ?? 2) + 1, 6)}`;
}

type AstNode = { type: string; start?: number; end?: number; [key: string]: unknown };

/** Keys of a parsed Svelte source that hold no code. */
const SKIP = new Set(['css', 'comments', 'options', 'metadata', 'loc', 'name_loc', 'start', 'end']);

function walk(
  value: unknown,
  visit: (n: AstNode, parent: AstNode | undefined, grand: AstNode | undefined) => void,
  parent?: AstNode,
  grand?: AstNode
): void {
  if (!value || typeof value !== 'object') return;
  if (Array.isArray(value)) return value.forEach((v) => walk(v, visit, parent, grand));
  const n = value as AstNode;
  if (typeof n.type !== 'string') return;
  visit(n, parent, grand);
  for (const [k, v] of Object.entries(n)) if (!SKIP.has(k)) walk(v, visit, n, parent);
}

/**
 * The names a parsed Svelte component (`parse(source, { modern: true })`) gives an item heading's tag: each declared
 * once at the top of its script as `const name = $derived(ITEM_HEADING)` and named nowhere else but as the tag of a
 * `<svelte:element>` (no list index, `let:` or other binding takes it again), in a source that only calls `Math`'s
 * methods and `Number` (never binds, assigns or hands either on), so the tag is a heading.
 */
export function itemHeadingNames(root: AstNode, source: string): Set<string> {
  const body = ((root.instance as { content?: { body?: AstNode[] } } | null | undefined)?.content?.body ?? []) as AstNode[];
  const declared = new Map<string, AstNode>();
  for (const st of body) {
    const decls = st.type === 'VariableDeclaration' && st.kind === 'const' ? (st.declarations as AstNode[]) : [];
    if (decls.length !== 1) continue;
    const id = decls[0].id as AstNode;
    const init = decls[0].init as AstNode | null;
    const args = init?.type === 'CallExpression' ? (init.arguments as AstNode[]) : [];
    const callee = init?.callee as AstNode | undefined;
    if (
      id.type === 'Identifier' &&
      callee?.type === 'Identifier' &&
      callee.name === '$derived' &&
      args.length === 1 &&
      source.slice(args[0].start, args[0].end) === ITEM_HEADING
    )
      declared.set(String(id.name), id);
  }
  if (!declared.size) return new Set();
  const out = new Set(declared.keys());
  let globals = true;
  walk(root, (n, parent, grand) => {
    // Names the template binds as plain strings: a list's index and a bare `let:`.
    if (n.type === 'EachBlock' && typeof n.index === 'string') out.delete(n.index);
    if (n.type === 'LetDirective') out.delete(String(n.name));
    if (n.type !== 'Identifier') return;
    const name = String(n.name);
    if (name === 'Math' || name === 'Number') {
      const method =
        name === 'Math' &&
        parent?.type === 'MemberExpression' &&
        parent.object === n &&
        !parent.computed &&
        grand?.type === 'CallExpression' &&
        grand.callee === parent;
      const called = name === 'Number' && parent?.type === 'CallExpression' && parent.callee === n;
      if (!method && !called) globals = false;
      return;
    }
    if (out.has(name) && declared.get(name) !== n && !(parent?.type === 'SvelteElement' && parent.tag === n)) out.delete(name);
  });
  return globals ? out : new Set();
}
