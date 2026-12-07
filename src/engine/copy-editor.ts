/**
 * What a live session's Copy Editor may change, checked against the project (#1148): the words of the own text elements of a page, the header and the footer, and the copy and pictures of the components placed on a page that a design marks `copyEditable`, or that a
 * section a bundled theme ships declares its copy (#1344, #3805), with pictures only from the asset library. Nothing structural (what is on a
 * page and how it is arranged, styles, options, links), nothing structural in the shared header and footer, nothing in a design, and
 * never where a contact form sends its messages.
 *
 * It is checked twice over, so neither half has to be right alone. Every operation is held to the project as it was
 * (copyEditorOperationProblem first, which reads the operation alone), naming the first refused, and then the project
 * as the batch would leave it is compared with the project as it was: it may differ only at the values those
 * operations were allowed to change, each still a value of the kind allowed. One refusal refuses the whole batch.
 */
import type { EditOperation } from '@shared/ops';
import type {
  Collection,
  ComponentDefinition,
  EntryDoc,
  GraphNode,
  ListItem,
  NodeTree,
  OwnerRef,
  ProjectState,
  PropSchema,
  SamplePrice,
  TableColumn,
  TableRow
} from '@shared/types';
import { priceText } from '@shared/sample-prices';
import { isBinding } from '@shared/types';
import { isImageBlock, isRichBlock, spanRuns, toRichText, type RichBlock } from '@shared/richtext';
import { ENTRY_QUERY_PROPS } from '@shared/entry-feed';
import { sameValue } from '@shared/same';
import { cellSpans } from '@shared/table-cells';
import { copyEditableField, copyEditorOperationProblem } from '@shared/live/copy-editor';
import { formDestinationProps } from './form-destinations';
import { guestDestinationChange } from './guest-edits';
import { contactInLink, contactInText } from '@shared/contact-links';
import { keptField } from './business-details';
import { placedItemIndex } from './install';
import { itemLinkPairs } from './tree';
import { bindingSites, type BindingSite } from './schema';
import { bundledCopyFields, shippedAsIs } from './shipped-copy';
import { shownOnceIn } from './slots';

/** Why a Copy Editor's batch is refused, and the operation that was, when it is one operation's fault. */
export interface CopyEditorRefusal {
  message: string;
  operationIndex?: number;
}

/** What a property holds for a Copy Editor: plain text, rich text, or a picture. */
type Kind = 'text' | 'rich' | 'image';
type CopySchema = Extract<PropSchema, { type: 'string' | 'richtext' | 'image' }>;
const isCopySchema = (schema: PropSchema | undefined): schema is CopySchema =>
  schema?.type === 'string' || schema?.type === 'richtext' || schema?.type === 'image';
const kindOf = (schema: PropSchema | undefined): Kind | null =>
  !isCopySchema(schema) ? null : schema.type === 'string' ? 'text' : schema.type === 'richtext' ? 'rich' : 'image';

const own = <T>(record: Record<string, T> | undefined, key: string): T | undefined =>
  record && Object.hasOwn(record, key) ? record[key] : undefined;

/** Foundation's Table block (#3451): a managed design's table passed whole to its `table` can be granted (#3457). */
const TABLE_BLOCK = 'block.table';

/** Whether a property of a design, or with `field` that field of the items of a list property, is one a Copy Editor may change, for one state of the project. */
export type CopyEditableLookup = (definitionId: string, prop: string, field?: string) => boolean;

/**
 * Which properties a Copy Editor may change, worked out as they are asked about. A property qualifies when its design
 * marks it `copyEditable`, it is a top-level text, rich text or image property of a managed design, it has no part in
 * where a contact form sends (formDestinationProps), and every use of it in the design shows it, once, as what it is: the
 * words of a text element of the same kind, an image element's picture, a test of whether it is set (which a Copy
 * Editor's edit never changes: see `present`), or a whole property passed on to a nested component that qualifies
 * in turn, for the same kind. A design that passes it on is followed at every hop; any other use (a tag, a link, a
 * comparison, a variant, a list, one field of it), or a property the design never uses, does not qualify. A code
 * component decides in its source what it does with a property, so none of its properties qualifies, marked or not,
 * but for the copy a section a bundled theme ships declares (`copyFields`), exactly as the app ships it
 * (shipped-copy.ts bundledCopyFields). Nor does a property
 * a design's list filled from a collection reads by its name to choose the entries it shows (ENTRY_QUERY_PROPS),
 * whatever else the design does with it.
 *
 * A table property qualifies on the same terms but one (#3457): every use of it passes the whole table to the table
 * of Foundation's own Table block, exactly as the app ships it, shown once. Its cell text and column names are then a
 * Copy Editor's; its rows, columns, alignment and links stay the host's (copyEditorBatchProblem). No other use counts,
 * and neither does a table of a code component, the Table block's own included, whatever its code shows.
 */
