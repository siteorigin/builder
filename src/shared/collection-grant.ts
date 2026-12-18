/**
 * What one batch of an AI run may change of a collection. The project refuses every collection change from an AI run,
 * its layouts included, unless the batch comes with one of these grants and is exactly the shape it allows:
 * - entry: the assistant's entry tool (upsert_collection_entry, #400): new terms of the collection, each one filed on
 *   the entry, then that one entry written; or, asked to delete it (#1909), that one entry removed and nothing else.
 * - schema: its collection tool (define_collection, #679): one collection created, or one changed without losing a
 *   field, an option or a term it has but those the call named for removal, nor moving its fields but to the order it
 *   named; or, asked to delete it (#1909), that one collection removed.
 * - layout: a request sent while a collection's layout is open (#679), or a whole-site run's layout tool
 *   (edit_collection_layout, #1408): every operation changes that one layout.
 * - indexLayout: that layout tool starting a collection's own index layout (#1408), in place of the ready-made cards:
 *   the one `collection.update` that says so, and nothing else, while the collection has an index and no layout yet.
 * - archive: its archive tool (update_archive_seo, #1962): a collection's index (its description and the collection's
 *   name) or one category's or tag's archive (a category's description, and the term's name with its address kept).
 * - order: its reorder tool (reorder_collection_entries, #1953): one collection's editorial order.
 * - term: its term tool (update_collection_term, #1953): one term renamed with its ID kept, or removed.
 * - textReplace: the replace tool (replace_site_text, #1948): exactly the batch it planned, whose entry edits change only
 *   the words of entries outside a synced collection (their title, excerpt, text, search settings and custom fields).
 * The model never sets a grant: only the tool's own call, or the run's own authority, does, so a raw batch of
 * operations reaches no collection.
 */
import type { EditOperation } from './ops';
import type { Collection } from './types';
import { hasArchivePages, isSyncedCollection } from './collections';
import { entryAuthorIds } from './authors';

/** A collection's layout as an owner of nodes: its entry pages' layout (template) or its index layout (archive). */
export interface LayoutOwner {
  kind: 'template' | 'archive';
  /** The collection's ID. */
  id: string;
}

export type CollectionWriteGrant =
  | {
      kind: 'entry';
      collectionId: string;
      /** The entry the call updates or deletes; absent when it creates one. */
      entryId?: string;
      /** The call deletes that entry: the batch is its one `entry.remove`, pointing nothing elsewhere. */
      remove?: true;
      /** The entry it was asked to link as a version in another language, or null to unlink: the link writes that one too. */
      translationOf?: string | null;
    }
  | {
      kind: 'schema';
      collectionId: string;
      action: 'create' | 'update' | 'delete';
      /** What an update was asked to remove: these and nothing else may go. */
      remove?: SchemaRemoval;
      /** The order an update was asked to give the fields, every one of them; without it the fields it keeps keep theirs. */
      fieldOrder?: string[];
      /** The collection it was asked to link as a version in another language, or null to unlink: the link writes that one too. */
      translationOf?: string | null;
    }
  | { kind: 'layout'; owner: LayoutOwner }
  | { kind: 'indexLayout'; collectionId: string }
  | { kind: 'archive'; collectionId: string; term?: { taxonomy: string; id: string } }
  | { kind: 'order'; collectionId: string; /** The whole order the tool planned, or null for newest first. */ entryIds: string[] | null }
  | {
      kind: 'term';
      collectionId: string;
      taxonomyId: string;
      termId: string;
      action: 'rename' | 'remove';
      /** A rename's new name. */
      label?: string;
      /** A rename's ID after it, which its archive's address ends in: the term's own to keep that address (#2820). A rename grant without one allows nothing. */
      newTermId?: string;
    }
  | { kind: 'textReplace'; operations: EditOperation[] };

/** What define_collection was asked to remove of a collection (#1909), by field name, option value and grouping ID. */
export interface SchemaRemoval {
  fields?: string[];
  options?: Array<{ field: string; values: string[] }>;
  taxonomies?: string[];
}

