/**
 * The parts of a collection's layout that are not the same on every entry (#5922): those showing something of each
 * entry (its title, its excerpt, its featured image), and those shown only on some entries. Everything else in the
 * layout is fixed: the same on every entry. Read for the Inspector's map of the layout, and for how far a rule reaches.
 */
import type { Collection, Condition, EntryDoc, GraphNode, ListFieldSchema, ProjectState } from '@shared/types';
import { conditionHolds, conditionRef, isBinding, isEntryBinding, isEntryListLoop } from '@shared/types';
import {
  customFieldName,
  entryFieldLabel,
  entryFieldPresent,
  entryFieldSchema,
  entryFieldValue,
  entryValuePresent
} from '@shared/entry-fields';
import { entryListField } from '@shared/entry-list-binding';
import { withArticle } from '@shared/collections';
import { pluralNoun, entryNounLower } from '@shared/content';
import { nodeLabel } from '@shared/insert-at';
import { childLists, getTree } from '@engine/tree';
import { loopMembers } from '@engine/collection-sources';
import { entryNeighbours } from '@generator/entry-template';
import { readEntryRule, type EntryRule } from './entry-conditions';

export interface LayoutPart {
  nodeId: string;
  /** Its name in Layers. */
  label: string;
  /** The entry's fields it shows (`key` as bound, `label` its name: "Title", "Featured image"), in the order its places come. */
  fields: Array<{ key: string; label: string }>;
  /** When it shows only on some entries: its own rule, or 'other' for a condition set by hand (none for one about rows). */
  rule: EntryRule | 'other' | null;
}

/** The entry fields a node shows, as bindings anywhere in its own values (its text, link, image, a section's props). */
function boundFields(node: GraphNode): string[] {
  const r = node as unknown as Record<string, unknown>;
  // What it shows on the page: its text, label, picture and link. An accessible name read from the entry is said to
  // screen readers, not shown, and a landmark's ("Previous and next") is the same on every entry in all but name.
  const values: unknown[] = [r.text, r.label, r.image, r.link];
  if (node.kind === 'instance') values.push(...Object.values(node.props ?? {}));
  const out: string[] = [];
  for (const v of values) if (isEntryBinding(v) && !out.includes(v.$entry)) out.push(v.$entry);
  return out;
}

/** How an entry's fields are read, with the entries before and after it (a rule on the previous post reads them). */
export function entryContext(state: ProjectState, collection: Collection, entry: EntryDoc) {
  const id = Object.keys(state.collections).find((k) => state.collections[k] === collection) ?? '';
  return { state, collection, entry, neighbours: id ? entryNeighbours(state, id, entry.id) : {} };
}

function collectionOf(state: ProjectState, id: string): Collection | undefined {
  return Object.hasOwn(state.collections, id) ? state.collections[id] : undefined;
}

function treeOf(state: ProjectState, collectionId: string) {
  try {
    return getTree(state, { kind: 'template', id: collectionId });
  } catch {
    return null;
  }
}

/** The parts of a collection's layout that show something of each entry, or show only on some, in Layers order. */
export function layoutParts(state: ProjectState, collectionId: string): LayoutPart[] {
  const collection = collectionOf(state, collectionId);
  if (!collection?.settings.template) return [];
  const owner = { kind: 'template' as const, id: collectionId };
  const tree = treeOf(state, collectionId);
  if (!tree) return [];
  // What a collection loop repeats reads its own rows, not the page's entry.
  const looped = loopMembers(tree);
  const parts: LayoutPart[] = [];
  const visit = (id: string) => {
    const node = Object.hasOwn(tree.nodes, id) ? tree.nodes[id] : undefined;
    if (!node || looped.has(id)) return;
    const fields = boundFields(node);
    const rule = postRule(node);
    // A part shown only in some rows of a list (a rule about each row) shows only on some entries too.
    if (fields.length || rule || node.when !== undefined || node.unless !== undefined)
      parts.push({
        nodeId: id,
        label: nodeLabel(state, owner, id),
        fields: fields.map((key) => ({ key, label: entryFieldLabel(collection, key) })),
        rule
      });
    for (const list of childLists(node)) for (const child of list.ids) visit(child);
  };
  for (const id of tree.rootIds) visit(id);
  return parts;
}

/**
 * The rule a part holds about the entry on the page: its own rule, null when it has none or when its rule is about each
 * row it repeats in (`$item`, decided row by row), or 'other' for a condition set by hand.
 */