export function copyEditableLookup(state: ProjectState): CopyEditableLookup {
  const known = new Map<string, boolean>();
  const visiting = new Set<string>();
  let destinations: Map<string, Set<string>> | undefined;
  const shipped = new Map<ComponentDefinition, boolean>();
  const asShipped = (def: ComponentDefinition) => shipped.get(def) ?? (shipped.set(def, shippedAsIs(def)), shipped.get(def)!);
  const declared = new Map<ComponentDefinition, readonly string[]>();
  /** Whether a bundled theme declares this path copy on `def`, exactly as the app ships it (bundledCopyFields). */
  const copyDeclared = (def: ComponentDefinition, path: string) =>
    (declared.get(def) ?? (declared.set(def, bundledCopyFields(def)), declared.get(def)!)).includes(path);
  const qualifies = (definitionId: string, prop: string, field?: string): boolean => {
    if (field !== undefined) return itemQualifies(definitionId, prop, field);
    const key = `${definitionId}\u0000${prop}`;
    const seen = known.get(key);
    if (seen !== undefined) return seen;
    // A design that reaches itself again never renders; nothing in such a loop qualifies.
    if (visiting.has(key)) return false;
    const def = own(state.components, definitionId);
    const schema = def ? own(def.properties, prop) : undefined;
    if (schema?.type === 'table') {
      const ok = def?.kind === 'managed' && !!def.tree && schema.copyEditable === true && tableShown(def, prop);
      known.set(key, ok);
      return ok;
    }
    const kind = kindOf(schema);
    let ok = false;
    const choosesEntries = () =>
      (ENTRY_QUERY_PROPS as readonly string[]).includes(prop) &&
      Object.values(def!.properties).some((p) => p.type === 'list' && p.feed === 'entries');
    if (
      def &&
      kind &&
      isCopySchema(schema) &&
      !choosesEntries() &&
      !(destinations ??= formDestinationProps(state)).get(definitionId)?.has(prop)
    ) {
      if (def.kind === 'managed' && def.tree && schema.copyEditable === true) {
        visiting.add(key);
        const uses = bindingSites(def).filter((s) => isBinding(s.binding) && '$prop' in s.binding && s.binding.$prop === prop);
        ok = uses.length > 0 && uses.every((s) => shows(def, s, kind));
        visiting.delete(key);
      } else if (def.kind === 'code') {
        // Rich text reaches code as the blocks SoRichText shows, never as paragraphs worked out from them.
        ok = (schema.type !== 'richtext' || schema.codeForm === 'blocks') && copyDeclared(def, prop);
      }
    }
    known.set(key, ok);
    return ok;
  };
  /**
   * One field of the items of a list a section a bundled theme ships stores (#2191), exactly as the app ships it: a
   * list of its own (never one that fills itself or is filled from a collection) whose field it declares as copy.
   */
  const itemQualifies = (definitionId: string, prop: string, field: string): boolean => {
    const def = own(state.components, definitionId);
    const schema = def ? own(def.properties, prop) : undefined;
    if (def?.kind !== 'code' || schema?.type !== 'list' || schema.feed) return false;
    const fieldSchema = own(schema.fields, field);
    if (!kindOf(fieldSchema) || (fieldSchema!.type === 'richtext' && fieldSchema!.codeForm !== 'blocks')) return false;
    if ((destinations ??= formDestinationProps(state)).get(definitionId)?.has(prop)) return false;
    return copyDeclared(def, `${prop}.${field}`);
  };
  /**
   * Whether a managed design passes its table, at every use, whole to Foundation's Table block (TABLE_BLOCK) as the app
   * ships it, shown once: the block shows every cell and column name as words and links, and nothing else of them.
   */
  const tableShown = (def: ComponentDefinition, prop: string): boolean => {
    const uses = bindingSites(def).filter((s) => isBinding(s.binding) && '$prop' in s.binding && s.binding.$prop === prop);
    return (
      uses.length > 0 &&
      uses.every((site) => {
        if (
          site.field !== 'prop' ||
          site.prop !== 'table' ||
          (site.binding as { field?: unknown }).field !== undefined ||
          site.node.kind !== 'instance'
        )
          return false;
        const block = own(state.components, site.node.definitionId);
        return block?.componentId === TABLE_BLOCK && asShipped(block) && shownOnceIn(state, def.tree!, site.node.id);
      })
    );
  };
  const shows = (def: ComponentDefinition, site: BindingSite, kind: Kind): boolean => {
    if ((site.binding as { field?: unknown }).field !== undefined) return false;
    const { node } = site;
    if (site.field === 'when' || site.field === 'unless') return !site.comparison;
    // Shown once for each item of a list in the design, it is part of every row's design, as a repeat's contents on a page are.
    if (!shownOnceIn(state, def.tree!, node.id)) return false;
    switch (site.field) {
      case 'text':
        return node.kind === 'text' && (kind === 'rich' ? node.rich === true : kind === 'text' && !node.rich);
      case 'image':
        return node.kind === 'image' && kind === 'image';
      case 'prop': {
        if (node.kind !== 'instance' || site.prop === undefined) return false;
        const nested = own(state.components, node.definitionId);
        return kindOf(nested ? own(nested.properties, site.prop) : undefined) === kind && qualifies(node.definitionId, site.prop);
      }
      default:
        return false;
    }
  };
  return qualifies;
}

