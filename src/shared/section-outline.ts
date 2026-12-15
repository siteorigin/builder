/**
 * A code section's `outline` (ComponentDefinition.outline, docs/themes.md): what its markup shows, as the Markdown
 * copies read it, written in its manifest as a nested tree of the few node kinds that carry words (elements, text,
 * rich text, links and repeats over a list property), the places its slots show what a placement puts in them, and
 * the conditions that decide whether they show. Nothing else of
 * the markup: no styles, pictures, icons, controls or decoration. The loader refuses a release whose outline is not
 * one this reads (outlineProblems); generator/shipped-outlines.ts reads it as a managed design (outlineTree), and only
 * from a definition a bundled theme ships.
 */
import type { ComponentDefinition, GraphNode, NodeTree, OutlineBinding, OutlineNode, PropSchema, SectionOutline } from './types';
import { ELEMENT_ACTIONS, ELEMENT_TAGS, TEXT_TAGS } from './types';
import { publishesTable } from './table-cells';

/** The most nodes, and the deepest nesting, an outline may have. */
const MAX_NODES = 400;
const MAX_DEPTH = 24;
const MAX_LITERAL = 200;
const ID = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
const APPEARANCES = ['primary', 'secondary', 'text', 'light', 'link', 'plain'];
/** The types a binding may read for each use: words, rich text, a destination; a condition reads any. */
const WORDS = ['string', 'number', 'enum'];
/** Rich text, or plain words SoRichText shows as a paragraph of their own. */
const RICH = ['richtext', 'string'];
const DESTINATION = ['link'];

/** Whether an enum's options are all of `values`, and it has some. */
const choiceOf = (schema: PropSchema | undefined, values: readonly string[]): boolean =>
  schema?.type === 'enum' &&
  Array.isArray(schema.options) &&
  schema.options.length > 0 &&
  schema.options.every((o) => isRecord(o) && typeof o.value === 'string' && values.includes(o.value));

const KEYS: Record<OutlineNode['kind'], readonly string[]> = {
  element: ['kind', 'id', 'tag', 'when', 'unless', 'link', 'action', 'shownWhenChosen', 'children'],
  text: ['kind', 'id', 'tag', 'text', 'when', 'unless', 'itemHeading', 'headingInMarkdownOnly'],
  rich: ['kind', 'id', 'text', 'when', 'unless'],
  link: ['kind', 'id', 'link', 'label', 'appearance', 'when', 'unless', 'itemHeading'],
  repeat: ['kind', 'id', 'list', 'when', 'unless', 'children'],
  slot: ['kind', 'id', 'slot', 'when', 'unless']
};

const own = <T>(map: Record<string, T> | undefined, key: string): T | undefined => (map && Object.hasOwn(map, key) ? map[key] : undefined);
const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const short = (s: string) => s.slice(0, 60);

