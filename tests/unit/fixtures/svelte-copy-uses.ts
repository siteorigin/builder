/**
 * How a code component's Svelte source uses one of its properties, read from the parsed source, for the check that
 * the copy Builder lets a live session's Copy Editor change on Foundation's code sections (src/engine/shipped-copy.ts)
 * is copy in the release's own markup. Strict on purpose: any use it does not know is a problem, so a release that
 * starts using a property some other way fails the check until someone looks.
 *
 * A property is copy when every reference to it is one of:
 * - `has(prop)`, the site's runtime test of whether it shows, which a Copy Editor's edit never changes: read only
 *   through operators on true and false into an `{#if}`, a markup expression or a top-level `$derived(…)`, never where
 *   a function, an effect or another call could run again when it is reworded;
 * - `{prop}`, the words of a text element (or of a `<svelte:element>` whose tag is a property choosing only headings
 *   and paragraphs, or an item's heading derived as shared/item-heading.ts reads it);
 * - the picture of the runtime's `<SoImage image={prop}>`, or the rich text of its `<SoRichText value={prop}>`, given
 *   nothing else that changes how they show it;
 * - `<SoLink link={…}>{prop}</SoLink>`, the words of the runtime's link, whose destination is another property;
 * - `{@render snippet(prop)}` where `{prop}` could be, a snippet of the source's own that only lays the words out
 *   (viaSnippet): it shows its parameter as words, whole or split where every character is kept, and only tests it.
 * Each shown outside any other link, button, control, list (`{#each}`), snippet or other component, and in no element that
 * acts (a role, a tab stop, an event handler) or that something else may name by its ID.
 *
 * One field of a list property's items (`field`) is read the same way, where the list is only tested for being set
 * and repeated by one `{#each list as row}`: every `row.field` (or `row?.field`) is one of the uses above, shown inside
 * that list and no other, and the row is never handed on whole.
 */
import { parse } from 'svelte/compiler';
import type { PropSchema } from '@shared/types';
import { itemHeadingNames } from '@shared/item-heading';

/** What a use shows: words, rich text, a picture; or only whether it is set. */
export type CopyUse = 'presence' | 'text' | 'rich' | 'image';

type AstNode = { type: string; start?: number; [key: string]: unknown };

/** Elements whose words a property may be. */
const TEXT_ELEMENTS = new Set(['p', 'span', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'figcaption', 'div', 'strong', 'em', 'small', 'dt', 'dd', 'li', 'blockquote', 'cite', 'summary']);
/** Elements a shown property may sit inside: layout and text, never a link, a button, a control or a label. */
const CONTAINERS = new Set([...TEXT_ELEMENTS, 'section', 'header', 'footer', 'figure', 'article', 'aside', 'main', 'hgroup', 'ul', 'ol', 'dl', 'details', 'nav']);
/** The runtime's own modules, exactly as a shipped component imports them. */
const RUNTIME = { has: '../runtime/util.js', activeItem: '../runtime/util.js', SoImage: '../runtime/Image.svelte', SoRichText: '../runtime/RichText.svelte', SoLink: '../runtime/Link.svelte' };
/**
 * What else each runtime component may be given beside the property it shows: none of it changes how it shows it. An
 * image's `frame` (parallax) wraps the same picture in a box that moves it.
 */
const HELPER_ATTRIBUTES: Record<'image' | 'rich', Set<string>> = { image: new Set(['image', 'eager', 'class', 'sizes', 'fallbackAlt', 'frame']), rich: new Set(['value', 'class', 'data-so-text']) };
/** Keys of the parsed source that hold no code. */
const SKIP = new Set(['css', 'comments', 'options', 'metadata', 'loc', 'name_loc', 'start', 'end']);

export interface CopyUses {
  /** What each reference shows. */
  uses: CopyUse[];
  /** Every reference that is not one of the uses above, and anything else that keeps the check from holding. */
  problems: string[];
}

/** The names a pattern (`a`, `{ a, b: c }`, `[a, ...b]`, `a = 1`) binds. */
function boundBy(pattern: unknown): string[] {
  const p = pattern as AstNode | null;
  if (!p) return [];
  if (p.type === 'Identifier') return [String(p.name)];
  if (p.type === 'ObjectPattern') return (p.properties as AstNode[]).flatMap((q) => boundBy(q.type === 'RestElement' ? q.argument : q.value));
  if (p.type === 'ArrayPattern') return (p.elements as unknown[]).flatMap(boundBy);
  if (p.type === 'AssignmentPattern') return boundBy(p.left);
  if (p.type === 'RestElement') return boundBy(p.argument);
  return [];
}