/**
 * Whether a value shows, as the generated site's `has()` judges it (generator/checks.ts `shown`): text of more than
 * spaces, a list or rich text with anything in it, a picture that is in the library. A Copy Editor's edit never
 * changes it, so an element shown only while its copy is set stays shown or hidden as it was, and no layout moves.
 */
function present(value: unknown, state: ProjectState): boolean {
  if (typeof value === 'string') return value.trim().length > 0;
  // Rich text as the site is generated from it: empty paragraphs and list items are dropped before it is shown.
  if (Array.isArray(value)) return toRichText(value).length > 0;
  if (value && typeof value === 'object' && 'assetId' in value) {
    const id = (value as { assetId?: unknown }).assetId;
    return typeof id === 'string' && !!id && Object.hasOwn(state.assets.assets, id);
  }
  return !!value;
}

/**
 * What rich text holds besides its words and their emphasis, in order: each linked span (each one a link of its own on
 * the site), each picture, and every block but a paragraph or a bulleted or numbered list (a heading, a quote, a
 * checklist, a table, a rule). A Copy Editor rewords text and adds or drops paragraphs, list items and lists (#2191);
 * the rest is the page's structure.
 */
const PROSE = new Set<RichBlock['type']>(['p', 'ul', 'ol']);
function richFixtures(blocks: readonly RichBlock[]): unknown[] {
  const out: unknown[] = [];
  // As the site shows it: empty blocks dropped, neighbouring lists of a kind one list.
  for (const b of toRichText(blocks)) {
    if (isImageBlock(b)) {
      out.push(b);
      continue;
    }
    const runs = spanRuns(b);
    if (!PROSE.has(b.type)) out.push(`${b.type}:${runs.length}`);
    for (const run of runs) for (const span of run) if (span.link) out.push(span.link);
  }
  return out;
}

const COPY_ONLY = 'A copy editor changes only text and pictures on the site’s pages, header and footer.';

/** The tree of a page or of the shared header or footer, which is where a Copy Editor's edit lands; undefined for any other owner. */
function treeOf(state: ProjectState, owner: OwnerRef): NodeTree | undefined {
  if (owner.kind === 'page') return own(state.pages, owner.id);
  if (owner.kind === 'shell' && (owner.id === 'header' || owner.id === 'footer')) return state.site.shell[owner.id];
  return undefined;
}

/**
 * Why `now` is not a value a Copy Editor may leave where `was` was, for a value of this kind, or null when it is.
 * Text stays text; rich text keeps its links (their words may change, not where they go) and its pictures; a picture
 * is one in the library, with its own description, as decorative as it was. Whether it shows never changes.
 */
function valueProblem(kind: Kind, was: unknown, now: unknown, before: ProjectState): string | null {
  if (present(was, before) !== present(now, before))
    return 'A copy editor rewords text and replaces pictures; adding or clearing them changes the layout, which is the host’s.';
  if (kind === 'text') return typeof now === 'string' ? null : COPY_ONLY;
  if (kind === 'rich') {
    if (!Array.isArray(was) || !Array.isArray(now) || !now.every(isRichBlock)) return COPY_ONLY;
    return sameValue(richFixtures(was as RichBlock[]), richFixtures(now))
      ? null
      : 'A copy editor rewords text but does not add, remove or retarget its links, or change its headings, quotes, checklists, tables or pictures.';
  }
  if (!now || typeof now !== 'object' || Array.isArray(now) || !was || typeof was !== 'object') return COPY_ONLY;
  const image = now as Record<string, unknown>;
  if (Object.keys(image).some((k) => k !== 'assetId' && k !== 'alt' && k !== 'decorative')) return COPY_ONLY;
  const asset = typeof image.assetId === 'string' ? own(before.assets.assets, image.assetId) : undefined;
  if (asset?.kind !== 'image') return 'A copy editor replaces a picture only with one already in the library.';
  if (typeof image.alt !== 'string') return COPY_ONLY;
  const prior = was as { alt?: unknown; decorative?: unknown };
  if (!sameValue(image.decorative, prior.decorative)) return 'Only the host can change whether a picture is decorative.';
  // A described picture stays described: a new picture may get a new description, never none.
  if (!image.decorative && present(prior.alt, before) && !present(image.alt, before))
    return 'A copy editor rewords a picture’s description but does not remove it.';
  return null;
}

/** A value a Copy Editor may change: a text element's words, a placed component's property, or one field of one item of its list. */
type Leaf =
  | { kind: 'text'; rich: boolean }
  | { kind: 'prop'; prop: string; type: Kind; schema: PropSchema }
  | {
      kind: 'item';
      prop: string;
      itemId: string;
      field: string;
      type: Kind;
      list: Extract<PropSchema, { type: 'list' }>;
      /** The item fields whose words show where a link field goes. */ links: readonly { text: string; link: string }[];
    }
  /** One cell's words (setCell, with its row) or one column's name (renameColumn) of a granted table (#3457). */
  | { kind: 'table'; prop: string; schema: Extract<PropSchema, { type: 'table' }>; columnId: string; rowId?: string };

const sameExcept = (a: object, b: object, ...skip: string[]): boolean => {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const k of keys) {
    if (skip.includes(k)) continue;
    if (Object.hasOwn(a, k) !== Object.hasOwn(b, k) || !sameValue((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]))
      return false;
  }
  return true;
};