function postRule(node: GraphNode): EntryRule | 'other' | null {
  const rule = readEntryRule(node, '$entry');
  if (rule !== 'other') return rule;
  const row = readEntryRule(node, '$item');
  return row && row !== 'other' ? null : 'other';
}

const parents = new WeakMap<object, Map<string, string>>();
/** Each node's parent in a layout's tree, worked out once for each version of the tree. */
function parentsOf(tree: { nodes: Record<string, GraphNode> }): Map<string, string> {
  let map = parents.get(tree.nodes);
  if (!map) {
    map = new Map();
    for (const [id, node] of Object.entries(tree.nodes)) for (const list of childLists(node)) for (const c of list.ids) map.set(c, id);
    parents.set(tree.nodes, map);
  }
  return map;
}

/** Why an entry's page leaves a part out: the first part on its way down, from the outermost, that the entry leaves out. */
export type HiddenReason =
  /** A rule, of the part itself (`nodeId` the part's own) or of a part it is inside, that the entry fails. */
  | { kind: 'rule'; nodeId: string; rule: EntryRule }
  /** A condition set by hand. */
  | { kind: 'other'; nodeId: string }
  /** A container that is left out when everything inside it is hidden, with nothing inside shown. */
  | { kind: 'empty'; nodeId: string }
  /** A repeat over a list field of the entry, which has no rows in it. */
  | { kind: 'rows'; nodeId: string; field: string };

/** One row of a list field a part repeats in, on one entry: what it is called, whether it shows the part, what it has. */
export interface PartRow {
  /** Its title cell, or '' when it has none. */
  title: string;
  shown: boolean;
  /** Its value in the cell the part's own rule tests, when the part has such a rule. */
  value?: unknown;
  /**
   * The part between the list and this one that hides it in this row, whatever its own rule says: that part, the cell
   * its rule tests, and the row's value there.
   */
  by?: { nodeId: string; rule?: EntryRule; value?: unknown };
}

/** A part's rows on one entry, when it repeats for each row of a list field: in how many of them it shows. */
export interface PartRows {
  shown: number;
  of: number;
  rows: PartRow[];
  /** The cell the part's own rule tests, when it has one. */
  rule?: EntryRule;
}

/** Whether an entry's page shows a part, why not when it does not, and (for a part in a list's rows) in which rows. */
export interface PartVisibility {
  shown: boolean;
  reason?: HiddenReason;
  rows?: PartRows;
  /** The part's own rule about the entry, and whether the entry passes it, whatever the parts it is inside do. */
  own?: { rule: EntryRule; holds: boolean };
  /** The outermost part it is inside that only some entries show: a rule, a container that can empty, a list's rows. */
  outer?: string;
  /** The parts it is inside that have a rule about the entry, outermost first. */
  ruled?: string[];
}

/**
 * Whether an entry's page shows a part of its collection's layout, as the website decides it (generator/entry-template's
 * materializeTemplate): every condition on the entry's fields of the part and of the parts it is inside, a container
 * left out when everything inside it is hidden, and a repeat over a list field the entry has no rows in. A part inside
 * a list's rows shows on the entry when it shows in at least one of its rows. Null for a part not in the layout.
 */