/** Every problem with a definition's `outline`, as written, before anything reads it. */
export function outlineProblems(def: Pick<ComponentDefinition, 'kind' | 'properties' | 'slots'> & { outline?: unknown }): string[] {
  const outline = def.outline;
  if (outline === undefined) return [];
  if (def.kind !== 'code') return ['only a code component declares an outline; a managed design is read as it is.'];
  if (!isRecord(outline)) return ['outline must be an object with a root node.'];
  const extra = Object.keys(outline).filter((k) => k !== 'root' && k !== 'buttonsOnly');
  if (extra.length) return [`outline has an unknown key “${short(extra[0])}”.`];
  if (outline.buttonsOnly !== undefined && outline.buttonsOnly !== true) return ['outline.buttonsOnly is true or left out.'];
  // Its tables are written in full from their properties wherever its code is read (#3443), which an outline of the
  // section replaces. An outline of its buttons alone is read only for them.
  const table = outline.buttonsOnly ? undefined : Object.keys(def.properties ?? {}).find((k) => publishesTable(def, k));
  if (table)
    return [`a component that shows its table “${short(table)}” in full has it written from the property, which an outline cannot place.`];
  const out: string[] = [];
  const ids = new Set<string>();
  let count = 0;
  const props = def.properties ?? {};
  // A component shows what is placed in each of its slots: an outline says where, once for each, or the walk would
  // read the section without it.
  const declared = def.slots ?? {};
  const placed = new Set<string>();

  /**
   * What `b` reads here (the schema of the property or field, or `id` for an item's own), or why it is not a binding a
   * node can read. `list` is the repeat it sits in.
   */
  const resolve = (b: unknown, list: string | undefined): { schema: PropSchema | 'id' } | { problem: string } => {
    if (!isRecord(b)) return { problem: 'is not a binding.' };
    if (typeof b.$item === 'string') {
      if (Object.keys(b).length !== 1) return { problem: 'binds an item’s field with “$item” alone.' };
      if (!list) return { problem: `reads the item field “${short(b.$item)}” outside a repeat.` };
      if (b.$item === 'id') return { schema: 'id' };
      // A list filled from a collection or the site's pages declares the fields each row carries, as every list does.
      const schema = own(props, list);
      const field = schema?.type === 'list' ? own(schema.fields, b.$item) : undefined;
      return field ? { schema: field } : { problem: `reads “${short(b.$item)}”, which “${list}” items do not have.` };
    }
    if (typeof b.$prop !== 'string') return { problem: 'is not a binding.' };
    if (Object.keys(b).some((k) => k !== '$prop' && k !== 'field'))
      return { problem: 'binds a property with “$prop” and an optional “field”.' };
    const schema = own(props, b.$prop);
    if (!schema) return { problem: `reads “${short(b.$prop)}”, which is not one of the component’s properties.` };
    if (b.field === undefined) return { schema };
    if (typeof b.field !== 'string') return { problem: 'names a field that is not text.' };
    if (schema.type !== 'object') return { problem: `reads the field “${short(b.field)}” of “${b.$prop}”, which is not an object.` };
    const field = own(schema.fields, b.field);
    return field ? { schema: field } : { problem: `reads “${b.$prop}.${short(b.field)}”, which is not one of its fields.` };
  };

  const walk = (n: unknown, depth: number, list: string | undefined, where: string): void => {
    if (out.length) return;
    if (++count > MAX_NODES) return void out.push(`outline has more than ${MAX_NODES} nodes.`);
    if (depth > MAX_DEPTH) return void out.push(`outline nests deeper than ${MAX_DEPTH} nodes.`);
    if (!isRecord(n)) return void out.push(`outline: ${where} is not a node.`);
    const kind = n.kind as OutlineNode['kind'];
    const keys = typeof kind === 'string' ? own(KEYS, kind) : undefined;
    if (!keys) return void out.push(`outline: ${where} is of no kind an outline has (element, text, rich, link, repeat or slot).`);
    if (typeof n.id !== 'string' || !ID.test(n.id))
      return void out.push(`outline: ${where} has no usable ID (a letter, then letters, digits, “-” or “_”).`);
    const at = `the node “${n.id}”`;
    if (ids.has(n.id)) return void out.push(`outline: two nodes have the ID “${n.id}”.`);
    ids.add(n.id);
    const unknown = Object.keys(n).find((k) => !keys.includes(k));
    if (unknown) return void out.push(`outline: ${at} has an unknown key “${short(unknown)}”.`);
    /** Check the binding at `key`, of one of `types` when given (an item's `id` is words), or of a choice of `choice`. */
    const bound = (key: string, required = false, types?: readonly string[], choice?: readonly string[]) => {
      if (n[key] === undefined) return void (required && out.push(`outline: ${at} has no ${key}.`));
      const found = resolve(n[key], list);
      if ('problem' in found) return void out.push(`outline: ${at}’s ${key} ${found.problem}`);
      const { schema } = found;
      const type = schema === 'id' ? 'string' : schema.type;
      if (choice ? schema === 'id' || !choiceOf(schema, choice) : types && !types.includes(type))
        out.push(`outline: ${at}’s ${key} reads ${choice ? 'no choice it can use' : `a ${type}, not ${types!.join(' or ')}`}.`);
    };
    const words = (key: string) => {
      const v = n[key];
      if (typeof v === 'string')
        return void (!v.trim() || v.length > MAX_LITERAL
          ? out.push(`outline: ${at}’s ${key} is empty or longer than ${MAX_LITERAL} characters.`)
          : undefined);
      bound(key, true, WORDS);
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
      bound('link', false, DESTINATION);
      bound('action', false, undefined, ELEMENT_ACTIONS);
      flag('shownWhenChosen');
      if (n.shownWhenChosen && !list) out.push(`outline: ${at} is shown when its item is chosen, outside a repeat.`);
      children = n.children;
    } else if (kind === 'text') {
      const tag = n.tag;
      if (isRecord(tag)) {
        const schema = typeof tag.$prop === 'string' && Object.keys(tag).length === 1 ? own(props, tag.$prop) : undefined;
        if (!choiceOf(schema, TEXT_TAGS)) out.push(`outline: ${at}’s tag reads no choice of text tags.`);
      } else if (!(TEXT_TAGS as readonly unknown[]).includes(tag)) out.push(`outline: ${at}’s tag is not one text has.`);
      words('text');
      flag('itemHeading');
      flag('headingInMarkdownOnly');
    } else if (kind === 'rich') {
      bound('text', true, RICH);
    } else if (kind === 'link') {
      bound('link', true, DESTINATION);
      words('label');
      if (!APPEARANCES.includes(n.appearance as string)) out.push(`outline: ${at}’s appearance is not one a link has.`);
      flag('itemHeading');
    } else if (kind === 'slot') {
      const slot = n.slot;
      if (list)
        return void out.push(
          `outline: ${at} places ${typeof slot === 'string' ? `the slot “${short(slot)}”` : 'a slot'} inside a repeat; a slot is placed outside every repeat, where it shows once.`
        );
      if (typeof slot !== 'string' || !own(declared, slot))
        return void out.push(
          `outline: ${at} places ${typeof slot === 'string' ? `the slot “${short(slot)}”, which the component does not declare` : 'no slot'}.`
        );
      if (placed.has(slot)) return void out.push(`outline: the slot “${slot}” is placed twice.`);
      placed.add(slot);
    } else {
      if (list) return void out.push(`outline: ${at} repeats inside another repeat.`);
      const schema = typeof n.list === 'string' ? own(props, n.list) : undefined;
      if (!schema || schema.type !== 'list') return void out.push(`outline: ${at} repeats over something that is not a list property.`);
      inner = n.list as string;
      children = n.children;
    }
    if (kind !== 'element' && kind !== 'repeat') return;
    if (!Array.isArray(children)) return void out.push(`outline: ${at} has no list of children.`);
    for (let i = 0; i < children.length && !out.length; i++) walk(children[i], depth + 1, inner, `child ${i + 1} of “${n.id}”`);
  };
  walk(outline.root, 1, undefined, 'the root');
  const missing = Object.keys(declared).find((s) => !placed.has(s));
  if (!out.length && missing)
    out.push(`outline: no node places the slot “${short(missing)}”, so what a placement puts in it would go unread.`);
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
  const conditions = (n: { when?: OutlineBinding; unless?: OutlineBinding }) => ({
    ...(n.when ? { when: copy(n.when) } : {}),
    ...(n.unless ? { unless: copy(n.unless) } : {})
  });
  const add = (n: OutlineNode, list: string | undefined): string => {
    let node: GraphNode;
    if (n.kind === 'element') {
      const children = n.children.map((c) => add(c, list));
      node = {
        id: n.id,
        kind: 'element',
        tag: n.tag,
        children,
        ...(n.link ? { link: copy(n.link) } : {}),
        ...(n.action ? { action: copy(n.action) } : {}),
        ...conditions(n)
      } as GraphNode;
      if (n.shownWhenChosen && list) flags.set(n.id, { shownWhenChosen: list });
    } else if (n.kind === 'repeat') {
      const children = n.children.map((c) => add(c, n.list));
      node = { id: n.id, kind: 'repeat', list: { $prop: n.list }, children, ...conditions(n) } as GraphNode;
    } else if (n.kind === 'slot') {
      // No fallback of its own: left empty, the slot adds nothing to what the section shows.
      node = { id: n.id, kind: 'slot', slot: n.slot, ...conditions(n) } as GraphNode;
    } else if (n.kind === 'rich') {
      node = { id: n.id, kind: 'text', tag: 'div', text: copy(n.text), rich: true, ...conditions(n) } as GraphNode;
    } else if (n.kind === 'text') {
      node = { id: n.id, kind: 'text', tag: copy(n.tag), text: copy(n.text), ...conditions(n) } as GraphNode;
      const f: OutlineFlags = {
        ...(n.itemHeading ? { itemHeading: true as const } : {}),
        ...(n.headingInMarkdownOnly ? { headingInMarkdownOnly: true as const } : {})
      };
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