/** What a placement shows for a property: its own value, or its design's default. */
const effective = (node: Extract<GraphNode, { kind: 'instance' }>, prop: string, schema: PropSchema): unknown =>
  Object.hasOwn(node.props, prop) ? node.props[prop] : schema.default;

/** An address as written to compare, or a number as every digit it dials. */
const contactKey = (c: NonNullable<ReturnType<typeof contactInText>>) =>
  c.kind === 'email' ? c.address.toLowerCase() : c.digits.replace(/\D/g, '');

const isRow = (v: unknown): v is ListItem =>
  !!v && typeof v === 'object' && !Array.isArray(v) && typeof (v as { id?: unknown }).id === 'string';

/**
 * Why a list, changed at the item fields it was allowed (`leaves`, all of one property), changed anywhere else or to a
 * value it may not hold: the same items, in the same order, each the same but for its allowed fields. A field an item
 * leaves out shows the field's default, so one filled in with it has not changed.
 */
function listProblem(
  list: Extract<PropSchema, { type: 'list' }>,
  was: unknown,
  now: unknown,
  leaves: readonly Extract<Leaf, { kind: 'item' }>[],
  before: ProjectState
): string | null {
  if (!Array.isArray(was) || !Array.isArray(now) || !was.every(isRow) || !now.every(isRow)) return COPY_ONLY;
  if (was.length !== now.length || was.some((row, i) => row.id !== now[i].id))
    return 'A copy editor rewords a list’s items but does not add, remove or reorder them.';
  for (const [i, a] of was.entries()) {
    const b = now[i];
    const fieldOf = (k: string) => (Object.hasOwn(list.fields, k) ? list.fields[k] : undefined);
    const shown = (row: ListItem, k: string) => (Object.hasOwn(row, k) ? row[k] : fieldOf(k)?.default);
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
      const leaf = leaves.find((l) => l.itemId === a.id && l.field === k);
      if (leaf) {
        const problem = valueProblem(leaf.type, shown(a, k), shown(b, k), before);
        if (problem) return problem;
        // Words that show an address or number beside a link that opens one are where it goes: reworded to show one,
        // it is exactly the one the link opens, its address or every digit, never another (#2191).
        for (const { link } of leaf.links.filter((l) => l.text === k)) {
          if (sameValue(shown(a, k), shown(b, k))) continue;
          const opens = contactInLink(shown(b, link));
          const now = contactInText(shown(b, k));
          if (opens && now && contactKey(now) !== contactKey(opens))
            return 'A copy editor rewords an item’s text but does not change where it links.';
        }
      } else if (!sameValue(shown(a, k), shown(b, k)))
        return fieldOf(k)?.type === 'link' ? 'A copy editor rewords an item’s text but does not change where it links.' : COPY_ONLY;
    }
  }
  return null;
}

const isEntry = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const isColumn = (v: unknown): v is TableColumn => isEntry(v) && typeof v.id === 'string';
const isTableRow = (v: unknown): v is TableRow => isEntry(v) && typeof v.id === 'string' && isEntry(v.cells);

/** A cell's links in order, as the site shows them (each linked span a link of its own). */
const cellLinks = (cell: unknown): unknown[] => cellSpans(cell).flatMap((span) => (span.link ? [span.link] : []));

/** Every link a cell stores, shown or not (one on a span of only spaces shows nothing, but the host's checks count it). */
const storedLinks = (cell: unknown): unknown[] =>
  Array.isArray(cell) ? cell.flatMap((span) => (isEntry(span) && span.link !== undefined ? [span.link] : [])) : [];

const TABLE_LINKS = 'A copy editor rewords a table’s cells but does not add, remove or change its links.';

/**
 * Why a table, changed at the cells and column names it was allowed (`leaves`, all of one property, #3457), changed
 * anywhere else or to a value it may not hold: the same columns and rows, by ID and in order, each the same but for an
 * allowed column's name (never none) or an allowed cell's words and emphasis. An allowed cell keeps its links, in
 * order and each exactly as it was, so a reworded cell cannot add, remove or retarget one. Read as stored, never
 * leniently, so a row or column a reader would drop still counts; a cell is compared as the site shows it.
 */