/**
 * Fields the entry tool never sends: an old address kept working for a new entry reaches the site's addresses, and a new
 * entry's ID is the project's to choose. A new slug is the tool's (#1953): the engine keeps a published entry's old
 * address working and refuses one another address holds.
 */
const NEVER_SENT = ['redirectFrom', 'entryId'] as const;

/** Settings the collection tool never sends: a sync is detached, and a layout is edited, only by the author or in the layout itself. */
const NEVER_SET = ['sourceId', 'bringLinksHome', 'archiveTemplate'] as const;

/** How a synced collection's refusal is said, wherever it is met. */
export const syncedRefusal = (name: string) =>
  `The ${name} collection is synced from an external source, so its entries are read-only here and it can't be deleted until the author detaches it from its source in the editor. Its index settings, fields and groupings can still be changed with define_collection.`;

type Collections = Record<string, Collection> | undefined;
const collectionIn = (collections: Collections, id: string) =>
  collections && Object.hasOwn(collections, id) ? collections[id] : undefined;

/** A deletion is that one entry removed, its links refused rather than pointed elsewhere (the engine says where they are). */
function entryRemoveRefusal(
  ops: readonly EditOperation[],
  grant: Extract<CollectionWriteGrant, { kind: 'entry' }>,
  collections: Collections
): string | null {
  const [op, ...rest] = ops;
  if (
    !op ||
    rest.length ||
    op.type !== 'entry.remove' ||
    grant.entryId === undefined ||
    op.entryId !== grant.entryId ||
    op.collectionId !== grant.collectionId
  )
    return 'The entry tool may delete only the one entry it was asked to.';
  if (op.replacementEntryId !== undefined || op.replacementPageId !== undefined)
    return 'The entry tool never points links to a deleted entry elsewhere.';
  const c = collectionIn(collections, grant.collectionId);
  if (c && isSyncedCollection(c.settings)) return syncedRefusal(c.settings.name);
  return null;
}

function entryRefusal(
  ops: readonly EditOperation[],
  grant: Extract<CollectionWriteGrant, { kind: 'entry' }>,
  collections: Collections
): string | null {
  if (grant.remove) return entryRemoveRefusal(ops, grant, collections);
  const write = ops.at(-1);
  const terms = ops.slice(0, -1);
  if (!write) return 'The entry tool sent nothing to change.';
  if (write.type !== 'entry.create' && write.type !== 'entry.update') return 'The entry tool may write only the one entry it was asked to.';
  if (grant.entryId === undefined ? write.type !== 'entry.create' : write.type !== 'entry.update' || write.entryId !== grant.entryId)
    return 'The entry tool may write only the one entry it was asked to.';
  if (write.collectionId !== grant.collectionId) return 'The entry tool may write only an entry of the collection it named.';
  const c = collectionIn(collections, grant.collectionId);
  if (c && isSyncedCollection(c.settings)) return syncedRefusal(c.settings.name);
  // An update names its entry, which the check above holds to the grant; nothing else of these is the tool's.
  if (
    NEVER_SENT.some(
      (k) => k in write && (k !== 'entryId' || write.type === 'entry.create') && (write as Record<string, unknown>)[k] !== undefined
    )
  )
    return 'The entry tool never keeps an old address working, nor chooses a new entry’s ID.';
  // A translation link writes the other version too: only the one the call was asked to link.
  if (write.linkTranslationTo !== undefined && write.linkTranslationTo !== grant.translationOf)
    return 'The entry tool links only the translation it was asked to.';
  for (const op of terms) {
    if (op.type !== 'collection.createTerm' || op.collectionId !== grant.collectionId)
      return 'The entry tool may add only terms of the entry’s own collection.';
    // A term the entry is not filed under would be one the tool was never asked for.
    const filed = write.terms && Object.hasOwn(write.terms, op.taxonomyId) ? write.terms[op.taxonomyId] : [];
    if (op.termId === undefined || !Array.isArray(filed) || !filed.includes(op.termId))
      return 'The entry tool adds a term only to file the entry under it.';
  }
  return null;
}