export function partVisibility(state: ProjectState, collectionId: string, nodeId: string, entry: EntryDoc): PartVisibility | null {
  const collection = collectionOf(state, collectionId);
  const tree = collection ? treeOf(state, collectionId) : null;
  if (!collection || !tree || !Object.hasOwn(tree.nodes, nodeId)) return null;
  const parent = parentsOf(tree);
  const ctx = entryContext(state, collection, entry);
  const node = (id: string) => (Object.hasOwn(tree.nodes, id) ? tree.nodes[id] : undefined);
  // Its conditions on the entry's fields hold; a row's are decided for each row.
  const conditionsHold = (n: GraphNode) =>
    (['when', 'unless'] as const).every((key) => {
      const c = n[key];
      const ref = c === undefined ? undefined : conditionRef(c);
      if (!ref || !isEntryBinding(ref)) return true;
      const holds = conditionHolds(c as Condition, entryFieldValue(ctx, ref.$entry, 'raw'), (v) => entryFieldPresent(ctx, ref.$entry, v));
      return key === 'when' ? holds : !holds;
    });
  const noRows = (n: GraphNode) => {
    if (!isEntryListLoop(n)) return null;
    const field = (n as { list: { $entry: string } }).list.$entry;
    return !entryListField(collection, field) || !entryFieldPresent(ctx, field, entryFieldValue(ctx, field, 'raw')) ? field : null;
  };
  const varies = (n: GraphNode) =>
    n.when !== undefined || n.unless !== undefined || isEntryListLoop(n) || (n.kind === 'element' && !!n.collapseEmpty);
  const seen = new Map<string, boolean>();
  // Whether a part is on the page as far as it and what it holds decide (not the parts it is inside).
  const own = (id: string, depth = 0): boolean => {
    if (seen.has(id)) return seen.get(id)!;
    seen.set(id, false);
    const n = node(id);
    let ok = !!n && depth < 200 && conditionsHold(n) && !noRows(n);
    if (ok && n!.kind === 'element' && n!.collapseEmpty) ok = n!.children.some((c) => own(c, depth + 1));
    seen.set(id, ok);
    return ok;
  };
  const chain: string[] = [];
  for (let id: string | undefined = nodeId; id; id = parent.get(id)) chain.unshift(id);
  const self = node(nodeId)!;
  const ownRule = readEntryRule(self, '$entry');
  const base: Pick<PartVisibility, 'own' | 'outer'> = {
    ...(ownRule && ownRule !== 'other' ? { own: { rule: ownRule, holds: conditionsHold(self) } } : {}),
    ...((o) => (o ? { outer: o } : {}))(chain.slice(0, -1).find((id) => varies(node(id)!))),
    ...((r) => (r.length ? { ruled: r } : {}))(
      chain.slice(0, -1).filter((id) => {
        const n = node(id)!;
        // A condition on the entry (a row's are decided for each row).
        return (['when', 'unless'] as const).some((key) => {
          const c = n[key];
          const ref = c === undefined ? undefined : conditionRef(c);
          return !!ref && isEntryBinding(ref);
        });
      })
    )
  };
  for (const id of chain) {
    if (own(id)) continue;
    const n = node(id)!;
    const rule = conditionsHold(n) ? null : readEntryRule(n, '$entry');
    const field = noRows(n);
    const reason: HiddenReason =
      rule === 'other'
        ? { kind: 'other', nodeId: id }
        : rule
          ? { kind: 'rule', nodeId: id, rule }
          : field
            ? { kind: 'rows', nodeId: id, field }
            : { kind: 'empty', nodeId: id };
    return { ...base, shown: false, reason };
  }
  // Inside a repeat over a list field: in which of the entry's rows its rules (and those of the parts between) hold.
  const repeat = chain.findLast((id) => isEntryListLoop(node(id) ?? {}));
  if (!repeat) return { ...base, shown: true };
  const field = (node(repeat) as unknown as { list: { $entry: string } }).list.$entry;
  const schema = entryListField(collection, field);
  const value = entryFieldValue(ctx, field, 'raw');
  const rows = Array.isArray(value) ? (value as Array<Record<string, unknown>>) : [];
  const inside = chain.slice(chain.indexOf(repeat) + 1).map((id) => node(id)!);
  const cellOf = (row: Record<string, unknown>, cell: string) => (Object.hasOwn(row, cell) ? row[cell] : undefined);
  const holdsIn = (n: GraphNode, row: Record<string, unknown>) =>
    (['when', 'unless'] as const).every((key) => {
      const c = n[key];
      const ref = c === undefined ? undefined : conditionRef(c);
      if (!ref || !isBinding(ref) || !('$item' in ref) || typeof ref.$item !== 'string') return true;
      const holds = conditionHolds(c as Condition, cellOf(row, ref.$item), entryValuePresent);
      return key === 'when' ? holds : !holds;
    });
  // The first part between the list and this one whose rule hides it in a row (this one's own is said by its cell).
  const hiddenBy = (row: Record<string, unknown>) => {
    const n = inside.find((m) => m !== self && !holdsIn(m, row));
    if (!n) return undefined;
    const r = readEntryRule(n, '$item');
    const rule = r && r !== 'other' ? r : undefined;
    return { nodeId: n.id, ...(rule ? { rule, value: cellOf(row, rule.field) } : {}) };
  };
  const title = (row: Record<string, unknown>) => {
    const t = schema?.titleField ? cellOf(row, schema.titleField) : undefined;
    return typeof t === 'string' ? t.trim() : typeof t === 'number' ? String(t) : '';
  };
  const rowRule = readEntryRule(self, '$item');
  const tested = rowRule && rowRule !== 'other' ? rowRule : undefined;
  const items: PartRow[] = rows.map((row) => {
    const by = hiddenBy(row);
    return {
      title: title(row),
      shown: inside.every((n) => holdsIn(n, row)),
      ...(tested ? { value: cellOf(row, tested.field) } : {}),
      ...(by ? { by } : {})
    };
  });
  const shown = items.filter((r) => r.shown).length;
  return { ...base, shown: shown > 0, rows: { shown, of: rows.length, rows: items, ...(tested ? { rule: tested } : {}) } };
}