/** Whether anything under `value` binds `name`: a variable, a function or its parameter, a list's item or index, a snippet or its parameter, a `let:`. */
function bindsIn(value: unknown, name: string): boolean {
  if (!value || typeof value !== 'object') return false;
  if (Array.isArray(value)) return value.some((v) => bindsIn(v, name));
  const n = value as AstNode;
  if (typeof n.type !== 'string') return false;
  const names =
    n.type === 'VariableDeclarator' || n.type === 'ClassDeclaration'
      ? boundBy(n.id)
      : /Function/.test(n.type)
        ? [...boundBy(n.id), ...((n.params as unknown[] | undefined) ?? []).flatMap(boundBy)]
        : n.type === 'EachBlock'
          ? [...boundBy(n.context), ...(typeof n.index === 'string' ? [n.index] : [])]
          : n.type === 'SnippetBlock'
            ? [...boundBy(n.expression), ...(n.parameters as unknown[]).flatMap(boundBy)]
            : n.type === 'CatchClause'
              ? boundBy(n.param)
              : n.type === 'LetDirective'
                ? [String(n.name), ...boundBy(n.expression)]
                : n.type === 'AwaitBlock'
                  ? [...boundBy(n.value), ...boundBy(n.error)]
                  : [];
  return names.includes(name) || Object.entries(n).some(([k, v]) => !SKIP.has(k) && bindsIn(v, name));
}

/**
 * Whether splitting words at a regular expression's `pattern` keeps every character of them: what it matches is all
 * one capturing group, which a split keeps, between assertions that match nothing; or it matches nothing at all.
 */
export function keepsEveryCharacter(pattern: string): boolean {
  let depth = 0;
  let inClass = false;
  let captures = 0;
  let outer = 0;
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === '\\') {
      if (depth === 0) return false;
      i++;
    } else if (inClass) {
      if (c === ']') inClass = false;
    } else if (c === '[') {
      if (depth === 0) return false;
      inClass = true;
    } else if (c === '(') {
      const rest = pattern.slice(i + 1);
      const assertion = /^\?(?:=|!|<=|<!)/.test(rest);
      const capture = !rest.startsWith('?') || /^\?<[^=!]/.test(rest);
      if (depth === 0 && !assertion && !capture) return false;
      if (capture) {
        captures++;
        if (depth === 0) outer++;
      }
      depth++;
    } else if (c === ')') depth--;
    else if (depth === 0) return false;
  }
  return outer <= 1 && captures === outer;
}

/**
 * How `source` uses its property `prop`, whose schemas (all of the component's) are `properties`; with `field`, how it
 * uses that field of the items of `prop`, a list.
 */