type SchemaOp = Extract<EditOperation, { type: 'collection.create' | 'collection.update' }>;

/** A value as text whatever order its keys were written in, so two field definitions compare by what they say. */
const canonical = (v: unknown): string =>
  Array.isArray(v)
    ? `[${v.map(canonical).join(',')}]`
    : v && typeof v === 'object'
      ? `{${Object.keys(v)
          .sort()
          .map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`)
          .join(',')}}`
      : JSON.stringify(v);

/**
 * What an update would change of a list field beyond what the call may: its label, what a row is called, its title cell
 * and its limits are the call's to set, and it adds cells after those it has; every cell it has stays as it is but for
 * its label and the choices of an enum added after its own, and nothing else of the field changes.
 */
function listLoss(field: string, now: Record<string, unknown>, was: Record<string, unknown>): string | null {
  const own = (v: unknown): Record<string, Record<string, unknown>> =>
    v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, Record<string, unknown>>) : {};
  const cellsNow = own(now.fields);
  const cellsWas = own(was.fields);
  for (const [cell, c] of Object.entries(cellsWas)) {
    const next = Object.hasOwn(cellsNow, cell) ? cellsNow[cell] : undefined;
    if (!next) return `The collection tool never removes a cell of a list: “${field}” would lose “${cell}”.`;
    if (next.type !== c.type) return `The collection tool never changes a cell’s type: “${cell}” of “${field}” is ${String(c.type)}.`;
    const { label: _a, options: after, ...rest } = next;
    const { label: _b, options: before, ...kept } = c;
    if (Array.isArray(before) && (!Array.isArray(after) || before.some((o, i) => canonical(o) !== canonical(after[i]))))
      return `The collection tool changes no choice of “${cell}” in “${field}”, only adding them after its own.`;
    if (canonical(rest) !== canonical(kept))
      return `The collection tool changes no more of “${cell}” in “${field}” than its label and its choices.`;
  }
  // The cells it has keep their place, first and in their order: a new one goes after them.
  if (canonical(Object.keys(cellsNow).slice(0, Object.keys(cellsWas).length)) !== canonical(Object.keys(cellsWas)))
    return `The collection tool adds cells to “${field}” only after those it has, which keep their order.`;
  const { label: _c, itemLabel: _d, titleField: _e, min: _f, max: _g, fields: _h, ...rest } = now;
  const { label: _i, itemLabel: _j, titleField: _k, min: _l, max: _m, fields: _n, ...kept } = was;
  return canonical(rest) !== canonical(kept)
    ? `The collection tool changes no more of the list “${field}” than its label, what a row is called, its title cell, its limits and its cells.`
    : null;
}

/**
 * What an update would lose or change of a collection's fields and groupings beyond what the call was asked to: each
 * field it has stays as it is but for its label, its choices added after its own and those named for removal (and its
 * default, when that was one of them, moving to the first choice left), unless the field is
 * named for removal; the fields it keeps keep their order, or take the whole order named; and each grouping keeps every
 * term it has, under the same name, unless the grouping is named for removal.
 */
function schemaLoss(op: SchemaOp, c: Collection, grant: Extract<CollectionWriteGrant, { kind: 'schema' }>): string | null {
  const name = c.settings.name;
  const removable = new Set(grant.remove?.fields ?? []);
  const dropped = (field: string) => new Set(grant.remove?.options?.find((o) => o.field === field)?.values ?? []);
  if (op.fields !== undefined) {
    const next = op.fields as Record<string, Record<string, unknown>>;
    const have = c.settings.fields ?? {};
    for (const [field, was] of Object.entries(have)) {
      const now = Object.hasOwn(next, field) ? next[field] : undefined;
      if (!now) {
        if (removable.has(field)) continue;
        return `The collection tool removes only the fields it was asked to: ${name} would lose “${field}”.`;
      }
      if (now.type !== was.type) return `The collection tool never changes a field’s type: “${field}” is ${was.type}.`;
      if (was.type === 'list') {
        const problem = listLoss(field, now, was as unknown as Record<string, unknown>);
        if (problem) return problem;
        continue;
      }
      let moved: unknown;
      if (was.type === 'enum') {
        const gone = dropped(field);
        const options = Array.isArray(now.options) ? now.options : [];
        const kept = was.options.filter((o) => !gone.has(o.value));
        if (kept.some((o, i) => canonical(o) !== canonical(options[i])))
          return `The collection tool removes no choice of “${field}” but those it was asked to, and changes none, only adding them after its own.`;
        // A choice removed never comes back in the same change, under another label or at all.
        const valueOf = (o: unknown) => (typeof o === 'string' ? o : (o as { value?: unknown } | null)?.value);
        if (options.some((o) => gone.has(valueOf(o) as string)))
          return `The collection tool never adds back a choice of “${field}” it was asked to remove.`;
        // A default removed with its choice moves to the first choice left, as a new choice field's is its first, and a
        // required field's to the first that is something.
        if (gone.has(was.default)) {
          const values = options.map(valueOf);
          moved = (was.required ? values.find((v) => typeof v === 'string' && v.trim() !== '') : undefined) ?? values[0];
        }
      }
      const { label: _a, options: _b, ...rest } = now;
      const { label: _c, options: _d, ...before } = was as unknown as Record<string, unknown>;
      if (moved !== undefined) before.default = moved;
      if (canonical(rest) !== canonical(before)) return `The collection tool changes no more of “${field}” than its label and its choices.`;
    }
    const order = Object.keys(next);
    if (grant.fieldOrder) {
      if (canonical(order) !== canonical(grant.fieldOrder))
        return `The collection tool puts the fields of ${name} only in the order it was asked to.`;
    } else {
      const kept = order.filter((f) => Object.hasOwn(have, f));
      if (canonical(kept) !== canonical(Object.keys(have).filter((f) => kept.includes(f))))
        return `The collection tool moves the fields of ${name} only when asked for their order.`;
    }
  }
  if (op.taxonomies !== undefined) {
    const next = op.taxonomies;
    const gone = new Set(grant.remove?.taxonomies ?? []);
    for (const [id, was] of Object.entries(c.settings.taxonomies ?? {})) {
      const now = Object.hasOwn(next, id) ? next[id] : undefined;
      if (!now) {
        if (gone.has(id)) continue;
        return `The collection tool removes only the groupings it was asked to: ${name} would lose “${id}”.`;
      }
      for (const [term, t] of Object.entries(was.terms ?? {})) {
        const kept = now.terms && Object.hasOwn(now.terms, term) ? now.terms[term] : undefined;
        if (!kept) return `The collection tool never removes a term: “${id}” would lose “${term}”.`;
        if (kept.label !== t.label) return `The collection tool never renames a term: “${term}” of “${id}” is “${t.label}”.`;
        if (kept.seoTitle !== undefined && kept.seoTitle !== (t.seoTitle ?? ''))
          return `The collection tool never changes a term's search title: “${term}” of “${id}” keeps its own.`;
      }
    }
    for (const [id, now] of Object.entries(next))
      for (const [term, t] of Object.entries(now.terms ?? {}))
        if (t.seoTitle && !c.settings.taxonomies?.[id]?.terms?.[term])
          return `The collection tool never gives a term a search title: “${term}” of “${id}” is new.`;
  }
  return null;
}