function tableProblem(was: unknown, now: unknown, leaves: readonly Extract<Leaf, { kind: 'table' }>[]): string | null {
  if (!isEntry(was) || !isEntry(now) || !sameExcept(was, now, 'columns', 'rows')) return COPY_ONLY;
  const [colsA, colsB, rowsA, rowsB] = [was.columns, now.columns, was.rows, now.rows];
  if (!Array.isArray(colsA) || !Array.isArray(colsB) || !colsA.every(isColumn) || !colsB.every(isColumn)) return COPY_ONLY;
  if (!Array.isArray(rowsA) || !Array.isArray(rowsB) || !rowsA.every(isTableRow) || !rowsB.every(isTableRow)) return COPY_ONLY;
  const structure = 'Only the host can change a table’s rows, columns, alignment or imports.';
  if (colsA.length !== colsB.length || colsA.some((c, i) => c.id !== colsB[i].id)) return structure;
  if (rowsA.length !== rowsB.length || rowsA.some((r, i) => r.id !== rowsB[i].id)) return structure;
  for (const [i, a] of colsA.entries()) {
    const b = colsB[i];
    if (!sameExcept(a, b, 'label')) return structure;
    if (sameValue(a.label, b.label)) continue;
    const renamed = leaves.some((l) => l.rowId === undefined && l.columnId === a.id);
    if (!renamed) return COPY_ONLY;
    if (typeof b.label !== 'string' || !b.label.trim())
      return 'A copy editor renames a table’s columns but does not leave one without a name.';
  }
  for (const [i, a] of rowsA.entries()) {
    const b = rowsB[i];
    if (!sameExcept(a, b, 'cells')) return structure;
    for (const k of new Set([...Object.keys(a.cells), ...Object.keys(b.cells)])) {
      const [x, y] = [own(a.cells, k), own(b.cells, k)];
      if (sameValue(x, y)) continue;
      const allowed = leaves.some((l) => l.rowId === a.id && l.columnId === k);
      if (!allowed) {
        // Written again as the engine stores it, a cell nobody named still shows exactly what it showed, and keeps
        // every link it stored.
        if (sameValue(cellSpans(x), cellSpans(y)) && sameValue(storedLinks(x), storedLinks(y))) continue;
        return !sameValue(storedLinks(x), storedLinks(y)) || !sameValue(cellLinks(x), cellLinks(y)) ? TABLE_LINKS : COPY_ONLY;
      }
      if (y !== undefined && !Array.isArray(y)) return COPY_ONLY;
      if (!sameValue(cellLinks(x), cellLinks(y))) return TABLE_LINKS;
    }
  }
  return null;
}

/** Why one element of a page, changed at the leaves it was allowed, changed anywhere else or to a value it may not hold. */
function nodeProblem(was: GraphNode, now: GraphNode, leaves: readonly Leaf[], before: ProjectState): string | null {
  if (was.kind !== now.kind) return COPY_ONLY;
  if (was.kind === 'text' && now.kind === 'text') {
    if (!leaves.some((l) => l.kind === 'text') || !sameExcept(was, now, 'text')) return COPY_ONLY;
    return valueProblem(was.rich ? 'rich' : 'text', was.text, now.text, before);
  }
  if (was.kind !== 'instance' || now.kind !== 'instance' || !sameExcept(was, now, 'props', 'keepsText', 'samplePrices')) return COPY_ONLY;
  // A sample price goes once its words are replaced (#3961): the edit lets go of it, and never gives one.
  const same = (a: SamplePrice, b: SamplePrice) => JSON.stringify(a) === JSON.stringify(b);
  if ((now.samplePrices ?? []).some((m) => !(was.samplePrices ?? []).some((w) => same(w, m)))) return COPY_ONLY;
  // Only where the price it names is no longer what the placement shows.
  const def = own(before.components, now.definitionId);
  for (const w of was.samplePrices ?? [])
    if (!(now.samplePrices ?? []).some((m) => same(w, m)) && def && priceText(now, def, w) === w.value) return COPY_ONLY;
  // Text kept through a site rename (a brand property of the header or footer) stops following it once it is reworded.
  const kept = new Set(now.keepsText);
  // A kept value of a list's item (detail:…:items[id].value) goes with an edit of that item's field.
  const edits = (key: string) => {
    const at = keptField(key);
    if (!at) return leaves.some((l) => (l.kind === 'prop' || l.kind === 'item') && l.prop === key);
    return leaves.some(
      (l) =>
        (l.kind === 'prop' && l.prop === at.prop) ||
        (l.kind === 'item' && l.prop === at.prop && l.itemId === at.itemId && l.field === at.field)
    );
  };
  for (const prop of was.keepsText ?? []) if (!kept.has(prop) && !edits(prop)) return COPY_ONLY;
  if ([...kept].some((prop) => !was.keepsText?.includes(prop))) return COPY_ONLY;
  const props = new Set([...Object.keys(was.props), ...Object.keys(now.props)]);
  for (const prop of props) {
    const leaf = leaves.find((l): l is Extract<Leaf, { kind: 'prop' }> => l.kind === 'prop' && l.prop === prop);
    const items = leaves.filter((l): l is Extract<Leaf, { kind: 'item' }> => l.kind === 'item' && l.prop === prop);
    const cells = leaves.filter((l): l is Extract<Leaf, { kind: 'table' }> => l.kind === 'table' && l.prop === prop);
    if (!leaf && cells.length) {
      const problem = tableProblem(effective(was, prop, cells[0].schema), effective(now, prop, cells[0].schema), cells);
      if (problem) return problem;
      continue;
    }
    if (!leaf && items.length) {
      const problem = listProblem(items[0].list, effective(was, prop, items[0].list), effective(now, prop, items[0].list), items, before);
      if (problem) return problem;
      continue;
    }
    if (!leaf) {
      if (Object.hasOwn(was.props, prop) !== Object.hasOwn(now.props, prop) || !sameValue(was.props[prop], now.props[prop]))
        return COPY_ONLY;
      continue;
    }
    const problem = valueProblem(leaf.type, effective(was, prop, leaf.schema), effective(now, prop, leaf.schema), before);
    if (problem) return problem;
  }
  return null;
}