/**
 * How many of a collection's entries (drafts too, as the scope notice counts them) show a part, as partVisibility
 * decides it; null for a part not in the layout.
 */
export function partCount(state: ProjectState, collectionId: string, nodeId: string): { shown: number; of: number } | null {
  const collection = collectionOf(state, collectionId);
  if (!collection) return null;
  const entries = Object.values(collection.entries);
  let shown = 0;
  for (const e of entries) {
    const v = partVisibility(state, collectionId, nodeId, e);
    if (!v) return null;
    if (v.shown) shown++;
  }
  return { shown, of: entries.length };
}

/** Whether a part shows only on some entries: a rule of its own or of a part it is inside, or a container that can empty. */
export function partVaries(state: ProjectState, collectionId: string, nodeId: string): boolean {
  const tree = treeOf(state, collectionId);
  if (!tree) return false;
  const parent = parentsOf(tree);
  for (let id: string | undefined = nodeId; id; id = parent.get(id)) {
    const n = Object.hasOwn(tree.nodes, id) ? tree.nodes[id] : undefined;
    if (!n) continue;
    if (n.when !== undefined || n.unless !== undefined || isEntryListLoop(n) || (n.kind === 'element' && n.collapseEmpty)) return true;
  }
  return false;
}

/**
 * The value an entry has in the field a rule tests, as the rule compares it (stored, not formatted), in words: “Small
 * spaces”, on, 4; '' when it has none. A yes/no field and a number always have one (off and 0 are values), and `format`
 * says a value as the rule's own controls do (a choice's label).
 */
export function entryValueWords(
  state: ProjectState,
  collection: Collection,
  entry: EntryDoc,
  field: string,
  format: (v: string | number | boolean) => string = valueWords
): string {
  const value = entryFieldValue(entryContext(state, collection, entry), field, 'raw');
  // What a comparison compares: a number (0 too) and a yes/no are values whatever a has-a-value test makes of them.
  if (typeof value === 'boolean' || typeof value === 'number') return format(value);
  return typeof value === 'string' && value.trim() ? format(value) : '';
}

/**
 * Why an entry's page leaves a part out, in words after "Hidden on this post:" ("its categories are “Small spaces”, not
 * “Planning”", "it is inside “Workshop dates”, hidden here because this post’s categories are …"), for Layers and the
 * scope notice of a part inside a section placed in the layout. '' when it shows.
 */
export function hiddenWords(state: ProjectState, collectionId: string, nodeId: string, entry: EntryDoc): string {
  const collection = collectionOf(state, collectionId);
  const v = collection ? partVisibility(state, collectionId, nodeId, entry) : null;
  if (!collection || !v || v.shown) return '';
  const noun = entryNounLower(collection);
  const ofThis = (w: string) => w.replace(/^its /, `this ${noun}’s `).replace(/^it /, `this ${noun} `);
  const r = v.reason;
  const why = !r
    ? `it shows in none of this ${noun}’s ${pluralNoun(rowListOf(state, collectionId, nodeId)?.item ?? 'row')}`
    : r.kind === 'rule'
      ? hiddenBecause(collection, r.rule, undefined, entryValueWords(state, collection, entry, r.rule.field))
      : r.kind === 'other'
        ? 'a condition set by hand hides it'
        : r.kind === 'rows'
          ? `it has no ${fieldName(collection, r.field)}`
          : 'everything inside it is hidden';
  if (!r || r.nodeId === nodeId) return why;
  return `it is inside “${nodeLabel(state, { kind: 'template', id: collectionId }, r.nodeId)}”, hidden here because ${ofThis(why)}`;
}

