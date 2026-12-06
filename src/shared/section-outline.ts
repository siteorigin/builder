/**
 * A code section's `outline` (ComponentDefinition.outline, docs/themes.md): what its markup shows, as the Markdown
 * copies read it, written in its manifest as a nested tree of the few node kinds that carry words (elements, text,
 * rich text, links and repeats over a list property) and the conditions that decide whether they show. Nothing else of
 * the markup: no styles, pictures, icons, controls or decoration. The loader refuses a release whose outline is not
 * one this reads (outlineProblems); generator/shipped-outlines.ts reads it as a managed design (outlineTree), and only
 * from a definition a bundled theme ships.
 */
import type { ComponentDefinition, GraphNode, NodeTree, OutlineBinding, OutlineNode, SectionOutline } from './types';
import { ELEMENT_TAGS, TEXT_TAGS } from './types';

/** The most nodes, and the deepest nesting, an outline may have. */
const MAX_NODES = 400;
const MAX_DEPTH = 24;
const MAX_LITERAL = 200;
const ID = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
const APPEARANCES = ['primary', 'secondary', 'text', 'light', 'link', 'plain'];

const KEYS: Record<OutlineNode['kind'], readonly string[]> = {
  element: ['kind', 'id', 'tag', 'when', 'unless', 'link', 'action', 'shownWhenChosen', 'children'],
  text: ['kind', 'id', 'tag', 'text', 'when', 'unless', 'itemHeading', 'headingInMarkdownOnly'],
  rich: ['kind', 'id', 'text', 'when', 'unless'],
  link: ['kind', 'id', 'link', 'label', 'appearance', 'when', 'unless', 'itemHeading'],
  repeat: ['kind', 'id', 'list', 'when', 'unless', 'children']
};

const own = <T>(map: Record<string, T> | undefined, key: string): T | undefined => (map && Object.hasOwn(map, key) ? map[key] : undefined);
const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const short = (s: string) => s.slice(0, 60);

/** Every problem with a definition's `outline`, as written, before anything reads it. */
export function outlineProblems(def: Pick<ComponentDefinition, 'kind' | 'properties' | 'slots'> & { outline?: unknown }): string[] {
  const outline = def.outline;
  if (outline === undefined) return [];
  if (def.kind !== 'code') return ['only a code component declares an outline; a managed design is read as it is.'];
  if (Object.keys(def.slots ?? {}).length) return ['a component with slots shows what is placed in them, which an outline cannot stand for.'];
  if (!isRecord(outline)) return ['outline must be an object with a root node.'];
  const extra = Object.keys(outline).filter((k) => k !== 'root' && k !== 'buttonsOnly');
  if (extra.length) return [`outline has an unknown key “${short(extra[0])}”.`];
  if (outline.buttonsOnly !== undefined && outline.buttonsOnly !== true) return ['outline.buttonsOnly is true or left out.'];
  const out: string[] = [];
  const ids = new Set<string>();
  let count = 0;
  const props = def.properties ?? {};

  /** Why `b` is not a binding a node can read here, or null. `list` is the repeat it sits in. */
  const bindingProblem = (b: unknown, list: string | undefined): string | null => {
    if (!isRecord(b)) return 'is not a binding.';
    if (typeof b.$item === 'string') {
      if (Object.keys(b).length !== 1) return 'binds an item’s field with “$item” alone.';
      if (!list) return `reads the item field “${short(b.$item)}” outside a repeat.`;
      const schema = own(props, list);
      if (!schema || schema.type !== 'list') return null;
      // A list filled from a collection or the site's pages carries fields worked out for each row (its date's label, its byline).
      if (!own(schema.fields, b.$item) && !schema.feed && !schema.pageTeaser && b.$item !== 'id') return `reads “${short(b.$item)}”, which “${list}” items do not have.`;
      return null;
    }
    if (typeof b.$prop !== 'string') return 'is not a binding.';
    if (Object.keys(b).some((k) => k !== '$prop' && k !== 'field')) return 'binds a property with “$prop” and an optional “field”.';
    const schema = own(props, b.$prop);
    if (!schema) return `reads “${short(b.$prop)}”, which is not one of the component’s properties.`;
    if (b.field === undefined) return null;
    if (typeof b.field !== 'string') return 'names a field that is not text.';
    if (schema.type !== 'object') return `reads the field “${short(b.field)}” of “${b.$prop}”, which is not an object.`;
    if (!own(schema.fields, b.field)) return `reads “${b.$prop}.${short(b.field)}”, which is not one of its fields.`;
    return null;
  };

  const walk = (n: unknown, depth: number, list: string | undefined, where: string): void => {
    if (out.length) return;
    if (++count > MAX_NODES) return void out.push(`outline has more than ${MAX_NODES} nodes.`);
    if (depth > MAX_DEPTH) return void out.push(`outline nests deeper than ${MAX_DEPTH} nodes.`);
    if (!isRecord(n)) return void out.push(`outline: ${where} is not a node.`);
    const kind = n.kind as OutlineNode['kind'];
    const keys = typeof kind === 'string' ? own(KEYS, kind) : undefined;
    if (!keys) return void out.push(`outline: ${where} is of no kind an outline has (element, text, rich, link or repeat).`);
    if (typeof n.id !== 'string' || !ID.test(n.id)) return void out.push(`outline: ${where} has no usable ID (a letter, then letters, digits, “-” or “_”).`);
    const at = `the node “${n.id}”`;
    if (ids.has(n.id)) return void out.push(`outline: two nodes have the ID “${n.id}”.`);
    ids.add(n.id);
    const unknown = Object.keys(n).find((k) => !keys.includes(k));
    if (unknown) return void out.push(`outline: ${at} has an unknown key “${short(unknown)}”.`);
    const bound = (key: string, required = false) => {
      if (n[key] === undefined) return void (required && out.push(`outline: ${at} has no ${key}.`));
      const problem = bindingProblem(n[key], list);
      if (problem) out.push(`outline: ${at}’s ${key} ${problem}`);
    };
    const words = (key: string) => {
      const v = n[key];
      if (typeof v === 'string') return void (!v.trim() || v.length > MAX_LITERAL ? out.push(`outline: ${at}’s ${key} is empty or longer than ${MAX_LITERAL} characters.`) : undefined);
      bound(key, true);
    };
    const flag = (key: string) => {
      if (n[key] !== undefined && n[key] !== true) out.push(`outline: ${at}’s ${key} is true or left out.`);
    };
    bound('when');
    bound('unless');
    let children: unknown;
    let inner = list;
    if (kind === 'element') {
      if (!(ELEMENT_TAGS as readonly unknown[]).includes(n.tag)) out.push(`outline: ${at}’s tag is not one an element has.`);
      bound('link');
      bound('action');
      flag('shownWhenChosen');
      if (n.shownWhenChosen && !list) out.push(`outline: ${at} is shown when its item is chosen, outside a repeat.`);
      children = n.children;
    } else if (kind === 'text') {
      const tag = n.tag;
      if (isRecord(tag)) {
        const schema = typeof tag.$prop === 'string' && Object.keys(tag).length === 1 ? own(props, tag.$prop) : undefined;
        if (!schema || schema.type !== 'enum' || !schema.options.every((o) => (TEXT_TAGS as readonly string[]).includes(o.value))) {
          out.push(`outline: ${at}’s tag reads no choice of text tags.`);
        }
      } else if (!(TEXT_TAGS as readonly unknown[]).includes(tag)) out.push(`outline: ${at}’s tag is not one text has.`);
      words('text');
      flag('itemHeading');
      flag('headingInMarkdownOnly');
    } else if (kind === 'rich') {
      bound('text', true);
    } else if (kind === 'link') {
      bound('link', true);
      words('label');
      if (!APPEARANCES.includes(n.appearance as string)) out.push(`outline: ${at}’s appearance is not one a link has.`);
      flag('itemHeading');
    } else {
      if (list) return void out.push(`outline: ${at} repeats inside another repeat.`);
      const schema = typeof n.list === 'string' ? own(props, n.list) : undefined;
      if (!schema || schema.type !== 'list') return void out.push(`outline: ${at} repeats over something that is not a list property.`);
      inner = n.list as string;
      children = n.children;
    }
    if (kind !== 'element' && kind !== 'repeat') return;
    if (!Array.isArray(children)) return void out.push(`outline: ${at} has no list of children.`);
    children.forEach((c, i) => walk(c, depth + 1, inner, `child ${i + 1} of “${n.id}”`));
  };
  walk(outline.root, 1, undefined, 'the root');
  return out;
}