function schemaRefusal(
  ops: readonly EditOperation[],
  grant: Extract<CollectionWriteGrant, { kind: 'schema' }>,
  collections: Collections
): string | null {
  const [op, ...rest] = ops;
  const type = grant.action === 'create' ? 'collection.create' : grant.action === 'delete' ? 'collection.remove' : 'collection.update';
  if (!op || rest.length || op.type !== type || op.collectionId !== grant.collectionId)
    return 'The collection tool may change only the one collection it was asked to.';
  // Deleting it takes its entries with it, which the call was asked for; the engine refuses one anything outside it needs.
  if (op.type === 'collection.remove') {
    const c = collectionIn(collections, op.collectionId);
    return c && isSyncedCollection(c.settings) ? syncedRefusal(c.settings.name) : null;
  }
  // What an index or archive is titled in search results is the archive tool's to write.
  if ((op as { seoTitle?: unknown }).seoTitle !== undefined || (op as { termSearch?: unknown }).termSearch !== undefined)
    return 'The collection tool never sets what an index or archive tells search engines.';
  if (NEVER_SET.some((k) => k in op && (op as Record<string, unknown>)[k] !== undefined))
    return 'The collection tool never detaches a collection from its source, nor sets its index layout.';
  // Where links across the site go as an index goes is the author's to choose in the collection's settings (#6929).
  if ((op as { indexLinks?: unknown }).indexLinks !== undefined) return 'The collection tool never changes the links to an index.';
  // Who new posts are credited to is the author's to choose from their directory (#4327).
  if ('defaultAuthorId' in op && op.defaultAuthorId !== undefined) return 'The collection tool never sets who new entries are credited to.';
  // A translation link writes the other collection too: only the one the call was asked to link.
  if (op.linkTranslationTo !== undefined && op.linkTranslationTo !== grant.translationOf)
    return 'The collection tool links only the translation it was asked to.';
  if (op.type === 'collection.create') return null;
  const c = collectionIn(collections, op.collectionId);
  if (!c) return null;
  // A synced collection's settings and schema are the site's to change; the project keeps its entries as the source wrote them.
  return schemaLoss(op, c, grant);
}