/**
 * Why a Copy Editor's batch of `operations`, which leaves the project `before` as `after`, is refused, or null when
 * it may be saved. Pure: the host runs it on the project the engine is about to commit (main/controller.ts applyGuest's
 * guard), so what is saved is exactly what was checked.
 */
export function copyEditorBatchProblem(
  before: ProjectState,
  after: ProjectState,
  operations: readonly EditOperation[]
): CopyEditorRefusal | null {
  const editable = copyEditableLookup(before);
  // The values the operations may change, by page and element.
  const allowed = new Map<string, Map<string, Leaf[]>>();
  // A page's search settings the operations may change, by page; an entry's details, by collection and entry; and
  // the entries they add, by collection, in order.
  const pageSeo = new Map<string, Set<string>>();
  const entryFields = new Map<string, Set<string>>();
  const created = new Map<string, string[]>();
  for (const [operationIndex, op] of operations.entries()) {
    const refuse = (message: string): CopyEditorRefusal => ({ message, operationIndex });
    const shape = copyEditorOperationProblem(op);
    if (shape) return refuse(shape);
    if (op.type === 'page.update') {
      if (!own(before.pages, op.pageId)) return refuse('A copy editor changes only the site’s own pages.');
      const fields = pageSeo.get(op.pageId) ?? new Set<string>();
      if (op.seoTitle !== undefined) fields.add('title');
      if (op.description !== undefined) fields.add('description');
      pageSeo.set(op.pageId, fields);
      continue;
    }
    if (op.type === 'entry.create' || op.type === 'entry.update') {
      const collection = own(before.collections, op.collectionId);
      if (!collection) return refuse('A copy editor writes the entries of the site’s collections, and adds none.');
      const entryId = op.entryId!;
      const key = `${op.collectionId}\u0000${entryId}`;
      if (op.type === 'entry.create') created.set(op.collectionId, [...(created.get(op.collectionId) ?? []), entryId]);
      else if (!own(collection.entries, entryId) && !created.get(op.collectionId)?.includes(entryId))
        return refuse('A copy editor changes only entries the collection has.');
      const fields = entryFields.get(key) ?? new Set<string>();
      for (const [k, v] of Object.entries(op)) {
        if (v === undefined || k === 'type' || k === 'collectionId' || k === 'entryId' || k === 'draft') continue;
        if (k !== 'values') fields.add(k);
        else
          for (const name of Object.keys(v as Record<string, unknown>)) {
            const schema = own(collection.settings.fields, name);
            if (!copyEditableField(schema)) return refuse(`Only the host can change “${(schema?.label ?? name).slice(0, 60)}”.`);
            fields.add(`values.${name}`);
          }
      }
      entryFields.set(key, fields);
      continue;
    }
    if (op.type !== 'node.setContent' && op.type !== 'instance.setProp' && op.type !== 'instance.editTable') return refuse(COPY_ONLY);
    const page = treeOf(before, op.owner);
    const node = page ? own(page.nodes, op.nodeId) : undefined;
    if (!page || !node) return refuse('A copy editor changes only what is already on the site’s pages, header and footer.');
    // A repeat, or a component that shows a slot more than once, shows what it holds once for every row: changing
    // that changes the design of every row.
    if (!shownOnceIn(before, page, node.id)) return refuse('A copy editor cannot change what is shown once for each item of a list.');
    let leaf: Leaf;
    if (op.type === 'node.setContent') {
      if (node.kind !== 'text' || isBinding(node.text)) return refuse('A copy editor changes only the written words of a text element.');
      leaf = { kind: 'text', rich: !!node.rich };
    } else if (op.type === 'instance.setProp' && op.itemId !== undefined && op.field !== undefined) {
      // One field of one item of a list the placement holds itself (#2191).
      const def = node.kind === 'instance' ? own(before.components, node.definitionId) : undefined;
      const list = def ? own(def.properties, op.prop) : undefined;
      const fieldSchema = list?.type === 'list' ? own(list.fields, op.field) : undefined;
      const type = kindOf(fieldSchema);
      if (node.kind !== 'instance' || list?.type !== 'list' || !type || !editable(node.definitionId, op.prop, op.field))
        return refuse(`Only the host can change “${(fieldSchema?.label ?? op.field).slice(0, 60)}”.`);
      const placed = own(node.props, op.prop);
      if (isBinding(placed) || Object.hasOwn(node.listSources ?? {}, op.prop))
        return refuse('A copy editor cannot change content that comes from elsewhere.');
      const rows = Array.isArray(placed) ? placed : Array.isArray(list.default) ? list.default : [];
      const at = placedItemIndex(rows as ListItem[], op.owner, node.id, op.itemId);
      if (at < 0 || !isRow(rows[at])) return refuse('A copy editor changes only what is already on the site’s pages, header and footer.');
      leaf = {
        kind: 'item',
        prop: op.prop,
        itemId: (rows[at] as ListItem).id,
        field: op.field,
        type,
        list,
        links: itemLinkPairs(def!, op.prop)
      };
    } else if (op.type === 'instance.editTable') {
      // One cell's words or one column's name of a table the host grants (#3457); copyEditorOperationProblem has
      // already held the step to those two and the IDs that name them.
      const def = node.kind === 'instance' ? own(before.components, node.definitionId) : undefined;
      const schema = def ? own(def.properties, op.prop) : undefined;
      if (node.kind !== 'instance' || schema?.type !== 'table' || !editable(node.definitionId, op.prop))
        return refuse(`Only the host can change “${(schema?.label ?? op.prop).slice(0, 60)}”.`);
      if (isBinding(own(node.props, op.prop))) return refuse('A copy editor cannot change content that comes from elsewhere.');
      leaf = { kind: 'table', prop: op.prop, schema, columnId: op.columnId!, ...(op.action === 'setCell' ? { rowId: op.rowId! } : {}) };
    } else {
      const def = node.kind === 'instance' ? own(before.components, node.definitionId) : undefined;
      const schema = def ? own(def.properties, op.prop) : undefined;
      const type = kindOf(schema);
      if (node.kind !== 'instance' || !schema || !type || !editable(node.definitionId, op.prop))
        return refuse(`Only the host can change “${(schema?.label ?? op.prop).slice(0, 60)}”.`);
      if (isBinding(own(node.props, op.prop))) return refuse('A copy editor cannot change content that comes from elsewhere.');
      leaf = { kind: 'prop', prop: op.prop, type, schema };
    }
    const ownerKey = `${op.owner.kind}:${op.owner.id}`;
    const nodes = allowed.get(ownerKey) ?? new Map<string, Leaf[]>();
    allowed.set(ownerKey, nodes.set(node.id, [...(nodes.get(node.id) ?? []), leaf]));
  }
  const refused = (message = COPY_ONLY): CopyEditorRefusal => ({ message });
  // Everything but the pages and the shared header and footer stays exactly as it was: the rest of the site, designs,
  // styles, collections, the library, the brief.
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (key === 'pages') continue;
    if (key === 'collections') {
      const problem = collectionsProblem(before, after, entryFields, created);
      if (problem) return refused(problem);
      continue;
    }
    const was = (before as unknown as Record<string, unknown>)[key];
    const now = (after as unknown as Record<string, unknown>)[key];
    if (key === 'site') {
      if (
        !sameExcept(before.site, after.site, 'shell') ||
        !sameValue({ ...before.site.shell, header: null, footer: null }, { ...after.site.shell, header: null, footer: null })
      )
        return refused();
      continue;
    }
    if (!sameValue(was, now)) return refused();
  }
  const trees: [string, NodeTree | undefined, NodeTree | undefined][] = [
    ...[...new Set([...Object.keys(before.pages), ...Object.keys(after.pages)])].map(
      (id): [string, NodeTree | undefined, NodeTree | undefined] => [`page:${id}`, own(before.pages, id), own(after.pages, id)]
    ),
    ...(['header', 'footer'] as const).map((part): [string, NodeTree | undefined, NodeTree | undefined] => [
      `shell:${part}`,
      before.site.shell[part],
      after.site.shell[part]
    ])
  ];
  for (const [key, was, now] of trees) {
    if (!was || !now) return refused();
    if (was === now) continue;
    // A version in another language marked for review by the edit is the engine's doing, from the edits checked above (#2127).
    if (!sameExcept(was, now, 'nodes', 'translationReview', 'seo')) return refused();
    // A page's search title and description, where its operations changed them (#2187).
    const seo = key.startsWith('page:') ? pageSeo.get(key.slice('page:'.length)) : undefined;
    if (
      !sameValue((was as { seo?: unknown }).seo, (now as { seo?: unknown }).seo) &&
      !(seo && changedOnly((was as { seo?: unknown }).seo, (now as { seo?: unknown }).seo, seo))
    )
      return refused();
    const nodeIds = new Set([...Object.keys(was.nodes), ...Object.keys(now.nodes)]);
    for (const nodeId of nodeIds) {
      const a = own(was.nodes, nodeId);
      const b = own(now.nodes, nodeId);
      if (!a || !b) return refused();
      if (a === b || sameValue(a, b)) continue;
      const leaves = allowed.get(key)?.get(nodeId);
      const problem = leaves ? nodeProblem(a, b, leaves, before) : COPY_ONLY;
      if (problem) return refused(problem);
    }
  }
  const destination = guestDestinationChange(before, after);
  return destination ? refused(destination) : null;
}