export function copyUses(source: string, prop: string, properties: Record<string, PropSchema>, field?: string): CopyUses {
  const problems: string[] = [];
  const uses: CopyUse[] = [];
  const root = parse(source, { modern: true }) as unknown as AstNode & { fragment: AstNode; instance?: { content: AstNode & { body: AstNode[] } } };
  const lineOf = (n: AstNode) => (typeof n.start === 'number' ? source.slice(0, n.start).split('\n').length : '?');
  const body = root.instance?.content.body ?? [];
  const named = (n: AstNode | undefined) => (n?.type === 'RegularElement' || n?.type === 'Component' ? `<${String(n.name)}>` : (n?.type ?? 'nothing'));

  // The names the runtime's helpers are imported under, from the runtime itself.
  const local = { has: undefined as string | undefined, activeItem: undefined as string | undefined, SoImage: undefined as string | undefined, SoRichText: undefined as string | undefined, SoLink: undefined as string | undefined };
  for (const s of body) {
    if (s.type !== 'ImportDeclaration') continue;
    const from = String((s.source as { value: unknown }).value);
    for (const spec of s.specifiers as AstNode[]) {
      const name = String((spec.local as AstNode).name);
      if (spec.type === 'ImportSpecifier' && (spec.imported as AstNode).name === 'has' && from === RUNTIME.has) local.has = name;
      if (spec.type === 'ImportSpecifier' && (spec.imported as AstNode).name === 'activeItem' && from === RUNTIME.activeItem) local.activeItem = name;
      if (spec.type === 'ImportDefaultSpecifier' && name === 'SoImage' && from === RUNTIME.SoImage) local.SoImage = name;
      if (spec.type === 'ImportDefaultSpecifier' && name === 'SoRichText' && from === RUNTIME.SoRichText) local.SoRichText = name;
      if (spec.type === 'ImportDefaultSpecifier' && name === 'SoLink' && from === RUNTIME.SoLink) local.SoLink = name;
    }
  }

  // The properties as `$props()` gives them, each by its own name (a rename is a second name to follow).
  const declared = new Set<unknown>();
  const propNames = new Set<string>();
  let propsCalls = 0;
  const propsDeclarators = new Set<unknown>();
  for (const s of body) {
    if (s.type !== 'VariableDeclaration') continue;
    for (const d of s.declarations as AstNode[]) {
      const init = d.init as AstNode | null;
      if (init?.type !== 'CallExpression' || (init.callee as AstNode).type !== 'Identifier' || (init.callee as AstNode).name !== '$props') continue;
      propsCalls++;
      propsDeclarators.add(d);
      const pattern = d.id as AstNode;
      if (pattern.type !== 'ObjectPattern') {
        problems.push(`$props() is not destructured, so “${prop}” cannot be followed.`);
        continue;
      }
      for (const p of pattern.properties as AstNode[]) {
        if (p.type !== 'Property') continue;
        const key = String((p.key as AstNode).name ?? '');
        const value = p.value as AstNode;
        const binding = value.type === 'AssignmentPattern' ? (value.left as AstNode) : value;
        if (binding.type === 'Identifier' && binding.name === key) propNames.add(key);
        if (key !== prop) continue;
        if (binding.type !== 'Identifier' || binding.name !== prop) problems.push(`“${prop}” is taken from $props() under another name.`);
        declared.add(p.key);
        declared.add(binding);
      }
    }
  }
  if (propsCalls > 1) problems.push('$props() is called more than once.');
  if (!declared.size) problems.push(`“${prop}” is not taken from $props().`);

  // Every other name the source binds: a variable, a parameter, a list's item, a snippet's, a `let:` or `{@const}`.
  const rebound = new Set<string>();
  /** Each `{#snippet}` of the source, by its name (the last, where one name is declared twice: binds says so). */
  const snippets = new Map<string, AstNode>();
  // How many times something other than a list's row or a function's parameter binds each name: a row is followed
  // only where its name means nothing else, so the nearest block or function binding it is the one that does.
  const binds = new Map<string, number>();
  const bind = (names: string[], scoped = false) => names.forEach((x) => (rebound.add(x), scoped || binds.set(x, (binds.get(x) ?? 0) + 1)));
  const collect = (value: unknown) => {
    if (!value || typeof value !== 'object') return;
    if (Array.isArray(value)) return value.forEach(collect);
    const n = value as AstNode;
    if (typeof n.type !== 'string') return;
    if (n.type === 'VariableDeclarator' && !propsDeclarators.has(n)) bind(boundBy(n.id));
    if (n.type === 'FunctionDeclaration' || n.type === 'FunctionExpression' || n.type === 'ArrowFunctionExpression') {
      bind(boundBy(n.id));
      bind(((n.params as unknown[] | undefined) ?? []).flatMap(boundBy), true);
    }
    if (n.type === 'CatchClause') bind(boundBy(n.param));
    if (n.type === 'EachBlock') bind(boundBy(n.context), true);
    if (n.type === 'EachBlock' && typeof n.index === 'string') bind([n.index]);
    if (n.type === 'SnippetBlock') bind([...boundBy(n.expression), ...(n.parameters as unknown[]).flatMap(boundBy)]);
    if (n.type === 'LetDirective') bind([String(n.name), ...boundBy(n.expression)]);
    if (n.type === 'AwaitBlock') bind([...boundBy(n.value), ...boundBy(n.error)]);
    if (n.type === 'ClassDeclaration') bind(boundBy(n.id));
    if (n.type === 'SnippetBlock' && (n.expression as AstNode).type === 'Identifier') snippets.set(String((n.expression as AstNode).name), n);
    for (const [k, v] of Object.entries(n)) if (!SKIP.has(k)) collect(v);
  };
  collect(root);
  for (const [helper, name] of Object.entries(local)) if (name && rebound.has(name)) problems.push(`“${name}” is bound again, so it may not be the runtime’s ${helper}.`);
  if (rebound.has(prop)) problems.push(`“${prop}” is bound again besides $props().`);

  /** Why an element acts, or may be named by its ID, so that words inside it are more than copy; null when neither. */
  const acts = (el: AstNode): string | null => {
    for (const a of (el.attributes as AstNode[] | undefined) ?? []) {
      if (a.type === 'SpreadAttribute') return 'is given attributes it spreads';
      if (a.type === 'OnDirective') return 'handles events';
      if (a.type !== 'Attribute') continue;
      const name = String(a.name).toLowerCase();
      if (name === 'role' || name === 'tabindex' || name === 'contenteditable' || name.startsWith('on')) return `has ${name}`;
      // The section's own anchor is the only ID: any other may name a landmark, a control or a description.
      const value = a.value as AstNode | true;
      if (name === 'id' && !(value !== true && !Array.isArray(value) && value.type === 'ExpressionTag' && (value.expression as AstNode).type === 'Identifier' && (value.expression as AstNode).name === 'so_id')) return 'has an ID';
    }
    return null;
  };
  /** What the messages call what is read: the property, or one field of its items. */
  const what = field === undefined ? prop : `${prop}.${field}`;
  /** The `{#each}` of the list whose row a field is read from, while one is. */
  let shownIn: AstNode | null = null;
  /** The runtime's link, rendered as a link, or with no destination as a plain container (`card`) and nothing else. */
  const isLink = (a: AstNode | undefined) => {
    if (!local.SoLink || a?.type !== 'Component' || a.name !== local.SoLink) return false;
    const card = (a.attributes as AstNode[]).find((x) => x.type === 'Attribute' && x.name === 'card');
    const value = card?.value as AstNode[] | true | undefined;
    return !card || (Array.isArray(value) && value.length === 1 && value[0].type === 'Text' && CONTAINERS.has(String(value[0].data)));
  };
  /** Whether everything from `chain[from]` up to the root is layout or text a property may show inside. */
  const placedPlainly = (chain: AstNode[], from: number, n: AstNode): boolean => {
    for (let i = from; i >= 0; i--) {
      const a = chain[i];
      if (a.type === 'Fragment' || a.type === 'IfBlock' || a.type === 'Root' || (a.type === 'EachBlock' && a === shownIn)) continue;
      const element = (a.type === 'RegularElement' && CONTAINERS.has(String(a.name))) || (a.type === 'SvelteElement' && headingTag(a)) || isLink(a);
      const why = element ? acts(a) : null;
      if (element && !why) continue;
      problems.push(`“${what}” at line ${lineOf(n)} is inside ${named(a)}${why ? `, which ${why}` : ''}.`);
      return false;
    }
    return true;
  };
  /** Whether a property is one the source takes from $props() and never binds again, choosing only headings and paragraphs. */
  const choosesHeading = (name: string): boolean => {
    if (!propNames.has(name) || rebound.has(name)) return false;
    const schema = Object.hasOwn(properties, name) ? properties[name] : undefined;
    return schema?.type === 'enum' && schema.options.length > 0 && schema.options.every((o) => /^(h[1-6]|p|span|div)$/.test(o.value));
  };
  /** The names the script gives an item's heading, a tag that is always a heading (shared/item-heading.ts). */
  const itemHeadings = itemHeadingNames(root, source);
  /** Whether a `<svelte:element>`'s tag is a text element, a property choosing only headings and paragraphs, or an item heading derived from one. */
  const headingTag = (el: AstNode): boolean => {
    const tag = el.tag as AstNode | string;
    if (typeof tag === 'string') return TEXT_ELEMENTS.has(tag);
    if (tag.type === 'Literal') return TEXT_ELEMENTS.has(String(tag.value));
    if (tag.type !== 'Identifier') return false;
    const name = String(tag.name);
    return choosesHeading(name) || itemHeadings.has(name);
  };
  /**
   * Whether a presence test (`chain` ends at the `has()` call) is read again with nothing running again: only through
   * operators on true and false, into an `{#if}`, a markup expression, or a `$derived(…)` the script declares at its
   * top. Anything else (a function, an effect, another call) could do more each time the words change.
   */
  const PURE = new Set(['LogicalExpression', 'UnaryExpression', 'ConditionalExpression', 'BinaryExpression']);
  const settled = (chain: AstNode[]): boolean => {
    let i = chain.length - 1;
    while (i > 0 && PURE.has(chain[i - 1].type)) i--;
    const into = chain[i - 1];
    if (into?.type === 'IfBlock' && into.test === chain[i]) return true;
    if (into?.type === 'ExpressionTag' && chain.includes(root.fragment)) return true;
    const derived = into?.type === 'CallExpression' && (into.callee as AstNode).type === 'Identifier' && (into.callee as AstNode).name === '$derived';
    return derived && chain[i - 2]?.type === 'VariableDeclarator' && chain[i - 3]?.type === 'VariableDeclaration' && chain[i - 4] === root.instance?.content;
  };

  /** The pattern of a regular expression the script declares once at its top as a `const`, and never assigns; null otherwise. */
  const regexConst = (e: AstNode | undefined): string | null => {
    if (e?.type !== 'Identifier' || binds.get(String(e.name)) !== 1 || assigned(String(e.name))) return null;
    for (const s of body) {
      if (s.type !== 'VariableDeclaration' || s.kind !== 'const') continue;
      for (const d of s.declarations as AstNode[]) {
        const init = d.init as AstNode | null;
        if ((d.id as AstNode).type === 'Identifier' && (d.id as AstNode).name === e.name && init?.type === 'Literal' && init.regex) return String((init.regex as { pattern: string }).pattern);
      }
    }
    return null;
  };
  /** Whether every node of `path` is a `{#if}` or a fragment, but for at most one `<bdo>` given only its direction when `bdo`. */
  const laidOutOnly = (path: AstNode[], bdo: boolean): boolean => {
    let isolated = 0;
    return path.every((a) => {
      if (a.type === 'Fragment' || a.type === 'IfBlock') return true;
      const attrs = (a.attributes as AstNode[] | undefined) ?? [];
      const dir = attrs.length === 1 && attrs[0].type === 'Attribute' && attrs[0].name === 'dir' && Array.isArray(attrs[0].value) && (attrs[0].value as AstNode[]).length === 1 && /^(ltr|rtl)$/.test(String((attrs[0].value as AstNode[])[0].data));
      return bdo && a.type === 'RegularElement' && a.name === 'bdo' && dir && ++isolated === 1;
    });
  };
  /**
   * A property, or a row's field, handed to a snippet of the source's own to lay out (`{@render prose(item.text)}`),
   * followed into it: true when the call is one to follow, its findings said. The snippet's parameter is shown when it
   * is the words of where it is rendered, `{param}`, or as the pieces `{#each String(param).split(R) as part}` gives,
   * each `{part}` alone or in a `<bdo>` given only its direction, where splitting at R (a regular expression the script
   * declares) keeps every character; it may also be tested with `R.test(param)` in an `{#if}`, which only chooses how
   * the same words are laid out. Only `{#if}`s stand between those words and the render; any other use is a problem.
   */
  const viaSnippet = (n: AstNode, chain: AstNode[]): boolean => {
    const call = chain.at(-1)!;
    const render = chain.at(-2)!;
    const callee = call.callee as AstNode;
    const args = call.arguments as AstNode[];
    if (render.type !== 'RenderTag' || render.expression !== call || callee.type !== 'Identifier') return false;
    const name = String(callee.name);
    const block = snippets.get(name);
    const params = (block?.parameters as AstNode[] | undefined) ?? [];
    const param = params[args.indexOf(n)];
    if (!block || binds.get(name) !== 1 || params.length !== args.length || args.some((a) => a.type === 'SpreadElement') || param?.type !== 'Identifier') return false;
    const own = String(param.name);
    const found: string[] = [];
    let shows = false;
    const refuse = (m: AstNode, why: string) => found.push(`“${what}” at line ${lineOf(n)} is ${why} in ${name}() at line ${lineOf(m)}.`);
    /** Every reference to `target` under `value`, with the nodes above it from `value` down. */
    const refs = (value: unknown, target: string, path: AstNode[], out: Array<[AstNode, AstNode[]]> = []) => {
      if (!value || typeof value !== 'object') return out;
      if (Array.isArray(value)) return (value.forEach((v) => refs(v, target, path, out)), out);
      const m = value as AstNode;
      if (typeof m.type !== 'string') return out;
      const parent = path.at(-1);
      const member = parent?.type === 'MemberExpression' && parent.property === m && !parent.computed;
      const key = parent?.type === 'Property' && parent.key === m && !parent.computed && !parent.shorthand;
      if (m.type === 'Identifier' && m.name === target && !member && !key) out.push([m, path]);
      for (const [k, v] of Object.entries(m)) if (!SKIP.has(k)) refs(v, target, [...path, m], out);
      return out;
    };
    // The parameter means what it is given everywhere in the snippet only when nothing in it binds the name again.
    if (bindsIn(block.body, own)) {
      refuse(block, `handed to a snippet that binds “${own}” again`);
    } else {
      for (const [m, path] of refs(block.body, own, [])) {
        const parent = path.at(-1)!;
        const holder = path.at(-2);
        const fn = parent.callee as AstNode | undefined;
        const only = parent.type === 'CallExpression' && (parent.arguments as AstNode[]).length === 1;
        if (parent.type === 'ExpressionTag' && holder?.type === 'Fragment') {
          if (laidOutOnly(path.slice(0, -1), false)) shows = true;
          else refuse(m, `shown inside ${named(path.slice(0, -1).findLast((a) => a.type !== 'Fragment' && a.type !== 'IfBlock'))}`);
          continue;
        }
        // `R.test(param)`, choosing in an `{#if}` how the words are laid out.
        if (only && fn?.type === 'MemberExpression' && !fn.computed && (fn.property as AstNode).name === 'test' && regexConst(fn.object as AstNode) !== null && holder?.type === 'IfBlock' && holder.test === parent && laidOutOnly(path.slice(0, -2), false)) continue;
        // `{#each String(param).split(R) as part}`, each part shown as words where the rest of the words are.
        const split = path.at(-2);
        const splitCall = path.at(-3);
        const each = path.at(-4);
        const pattern = splitCall?.type === 'CallExpression' && (splitCall.arguments as AstNode[]).length === 1 ? regexConst((splitCall.arguments as AstNode[])[0]) : null;
        const piece = each?.type === 'EachBlock' && (each.context as AstNode | null)?.type === 'Identifier' ? String((each.context as AstNode).name) : null;
        if (
          only &&
          fn?.type === 'Identifier' &&
          fn.name === 'String' &&
          !rebound.has('String') &&
          split?.type === 'MemberExpression' &&
          split.object === parent &&
          !split.computed &&
          (split.property as AstNode).name === 'split' &&
          splitCall!.callee === split &&
          pattern !== null &&
          keepsEveryCharacter(pattern) &&
          each!.expression === splitCall &&
          piece !== null &&
          piece !== own &&
          laidOutOnly(path.slice(0, -4), false)
        ) {
          const pieces = refs(each!.body, piece, [each!]);
          const plain = pieces.every(([, p]) => p.at(-1)!.type === 'ExpressionTag' && p.at(-2)?.type === 'Fragment' && laidOutOnly(p.slice(1, -1), true));
          // Bound nowhere else in the list's body, so each reference is the piece.
          if (plain && pieces.length && !bindsIn(each!.body, piece)) {
            shows = true;
            continue;
          }
          refuse(m, `split into pieces shown other than as words`);
          continue;
        }
        refuse(m, `used in a ${parent.type}${holder ? ` inside a ${holder.type}` : ''}`);
      }
    }
    problems.push(...found);
    // The render itself: the words of a text element, placed as any words are.
    const holder = chain.at(-3);
    const el = chain.at(-4);
    const text = holder?.type === 'Fragment' && ((el?.type === 'RegularElement' && TEXT_ELEMENTS.has(String(el.name))) || (el?.type === 'SvelteElement' && headingTag(el)) || isLink(el));
    if (!text) problems.push(`“${what}” at line ${lineOf(n)} is the words of ${named(holder?.type === 'Fragment' ? el : holder)}.`);
    else if (placedPlainly(chain, chain.length - 4, n) && shows) uses.push('text');
    return true;
  };

  const reference = (n: AstNode, chain: AstNode[]) => {
    const parent = chain.at(-1)!;
    const args = parent.arguments as AstNode[] | undefined;
    if (parent.type === 'CallExpression' && local.has && (parent.callee as AstNode).type === 'Identifier' && (parent.callee as AstNode).name === local.has && args?.length === 1 && args[0] === n) {
      if (!settled(chain)) return void problems.push(`“${what}” at line ${lineOf(n)} is tested for being set where more than the test may run again.`);
      return void uses.push('presence');
    }
    if (parent.type === 'CallExpression' && viaSnippet(n, chain)) return;
    if (parent.type === 'ExpressionTag' && parent.expression === n) {
      const holder = chain.at(-2);
      if (holder?.type === 'Fragment') {
        const el = chain.at(-3);
        const text = (el?.type === 'RegularElement' && TEXT_ELEMENTS.has(String(el.name))) || (el?.type === 'SvelteElement' && headingTag(el)) || isLink(el);
        if (!text) return void problems.push(`“${what}” at line ${lineOf(n)} is the words of ${named(el)}.`);
        if (placedPlainly(chain, chain.length - 3, n)) uses.push('text');
        return;
      }
      if (holder?.type === 'Attribute') {
        const owner = chain.at(-3);
        const kind = owner?.type === 'Component' && owner.name === local.SoImage && holder.name === 'image' ? 'image' : owner?.type === 'Component' && owner.name === local.SoRichText && holder.name === 'value' ? 'rich' : null;
        if (!kind) return void problems.push(`“${what}” at line ${lineOf(n)} is the ${String(holder.name)} attribute of ${named(owner)}.`);
        // The whole value, and nothing beside it that changes how the runtime shows it.
        const others = (owner!.attributes as AstNode[]).filter((a) => a !== holder);
        const extra = others.find((a) => a.type !== 'Attribute' || !HELPER_ATTRIBUTES[kind].has(String(a.name)) || a.name === holder.name);
        if (holder.value !== parent) return void problems.push(`“${what}” at line ${lineOf(n)} is part of the ${String(holder.name)} given to ${named(owner)}.`);
        if (extra) return void problems.push(`“${what}” at line ${lineOf(n)} is shown by ${named(owner)} given ${extra.type === 'Attribute' ? `“${String(extra.name)}”` : extra.type}.`);
        if (placedPlainly(chain, chain.length - 4, n)) uses.push(kind);
        return;
      }
    }
    problems.push(`“${what}” at line ${lineOf(n)} is used in a ${parent.type}${chain.at(-2) ? ` inside a ${chain.at(-2)!.type}` : ''}.`);
  };

  /** The row each `{#each}` of the list binds, by the block: a plain name nothing but rows and parameters binds. */
  const rows = new Map<AstNode, string>();
  /** A use of the list itself while one of its items' fields is read: a presence test, an `{#each}`, or the runtime's activeItem(). */
  const listReference = (n: AstNode, chain: AstNode[]) => {
    const parent = chain.at(-1)!;
    if (parent.type === 'EachBlock' && parent.expression === n) {
      const row = parent.context as AstNode | null;
      if (row?.type !== 'Identifier' || binds.has(String(row.name))) return void problems.push(`“${prop}” at line ${lineOf(n)} is repeated with its row bound other than by a plain name of its own.`);
      return void rows.set(parent, String(row.name));
    }
    const args = parent.arguments as AstNode[] | undefined;
    const calls = (name: string | undefined) => !!name && parent.type === 'CallExpression' && (parent.callee as AstNode).type === 'Identifier' && (parent.callee as AstNode).name === name && args?.[0] === n;
    // The active item's ID, which reads nothing of an item but its ID.
    if (calls(local.activeItem) && args?.length === 3) return;
    if (calls(local.has) && args?.length === 1 && settled(chain)) return;
    problems.push(`“${prop}” at line ${lineOf(n)} is used in a ${parent.type}, not only repeated.`);
  };
  /** The nearest block or function in `chain` that binds `name`. */
  /**
   * The nearest block or function in `chain` that binds `name` where the end of `chain` is: a block's row only in its
   * body and key (its list and its `{:else}` are outside it), a function's parameters only in it.
   */
  const binder = (chain: AstNode[], name: string): AstNode | undefined =>
    chain.findLast((a, i) => {
      const inside = chain[i + 1];
      if (a.type === 'EachBlock') return boundBy(a.context).includes(name) && (inside === a.body || inside === a.key);
      return /Function/.test(a.type) && ((a.params as unknown[] | undefined) ?? []).flatMap(boundBy).includes(name);
    });
  /** Whether anything assigns to `name` (`name = …`, `name++`), so what it was declared as may not be what is called. */
  const assigned = (name: string): boolean => {
    let found = false;
    const look = (value: unknown) => {
      if (found || !value || typeof value !== 'object') return;
      if (Array.isArray(value)) return value.forEach(look);
      const m = value as AstNode;
      const target = m.type === 'AssignmentExpression' || m.type === 'ForOfStatement' || m.type === 'ForInStatement' ? (m.left as AstNode) : m.type === 'UpdateExpression' ? (m.argument as AstNode) : null;
      if (target && boundBy(target).includes(name)) found = true;
      for (const [k, v] of Object.entries(m)) if (!SKIP.has(k)) look(v);
    };
    look(root);
    return found;
  };
  /**
   * The helper a row is handed to: a function the script declares once at its top and never assigns, called by that
   * name (bound nowhere nearer) with the row as a plain argument, which takes it as a plain parameter and never reads
   * `arguments`. 'other' when it reads nothing of the row but other fields; 'field' when it reads the field, which is
   * more than showing it, said for someone to read; null when the row cannot be followed into it.
   */
  const handedTo = (n: AstNode, call: AstNode, chain: AstNode[]): 'other' | 'field' | null => {
    const callee = call.callee as AstNode;
    const args = call.arguments as AstNode[];
    const at = args.indexOf(n);
    if (callee.type !== 'Identifier' || at < 0 || args.some((a) => a.type === 'SpreadElement')) return null;
    const name = String(callee.name);
    if (binds.get(name) !== 1 || binder(chain, name) || assigned(name)) return null;
    let fn: AstNode | undefined;
    for (const s of body) {
      if (s.type === 'FunctionDeclaration' && (s.id as AstNode).name === name) fn = s;
      if (s.type === 'VariableDeclaration' && s.kind === 'const') for (const d of s.declarations as AstNode[]) if ((d.id as AstNode).name === name && /Function/.test(String((d.init as AstNode | null)?.type))) fn = d.init as AstNode;
    }
    const param = (fn?.params as AstNode[] | undefined)?.[at];
    if (!fn || param?.type !== 'Identifier') return null;
    const own = String(param.name);
    let reads: 'other' | 'field' | null = 'other';
    const look = (value: unknown, inner: AstNode[]) => {
      if (!value || typeof value !== 'object') return;
      if (Array.isArray(value)) return value.forEach((v) => look(v, inner));
      const m = value as AstNode;
      if (typeof m.type !== 'string') return;
      if (m.type === 'Identifier' && m.name === 'arguments') reads = null;
      if (m.type === 'Identifier' && m.name === own && m !== param && binder(inner, own) === fn) {
        const parent = inner.at(-1);
        const member = parent?.type === 'MemberExpression' && parent.object === m && !parent.computed;
        if (!member) reads = null;
        else if ((parent.property as AstNode).name === field) {
          problems.push(`“${what}” at line ${lineOf(m)} is read by ${name}().`);
          if (reads) reads = 'field';
        }
      }
      for (const [k, v] of Object.entries(m)) if (!SKIP.has(k)) look(v, [...inner, m]);
    };
    look(fn, []);
    return reads;
  };
  /** A use of a row of the list: its field read as copy, another field, or the row handed on whole. */
  const rowReference = (n: AstNode, chain: AstNode[], each: AstNode) => {
    const parent = chain.at(-1);
    const helper = parent?.type === 'CallExpression' ? handedTo(n, parent, chain) : null;
    if (helper === 'other') return;
    if (helper === 'field') {
      // What the helper's answer is used as, as any use of the field would be read, so a person reads that too.
      shownIn = each;
      reference(parent!, chain.slice(0, -1));
      shownIn = null;
      return;
    }
    if (parent?.type !== 'MemberExpression' || parent.object !== n || parent.computed) return void problems.push(`“${what}” at line ${lineOf(n)}: its row is handed on whole, in a ${parent?.type ?? 'nothing'}.`);
    if ((parent.property as AstNode).name !== field) return;
    // `row?.field` is the same read, inside the chain that makes it optional.
    const chained = chain.at(-2)?.type === 'ChainExpression' && chain.at(-2)!.expression === parent;
    shownIn = each;
    reference(chained ? chain.at(-2)! : parent, chain.slice(0, chained ? -2 : -1));
    shownIn = null;
  };

  const walk = (value: unknown, chain: AstNode[]) => {
    if (!value || typeof value !== 'object') return;
    if (Array.isArray(value)) return value.forEach((v) => walk(v, chain));
    const n = value as AstNode;
    if (typeof n.type !== 'string') return;
    // A directive named by the property (`style:heading`, `class:heading`) reads it with no identifier to follow.
    if (n.type.endsWith('Directive') && n.name === prop) problems.push(`“${prop}” at line ${lineOf(n)} names a ${n.type}.`);
    if (n.type === 'Identifier' && n.name === prop && !declared.has(n)) {
      const parent = chain.at(-1);
      // A property of something else (`so_o?.heading`), or an object's key, is not the property.
      const member = parent?.type === 'MemberExpression' && parent.property === n && !parent.computed;
      const key = parent?.type === 'Property' && parent.key === n && !parent.computed && !parent.shorthand;
      if (!member && !key) (field === undefined ? reference : listReference)(n, chain);
    }
    if (field !== undefined && n.type === 'Identifier' && rows.size) {
      // The row's own name, inside its list's block and not where the block binds it.
      const near = binder(chain, String(n.name));
      const each = near && rows.get(near) === n.name ? near : undefined;
      const parent = chain.at(-1);
      const member = parent?.type === 'MemberExpression' && parent.property === n && !parent.computed;
      const key = parent?.type === 'Property' && parent.key === n && !parent.computed && !parent.shorthand;
      if (each && each.context !== n && !member && !key) rowReference(n, chain, each);
    }
    for (const [k, v] of Object.entries(n)) if (!SKIP.has(k)) walk(v, [...chain, n]);
  };
  walk(root, []);
  return { uses, problems };
}