/**
 * The operations a layout's run may send, each changing one node of the layout its `owner` names (an insertion adds one
 * there). Every other operation is refused, whatever its payload holds: a page's sharing image, a new component made
 * from a placement, the site's styles or another document are never a layout's to change.
 */
const LAYOUT_OPERATIONS = new Set<EditOperation['type']>([
  'node.insert',
  'node.remove',
  'node.removeKeepContent',
  'node.move',
  'node.wrap',
  'node.unwrap',
  'node.duplicate',
  'node.rename',
  'node.setStyle',
  'node.resetStyles',
  'node.setHoverPreset',
  'node.setContent',
  'node.setBinding',
  'instance.setProp',
  'instance.resetProp',
  'instance.setListSource',
  'instance.setChoiceSource',
  'node.setRepeatSource',
  'instance.listInsert',
  'instance.listRemove',
  'instance.listMove',
  'instance.editTable',
  'instance.setVariant',
  'instance.swapComponent'
]);

function layoutRefusal(ops: readonly EditOperation[], grant: Extract<CollectionWriteGrant, { kind: 'layout' }>): string | null {
  const where = grant.owner.kind === 'archive' ? 'index layout' : 'layout';
  for (const op of ops) {
    if (op.type.startsWith('collection.') || op.type.startsWith('entry.'))
      return `${op.type} changes the collection itself: this request may change only its ${where}.`;
    // Its own target, never anything else its payload happens to hold, decides whose node it changes.
    const owner = LAYOUT_OPERATIONS.has(op.type) ? (op as { owner?: { kind?: unknown; id?: unknown } }).owner : undefined;
    if (!owner || owner.kind !== grant.owner.kind || owner.id !== grant.owner.id)
      return `${op.type} changes something outside the ${where} this request may change.`;
  }
  return null;
}

/**
 * The one change that starts a collection's index layout: `collection.update` naming the collection and
 * `archiveTemplate: "start"`, nothing more, while the collection has an index and still shows the ready-made cards.
 * A second start would replace the layout the run (or the author) has built since with a new one.
 */