/** A record's fields, or none for a value that is not one. */
const fieldsIn = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};

/** A record of settings, or none at all (an entry left with no search settings keeps no record of them). */
const recordOrNone = (v: unknown) => v === undefined || fieldsIn(v) === v;

/**
 * Whether `now` differs from `was`, two records of text settings, only at `keys`, each of which holds text or
 * nothing. A value that is not a record stays as it was.
 */
function changedOnly(was: unknown, now: unknown, keys: ReadonlySet<string>): boolean {
  if (sameValue(was, now)) return true;
  if (!recordOrNone(was) || !recordOrNone(now)) return false;
  return (
    sameExcept(fieldsIn(was), fieldsIn(now), ...keys) &&
    [...keys].every((k) => fieldsIn(now)[k] === undefined || typeof fieldsIn(now)[k] === 'string')
  );
}

/** The details of an entry a copy editor's operation names, as the entry stores them. */
const ENTRY_LEAVES: Record<string, keyof EntryDoc> = {
  title: 'title',
  authors: 'authors',
  excerpt: 'excerpt',
  body: 'body',
  featuredImageAlt: 'featuredImageAlt'
};

/**
 * Why a Copy Editor's batch left the site's collections other than as its operations allowed (#2187), or null when it
 * did not: each collection's settings as they were, but for the entries it added put at the end of a hand-made order;
 * no entry deleted; each entry changed only at the details its operations named; and each new entry one of theirs, a
 * draft with nothing set but those details and what the engine gives every new entry (its address and date).
 */