/** A field's name in a sentence: lower case, and as said after "with" or "without" (below). */
function fieldName(collection: Collection, field: string): string {
  // A field the collection no longer has is named by its name, never its stored key ("field.workshops").
  return (entryFieldSchema(collection, field)?.label ?? customFieldName(field) ?? field).toLowerCase();
}

/** Whether a field's name is a plural ("categories", "tags"), and so takes "are" and no article. */
function pluralName(name: string): boolean {
  return /[^s]s$/.test(name) && !/(us|is)$/.test(name);
}

/** "is" or "are", for a field's name. */
export function isAre(name: string): string {
  return pluralName(name) ? 'are' : 'is';
}

/**
 * When a part shows, in words ("On posts with an excerpt", "On posts whose category is not News"): the same words the
 * Inspector's Show choice and the layout's map use. `value` is how a compared value reads.
 */
export function ruleWords(collection: Collection, rule: EntryRule | 'other' | null, value?: string): string {
  const posts = pluralNoun(entryNounLower(collection));
  if (!rule) return `On every ${entryNounLower(collection)}`;
  if (rule === 'other') return `On some ${posts}, under a condition set by hand`;
  const name = fieldName(collection, rule.field);
  switch (rule.test) {
    case 'set':
      return `On ${posts} with ${withField(name)}`;
    case 'unset':
      return `On ${posts} without ${withField(name)}`;
    case 'eq':
      return `On ${posts} whose ${name} ${isAre(name)} ${value ?? valueWords(rule.value)}`;
    case 'ne':
      return `On ${posts} whose ${name} ${isAre(name)} not ${value ?? valueWords(rule.value)}`;
  }
}

/**
 * Why an entry does not show a part, from the rule it fails: "it has no excerpt", "its category is not News". With
 * `actual`, what the entry has (entryValueWords), a comparison says it first: "its categories are “Small spaces”, not
 * “Planning”", or "it has no categories" when it has none.
 */
export function hiddenBecause(collection: Collection, rule: EntryRule, value?: string, actual?: string): string {
  const name = fieldName(collection, rule.field);
  const v = value ?? valueWords(rule.value);
  const presence = presenceWords(collection, rule);
  if (presence) return presence.failed;
  switch (rule.test) {
    case 'set':
      return `it has no ${name}`;
    case 'unset':
      return `it has ${withField(name)}`;
    case 'eq':
      if (actual === '') return `it has no ${name}`;
      return actual ? `its ${name} ${isAre(name)} ${actual}, not ${v}` : `its ${name} ${isAre(name)} not ${v}`;
    case 'ne':
      return `its ${name} ${isAre(name)} ${v}`;
  }
}

/**
 * A has-a-value test said in its field's own terms, where "a value" says it wrong: a yes/no field is on or off (off is
 * no value), and a list has its rows, named by what each row is ("workshops"). Null for any other test or field.
 */
function presenceWords(collection: Collection, rule: EntryRule): { passed: string; failed: string } | null {
  if (rule.test !== 'set' && rule.test !== 'unset') return null;
  const name = fieldName(collection, rule.field);
  if (entryFieldSchema(collection, rule.field)?.type === 'boolean') {
    const on = `its ${name} is on`;
    const off = `its ${name} is off`;
    return rule.test === 'set' ? { passed: on, failed: off } : { passed: off, failed: on };
  }
  const list = entryListField(collection, rule.field);
  if (!list) return null;
  const rows = pluralNoun((list.itemLabel || 'item').toLowerCase());
  return rule.test === 'set'
    ? { passed: `it has ${rows}`, failed: `it has no ${rows}` }
    : { passed: `it has no ${rows}`, failed: `it has ${rows}` };
}

/** Why an entry shows a part, from the rule it passes and what it has (entryValueWords): "its categories are “Planning”". */
export function shownBecause(collection: Collection, rule: EntryRule, actual: string, value?: string): string {
  const name = fieldName(collection, rule.field);
  const presence = presenceWords(collection, rule);
  if (presence) return presence.passed;
  switch (rule.test) {
    case 'set':
      return `it has ${withField(name)}`;
    case 'unset':
      return `it has no ${name}`;
    case 'eq':
      return actual ? `its ${name} ${isAre(name)} ${actual}` : `it has no ${name}`;
    // Shown for not being the value asked about: what it is, and what it is not.
    case 'ne':
      return actual ? `its ${name} ${isAre(name)} ${actual}, not ${value ?? valueWords(rule.value)}` : `it has no ${name}`;
  }
}