function indexLayoutRefusal(
  ops: readonly EditOperation[],
  grant: Extract<CollectionWriteGrant, { kind: 'indexLayout' }>,
  collections: Collections
): string | null {
  const [op, ...rest] = ops;
  if (!op || rest.length || op.type !== 'collection.update' || op.collectionId !== grant.collectionId)
    return 'Starting an index layout changes only that collection’s index layout.';
  const extra = Object.keys(op).filter(
    (k) => k !== 'type' && k !== 'collectionId' && k !== 'archiveTemplate' && (op as Record<string, unknown>)[k] !== undefined
  );
  if (op.archiveTemplate !== 'start' || extra.length) return 'Starting an index layout changes nothing else of the collection.';
  const c = collectionIn(collections, grant.collectionId);
  if (!c) return `There is no collection "${grant.collectionId}".`;
  if (!hasArchivePages(c.settings)) return `The ${c.settings.name} collection has no index page to lay out.`;
  if (c.settings.archiveTemplate) return `The ${c.settings.name} collection already has its own index layout: edit it instead.`;
  return null;
}

/**
 * What the archive tool sends of one index or archive: for an index, one `collection.update` of the collection's
 * search title, description or name; for a term, one of what its archive tells search engines (termSearch, of that term alone), and
 * its rename, which keeps its ID and so its address. Nothing else of the collection, its other terms or its entries.
 */
function archiveRefusal(
  ops: readonly EditOperation[],
  grant: Extract<CollectionWriteGrant, { kind: 'archive' }>,
  collections: Collections
): string | null {
  const c = collectionIn(collections, grant.collectionId);
  if (!c) return `There is no collection "${grant.collectionId}".`;
  if (isSyncedCollection(c.settings)) return syncedRefusal(c.settings.name);
  if (!ops.length) return 'The archive tool sent nothing to change.';
  const term = grant.term;
  const refused = `The archive tool may change only the one index or archive it was asked to: ${term ? 'its search title, its description, whether search engines may list it, and its name' : 'its search title, its description and its name'}.`;
  const allowed = term ? ['termSearch'] : ['seoTitle', 'description', 'name'];
  // At most one of each, as the tool sends them.
  if (
    ops.length > 2 ||
    ops.filter((o) => o.type === 'collection.update').length > 1 ||
    ops.filter((o) => o.type === 'collection.renameTerm').length > 1
  )
    return refused;
  for (const op of ops) {
    if ((op as { collectionId?: unknown }).collectionId !== grant.collectionId) return refused;
    if (op.type === 'collection.update') {
      const keys = Object.keys(op).filter((k) => k !== 'type' && k !== 'collectionId' && (op as Record<string, unknown>)[k] !== undefined);
      if (!keys.length || keys.some((k) => !allowed.includes(k))) return refused;
      if (term && (op.termSearch?.taxonomyId !== term.taxonomy || op.termSearch.termId !== term.id)) return refused;
      continue;
    }
    if (op.type === 'collection.renameTerm' && term && op.taxonomyId === term.taxonomy && op.termId === term.id && op.newTermId === term.id)
      continue;
    return refused;
  }
  return null;
}

/** The one `entry.reorder` of the collection the reorder tool was asked about, and nothing else. */
function orderRefusal(
  ops: readonly EditOperation[],
  grant: Extract<CollectionWriteGrant, { kind: 'order' }>,
  collections: Collections
): string | null {
  const [op, ...rest] = ops;
  if (!op || rest.length || op.type !== 'entry.reorder' || op.collectionId !== grant.collectionId)
    return 'The reorder tool may change only the order of the one collection it was asked about.';
  if (
    op.entryIds === null
      ? grant.entryIds !== null
      : grant.entryIds === null || op.entryIds.length !== grant.entryIds.length || op.entryIds.some((id, i) => id !== grant.entryIds![i])
  )
    return 'The reorder tool may set only the order it planned.';
  const c = collectionIn(collections, grant.collectionId);
  if (c && isSyncedCollection(c.settings)) return syncedRefusal(c.settings.name);
  return null;
}

/**
 * The one term the term tool was asked about: renamed to the name and ID it planned (its own ID keeps its archive's
 * address, a new one moves it), or removed.
 * Nothing else of the collection, its other terms or its entries.
 */