function collectionsProblem(
  before: ProjectState,
  after: ProjectState,
  fields: ReadonlyMap<string, ReadonlySet<string>>,
  created: ReadonlyMap<string, readonly string[]>
): string | null {
  const ids = new Set([...Object.keys(before.collections), ...Object.keys(after.collections)]);
  for (const cid of ids) {
    const was = own(before.collections, cid);
    const now = own(after.collections, cid);
    if (!was || !now) return COPY_ONLY;
    if (was === now) continue;
    const made = created.get(cid) ?? [];
    if (!sameExcept(was, now, 'settings', 'entries') || !sameExcept(was.settings, now.settings, 'entryOrder')) return COPY_ONLY;
    const order = Array.isArray(was.settings.entryOrder) ? [...was.settings.entryOrder, ...made] : was.settings.entryOrder;
    if (!sameValue(order, now.settings.entryOrder)) return COPY_ONLY;
    for (const id of new Set([...Object.keys(was.entries), ...Object.keys(now.entries)])) {
      const prior = own(was.entries, id);
      const entry = own(now.entries, id);
      if (!entry) return 'Only the host can delete an entry.';
      if (prior === entry || (prior && sameValue(prior, entry))) continue;
      const named = fields.get(`${cid}\u0000${id}`);
      if (!named || (!prior && !made.includes(id))) return COPY_ONLY;
      const problem = entryProblem(prior ?? freshEntry(entry), entry, named, now);
      if (problem) return problem;
    }
  }
  return null;
}

/** A new entry as the engine starts it, before any detail is written: a draft at the address and date it was given. */
const freshEntry = (entry: EntryDoc): EntryDoc => ({
  schemaVersion: entry.schemaVersion,
  id: entry.id,
  slug: entry.slug,
  title: entry.title,
  publishedAt: entry.publishedAt,
  draft: true,
  terms: {},
  values: {},
  body: []
});

/** Why `now` differs from `was` other than at the details `named` (their words and search text), or null. */
function entryProblem(was: EntryDoc, now: EntryDoc, named: ReadonlySet<string>, collection: Collection): string | null {
  const leaves = Object.keys(ENTRY_LEAVES).filter((k) => named.has(k));
  if (!sameExcept(was, now, ...leaves, 'seo', 'values'))
    return 'A copy editor writes an entry’s words and search text, and nothing else of it.';
  const seo = new Set([...(named.has('seoTitle') ? ['title'] : []), ...(named.has('description') ? ['description'] : [])]);
  if (!changedOnly(was.seo, now.seo, seo)) return 'Only the host can change how search engines treat an entry.';
  const values = new Set([...named].filter((k) => k.startsWith('values.')).map((k) => k.slice('values.'.length)));
  if (!sameValue(was.values, now.values) && !sameExcept(fieldsIn(was.values), fieldsIn(now.values), ...values)) return COPY_ONLY;
  // Each field written holds words of its own kind, as its collection describes it.
  for (const name of values) {
    const v = fieldsIn(now.values)[name];
    const schema = own(collection.settings.fields, name);
    if (v !== undefined && !(schema?.type === 'richtext' ? Array.isArray(v) : typeof v === 'string')) return COPY_ONLY;
  }
  return null;
}

/**
 * Every property a Copy Editor may change, by design, and every field of a list's items as `list.field` (#2191): what the host sends its guests with the project (#1318), so a
 * copy editor's editor offers only those. The guest cannot work it out itself: it is never sent components' code,
 * which decides whether a section a bundled theme ships counts. Each placement still has to qualify (on a page, shown
 * once, not bound), and the host checks every edit again (copyEditorBatchProblem).
 */
export function copyEditableProps(state: ProjectState): Record<string, string[]> {
  const editable = copyEditableLookup(state);
  const out: Record<string, string[]> = {};
  for (const [id, def] of Object.entries(state.components)) {
    const props = Object.entries(def.properties).flatMap(([prop, schema]) => [
      ...(editable(id, prop) ? [prop] : []),
      // A list's item fields as `list.field` (#2191).
      ...(schema.type === 'list'
        ? Object.keys(schema.fields)
            .filter((field) => editable(id, prop, field))
            .map((field) => `${prop}.${field}`)
        : [])
    ]);
    if (props.length) out[id] = props;
  }
  return out;
}