/** What an outline says of one node beyond the managed node it becomes. */
export interface OutlineFlags {
  itemHeading?: true;
  headingInMarkdownOnly?: true;
  /** The list whose chosen item alone shows the node (a tab's panel). */
  shownWhenChosen?: string;
}

const copy = <T>(b: T): T => structuredClone(b);

/**
 * The managed nodes an outline (already checked by outlineProblems) stands for, as the catalogue's TreeBuilder builds
 * them, and what it says of each node beyond that, by node ID.
 */
export function outlineTree(outline: SectionOutline): { tree: NodeTree; flags: Map<string, OutlineFlags> } {
  const nodes: Record<string, GraphNode> = {};
  const flags = new Map<string, OutlineFlags>();
  const conditions = (n: { when?: OutlineBinding; unless?: OutlineBinding }) => ({ ...(n.when ? { when: copy(n.when) } : {}), ...(n.unless ? { unless: copy(n.unless) } : {}) });
  const add = (n: OutlineNode, list: string | undefined): string => {
    let node: GraphNode;
    if (n.kind === 'element') {
      const children = n.children.map((c) => add(c, list));
      node = { id: n.id, kind: 'element', tag: n.tag, children, ...(n.link ? { link: copy(n.link) } : {}), ...(n.action ? { action: copy(n.action) } : {}), ...conditions(n) } as GraphNode;
      if (n.shownWhenChosen && list) flags.set(n.id, { shownWhenChosen: list });
    } else if (n.kind === 'repeat') {
      const children = n.children.map((c) => add(c, n.list));
      node = { id: n.id, kind: 'repeat', list: { $prop: n.list }, children, ...conditions(n) } as GraphNode;
    } else if (n.kind === 'rich') {
      node = { id: n.id, kind: 'text', tag: 'div', text: copy(n.text), rich: true, ...conditions(n) } as GraphNode;
    } else if (n.kind === 'text') {
      node = { id: n.id, kind: 'text', tag: copy(n.tag), text: copy(n.text), ...conditions(n) } as GraphNode;
      const f: OutlineFlags = { ...(n.itemHeading ? { itemHeading: true as const } : {}), ...(n.headingInMarkdownOnly ? { headingInMarkdownOnly: true as const } : {}) };
      if (Object.keys(f).length) flags.set(n.id, f);
    } else {
      node = { id: n.id, kind: 'link', link: copy(n.link), label: copy(n.label), appearance: n.appearance, ...conditions(n) } as GraphNode;
      if (n.itemHeading) flags.set(n.id, { itemHeading: true });
    }
    nodes[n.id] = node;
    return n.id;
  };
  const root = add(outline.root, undefined);
  return { tree: { rootIds: [root], nodes }, flags };
}