function termRefusal(
  ops: readonly EditOperation[],
  grant: Extract<CollectionWriteGrant, { kind: 'term' }>,
  collections: Collections
): string | null {
  const [op, ...rest] = ops;
  const refused = 'The term tool may change only the one term it was asked about, as it was asked to.';
  if (!op || rest.length || (op as { collectionId?: unknown }).collectionId !== grant.collectionId) return refused;
  if (op.type !== 'collection.renameTerm' && op.type !== 'collection.removeTerm') return refused;
  if (
    (grant.action === 'rename') !== (op.type === 'collection.renameTerm') ||
    op.taxonomyId !== grant.taxonomyId ||
    op.termId !== grant.termId
  )
    return refused;
  if (
    op.type === 'collection.renameTerm' &&
    (grant.newTermId === undefined || op.newTermId !== grant.newTermId || op.label !== grant.label)
  )
    return refused;
  const c = collectionIn(collections, grant.collectionId);
  if (c && isSyncedCollection(c.settings)) return syncedRefusal(c.settings.name);
  return null;
}

/**
 * Why a batch is not what the grant allows, or null when it is. `collections`: the project's collections as the batch
 * finds them, which an entry or schema grant is checked against (a synced collection's are read-only, and an update
 * keeps every field, option and term it was not asked to remove).
 */
/** What an entry edit of the replace tool may change: the words it shows, never its address, terms, order or state. */
const REPLACED_ENTRY_KEYS = new Set([
  'type',
  'collectionId',
  'entryId',
  'title',
  // The names written out, replaced as words (find-content); never which authors of the directory it credits.
  'authors',
  'excerpt',
  'body',
  'seoTitle',
  'description',
  'socialTitle',
  'socialDescription',
  'values'
]);

/** The replace tool's batch is the one it planned, and reaches a collection only to change its entries' words. */
function textReplaceRefusal(
  ops: readonly EditOperation[],
  grant: Extract<CollectionWriteGrant, { kind: 'textReplace' }>,
  collections: Collections
): string | null {
  if (canonical(ops) !== canonical(grant.operations)) return 'The replace tool may make only the edits it planned.';
  for (const op of ops) {
    if (op.type.startsWith('collection.') || (op.type.startsWith('entry.') && op.type !== 'entry.update'))
      return `${op.type} changes a collection itself, which the replace tool never does.`;
    if (op.type !== 'entry.update') continue;
    const extra = Object.keys(op).filter((k) => !REPLACED_ENTRY_KEYS.has(k) && (op as Record<string, unknown>)[k] !== undefined);
    if (extra.length) return `The replace tool changes only an entry's words, not its ${extra.join(' or ')}.`;
    const c = collectionIn(collections, op.collectionId);
    if (!c || !Object.hasOwn(c.entries, op.entryId)) return 'The replace tool changes only entries the project has.';
    if (isSyncedCollection(c.settings)) return syncedRefusal(c.settings.name);
    // The directory's authors it credits stay as they were, in their order: their names change in the directory (#4332).
    if (
      op.authors !== undefined &&
      entryAuthorIds({ authors: op.authors ?? undefined }).join() !== entryAuthorIds(c.entries[op.entryId]).join()
    )
      return 'The replace tool changes only the names a byline writes out, never which of the site’s authors it credits.';
  }
  return null;
}

export function collectionGrantRefusal(
  ops: readonly EditOperation[],
  grant: CollectionWriteGrant,
  collections?: Collections
): string | null {
  switch (grant.kind) {
    case 'textReplace':
      return textReplaceRefusal(ops, grant, collections);
    case 'entry':
      return entryRefusal(ops, grant, collections);
    case 'schema':
      return schemaRefusal(ops, grant, collections);
    case 'layout':
      return layoutRefusal(ops, grant);
    case 'indexLayout':
      return indexLayoutRefusal(ops, grant, collections);
    case 'archive':
      return archiveRefusal(ops, grant, collections);
    case 'order':
      return orderRefusal(ops, grant, collections);
    case 'term':
      return termRefusal(ops, grant, collections);
  }
}