/** A compared value as it reads in a sentence: words in quotes, a yes or no, a number as it is. */
function valueWords(value: unknown): string {
  if (typeof value === 'boolean') return value ? 'on' : 'off';
  if (typeof value === 'number') return String(value);
  if (typeof value === 'string') return `“${value}”`;
  if (Array.isArray(value)) return value.map(valueWords).join(', ');
  return 'the value chosen';
}

/** Names said with no article: "with text", not "with a text". */
const UNCOUNTED = new Set(['text', 'content', 'body', 'information', 'news', 'audio', 'video', 'music']);

/** A field's name after "with" or "without": "an excerpt", "a featured image", but "categories", "text" bare. */
export function withField(name: string): string {
  return pluralName(name) || UNCOUNTED.has(name) ? name : withArticle(name);
}

/**
 * What a selected part of a collection's layout shows of each entry, for its name in the Inspector and on the canvas,
 * so a field that comes from the entry is told from a fixed part of the design (#5922): `full` ("each post’s title"),
 * and `short` ("from post") where room is scarce. `fixed` for a part of the layout itself that shows nothing of the
 * entry; null for anything else (another owner, or inside a component placed in the layout).
 */
export function partSource(
  state: ProjectState,
  ref: { owner: { kind: string; id: string }; instancePath: readonly string[]; nodeId: string }
): { full: string; short: string } | 'fixed' | null {
  if (ref.owner.kind !== 'template' || ref.instancePath.length) return null;
  const collection = collectionOf(state, ref.owner.id);
  const tree = collection ? treeOf(state, ref.owner.id) : null;
  if (!collection || !tree) return null;
  const node = Object.hasOwn(tree.nodes, ref.nodeId) ? tree.nodes[ref.nodeId] : undefined;
  if (!node) return null;
  // A part repeated for each row of a list field shows each row's cells ("each workshop’s place").
  const rows = rowListOf(state, ref.owner.id, ref.nodeId);
  const cells = rows ? boundCells(node) : [];
  if (rows && cells.length) {
    const item = rows.item;
    const label = (c: string) =>
      (rows.schema.fields && Object.hasOwn(rows.schema.fields, c) ? rows.schema.fields[c].label : c).toLowerCase();
    return { full: `each ${item}’s ${cells.map(label).join(' and ')}`, short: `from ${item}` };
  }
  const fields = boundFields(node);
  // Only a part with content of its own is fixed: a container is the same on every entry in its shape alone.
  if (!fields.length) return ['text', 'image', 'link', 'icon', 'divider'].includes(node.kind) ? 'fixed' : null;
  const noun = entryNounLower(collection);
  return { full: `each ${noun}’s ${fields.map((f) => fieldName(collection, f)).join(' and ')}`, short: `from ${noun}` };
}

/** The row cells a node shows, as `$item` bindings in its own values. */
function boundCells(node: GraphNode): string[] {
  const r = node as unknown as Record<string, unknown>;
  const values: unknown[] = [r.text, r.label, r.image, r.link];
  if (node.kind === 'instance') values.push(...Object.values(node.props ?? {}));
  const out: string[] = [];
  for (const v of values) if (isBinding(v) && '$item' in v && typeof v.$item === 'string' && !out.includes(v.$item)) out.push(v.$item);
  return out;
}

/**
 * The list field a part of a collection's layout repeats in, when it is inside a repeat over one of the entry's list
 * fields: its schema, what one row is called ("workshop"), and the repeat's ID. Null for any other part.
 */
export function rowListOf(
  state: ProjectState,
  collectionId: string,
  nodeId: string
): { schema: ListFieldSchema; item: string; field: string; repeatId: string } | null {
  const collection = collectionOf(state, collectionId);
  const tree = collection ? treeOf(state, collectionId) : null;
  if (!collection || !tree) return null;
  const parent = parentsOf(tree);
  for (let id = parent.get(nodeId); id; id = parent.get(id)) {
    const n = Object.hasOwn(tree.nodes, id) ? tree.nodes[id] : undefined;
    if (!n || !isEntryListLoop(n)) continue;
    const field = (n as unknown as { list: { $entry: string } }).list.$entry;
    const schema = entryListField(collection, field);
    if (!schema) return null;
    return { schema, item: (schema.itemLabel || 'item').toLowerCase(), field, repeatId: id };
  }
  return null;
}
