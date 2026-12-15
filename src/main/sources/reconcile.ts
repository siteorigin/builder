/**
 * Reconciling a source's records with the entries of the collection they are synced into, written nowhere: each
 * record is matched to the entry that says it came from it (its `source.externalId`), so an entry keeps its `en_` ID,
 * and with it every link to it, across syncs. A record whose content hash is the one its entry was last written from
 * is left alone, its file untouched. An entry whose record the source no longer has is drafted (saved links to it keep
 * their target in the project; the website leaves the draft out), deleted, or kept, as the source says.
 */
import { createHash } from 'node:crypto';
import type { Collection, EntrySource, ProjectState, PropSchema, SourceDoc } from '@shared/types';
import type { SourceWithdrawal } from '@shared/api';
import { isEmptyPropValue } from '@shared/required';
import type { EditOperation } from '@shared/ops';
import { findEntry, isDraftEntry, orderedEntries } from '@shared/collections';
import { INCOMPLETE_SYNC, sourceRemoval } from '@shared/sources';
import { freeEntrySlug } from '@engine/collections';
import { TEXT_LIMITS } from '@shared/text-limits';
import { canonical, recordHash, slugIsStem } from './hash';
import { oneLine } from './mapping';
import {
  imageKey,
  isImageRef,
  recordImages,
  TEXT_IMAGE,
  textImages,
  type FieldKinds,
  type NormalizedRecord,
  type SourceImage
} from './protocol';

export class SyncPlanError extends Error {}

export interface PlannedEntry {
  entryId: string;
  record: NormalizedRecord;
  hash: string;
}

export interface SyncPlan {
  sourceId: string;
  collectionId: string;
  /** Whether the sync attaches the collection to the source (its first sync). */
  attach: boolean;
  creates: PlannedEntry[];
  updates: PlannedEntry[];
  /** Records that are back as they were, whose entries an earlier sync drafted when the source lacked them. */
  republish: PlannedEntry[];
  /** Entries drafted, or deleted, because the source no longer has their records. */
  unpublish: string[];
  remove: string[];
  /** Records unchanged since they were last synced, and entries kept although their records are gone. */
  unchanged: number;
  kept: number;
  /** The pictures the new and changed records show, by identity: none of those left out. */
  images: Map<string, SourceImage>;
  /**
   * The pictures the new and changed records show that the sync left out (#5636), by identity, and the records written
   * without one, by external ID: their entries show none of them, and are stamped so the next sync fetches them again.
   */
  missing: Set<string>;
  incomplete: Set<string>;
  /** Where each entry the sync writes came from, by entry ID. */
  provenance: Record<string, EntrySource>;
  /**
   * The collection's order once the sync is done, or null when it already is: its entries in the order the source gave
   * their records, then those it no longer has but keeps, in the order they had.
   */
  order: string[] | null;
  /**
   * A record's slug is only what a new entry's address is made from (a feed's, #4557), numbered past any address held
   * when the entry is made, and never changed after: a feed's window moving on would otherwise hand one entry's address
   * to another.
   */
  slugStems?: true;
}

/** What an entry written without a picture its record shows is stamped with (#5636, shared/sources.ts INCOMPLETE_SYNC). */
export const INCOMPLETE = INCOMPLETE_SYNC;

/** Whether `source`'s records give their slugs as stems: a feed read by its own default mapping. */
const givesSlugStems = (source: SourceDoc) => slugIsStem(source.adapter, source.converter, source.mapping?.slug);

/** Whether the plan changes nothing at all. */
export const planIsEmpty = (p: SyncPlan) =>
  !p.attach && !p.creates.length && !p.updates.length && !p.republish.length && !p.unpublish.length && !p.remove.length && !p.order;

/** How many of the entries a withdrawal would take are named. */
const WITHDRAWAL_TITLES = 3;

/**
 * What `plan`, made of `records`, would withdraw because the source sent none at all (#6231), or null when the sync may
 * go ahead unasked: it sent some, or no entry it brought would be made a draft or deleted (a first sync, entries kept
 * or already drafts). `gone` names a record the author just withdrew at the source themselves, whose entry alone going
 * is what they asked for.
 */
export function emptyWithdrawal(
  plan: SyncPlan,
  state: ProjectState,
  source: SourceDoc,
  records: readonly NormalizedRecord[],
  gone?: string
): SourceWithdrawal | null {
  if (records.length) return null;
  const c = state.collections[plan.collectionId];
  const ids = new Set([...plan.unpublish, ...plan.remove]);
  const entries = orderedEntries(c).filter((e) => ids.has(e.id));
  if (entries.every((e) => e.source?.externalId === gone)) return null;
  const published = entries.filter((e) => !isDraftEntry(e));
  return {
    token: createHash('sha256')
      .update(canonical({ source, unpublish: plan.unpublish, remove: plan.remove, published: published.map((e) => e.id) }))
      .digest('hex'),
    removal: plan.remove.length ? 'remove' : 'unpublish',
    entries: entries.length,
    published: published.length,
    titles: entries.slice(0, WITHDRAWAL_TITLES).map((e) => e.title)
  };
}

/**
 * A new entry's ID for a record: the same for the same source and record every time (so two syncs of one source plan
 * the same), numbered past any the project already has.
 */
export function syncedEntryId(sourceId: string, externalId: string, taken: (id: string) => boolean): string {
  for (let n = 0; ; n++) {
    const id = `en_${createHash('sha256')
      .update(JSON.stringify([sourceId, externalId, n]))
      .digest('hex')
      .slice(0, 16)}`;
    if (!taken(id)) return id;
  }
}

/** The entries of collection `c` synced from source `sourceId`, by external ID. Refused when two say they are one record, or one is not the source's. */
function syncedIndex(c: Collection, source: SourceDoc): Map<string, string> {
  const index = new Map<string, string>();
  for (const e of Object.values(c.entries).sort((a, b) => (a.id < b.id ? -1 : 1))) {
    const src = e.source;
    if (!src || src.sourceId !== source.id || typeof src.externalId !== 'string')
      throw new SyncPlanError(
        `“${e.title}” in ${c.settings.name} was not synced from “${source.name}”, so the collection cannot be synced. Sync into an empty collection instead.`
      );
    if (index.has(src.externalId))
      throw new SyncPlanError(
        `Two entries of ${c.settings.name} say they come from the same record of “${source.name}”. Detach the collection, or delete one of them.`
      );
    index.set(src.externalId, e.id);
  }
  return index;
}

/**
 * What a sync of `source` would do with `records`, the whole of what it has, at `syncedAt` (ISO 8601), without the
 * pictures `missing` names (#5636), by identity. Refuses (SyncPlanError) a collection that is not there, is synced from
 * another source, or holds entries the source never wrote: the first sync attaches only an empty collection.
 */
export function planSourceSync(
  state: ProjectState,
  source: SourceDoc,
  records: readonly NormalizedRecord[],
  syncedAt: string,
  missing: ReadonlySet<string> = new Set()
): SyncPlan {
  const c = Object.hasOwn(state.collections ?? {}, source.collectionId) ? state.collections[source.collectionId] : undefined;
  if (!c) throw new SyncPlanError(`“${source.name}” syncs into a collection that does not exist. Add the collection first.`);
  const attached = c.settings.sourceId === source.id;
  if (c.settings.sourceId !== undefined && !attached)
    throw new SyncPlanError(`The ${c.settings.name} collection is synced from another source.`);
  if (!attached && Object.keys(c.entries).length)
    throw new SyncPlanError(
      `The ${c.settings.name} collection has entries of its own, so “${source.name}” cannot sync into it. Choose an empty collection.`
    );
  // A collection is synced from one source, and a source into one collection: an attachment left inconsistent (a hand
  // edit) would otherwise let this sync claim a second collection, or two sources one.
  const other = Object.values(state.collections ?? {}).find((x) => x.settings.id !== c.settings.id && x.settings.sourceId === source.id);
  if (other)
    throw new SyncPlanError(`The ${other.settings.name} collection is synced from “${source.name}” too. Detach it before syncing.`);
  const rival = Object.values(state.sources ?? {}).find((s) => s.id !== source.id && s.collectionId === source.collectionId);
  if (rival)
    throw new SyncPlanError(`“${rival.name}” syncs into the ${c.settings.name} collection too. Remove one of them before syncing.`);
  const index = syncedIndex(c, source);
  // Which of its fields are lists, whose values are rows rather than text.
  const kinds: FieldKinds = Object.fromEntries(Object.entries(c.settings.fields ?? {}).map(([k, f]) => [k, f?.type]));
  const plan: SyncPlan = {
    sourceId: source.id,
    collectionId: c.settings.id,
    attach: !attached,
    creates: [],
    updates: [],
    republish: [],
    unpublish: [],
    remove: [],
    unchanged: 0,
    kept: 0,
    images: new Map(),
    missing: new Set(),
    incomplete: new Set(),
    provenance: {},
    order: null,
    ...(givesSlugStems(source) ? { slugStems: true as const } : {})
  };
  const planned = new Set<string>();
  const seen = new Set<string>();
  const stamp = (entryId: string, r: NormalizedRecord, hash: string) =>
    (plan.provenance[entryId] = {
      sourceId: source.id,
      externalId: r.externalId,
      syncedAt,
      contentHash: hash,
      ...(r.address !== undefined ? { address: r.address } : {})
    });
  /**
   * What a record's entry is stamped with: its hash, or, written without a picture, the pictures left out, the
   * collection's fields as they were (a field's default, or a cell made optional, changes what an entry without the
   * picture holds) and its hash, so a sync that finds the same pictures still left out of the same record, for the same
   * fields, leaves its entry as it is.
   */
  const stampOf = (r: NormalizedRecord, hash: string): string => {
    const lost = [...new Set(recordImages(r, kinds).map(imageKey))].filter((k) => missing.has(k)).sort();
    if (!lost.length) return hash;
    const without = createHash('sha256')
      .update(JSON.stringify([lost, c.settings.fields ?? {}]))
      .digest('hex')
      .slice(0, 16);
    return `${INCOMPLETE}${without}:${hash}`;
  };
  /** The pictures a record shows that this sync left out, said again however its entry is planned. */
  const noteLost = (r: NormalizedRecord) => {
    let lost = false;
    for (const img of recordImages(r, kinds))
      if (missing.has(imageKey(img))) {
        plan.missing.add(imageKey(img));
        lost = true;
      }
    if (lost) plan.incomplete.add(r.externalId);
  };
  /** A new or changed record's pictures, each one to bring or one left out; its hash as its entry is stamped with. */
  const written = (r: NormalizedRecord, hash: string): string => {
    noteLost(r);
    for (const img of recordImages(r, kinds)) if (!missing.has(imageKey(img))) plan.images.set(imageKey(img), img);
    return stampOf(r, hash);
  };
  // In the same order whatever order the source lists them in, so the same records always plan the same.
  for (const r of [...records].sort((a, b) => (a.externalId < b.externalId ? -1 : a.externalId > b.externalId ? 1 : 0))) {
    if (seen.has(r.externalId)) throw new SyncPlanError(`“${source.name}” sent two records with the same ID.`);
    seen.add(r.externalId);
    // Before an unchanged record is passed over: a term deleted since it was written would otherwise stay missing from
    // its entry for good, with every sync saying all is well.
    for (const [tax, ids] of Object.entries(r.terms ?? {})) {
      const t = Object.hasOwn(c.settings.taxonomies ?? {}, tax) ? c.settings.taxonomies![tax] : undefined;
      if (!t)
        throw new SyncPlanError(
          `“${source.name}” files its records under a grouping the ${c.settings.name} collection does not have (${tax.slice(0, 60)}).`
        );
      if (ids.some((id) => !Object.hasOwn(t.terms, id)))
        throw new SyncPlanError(
          `“${source.name}” files a record under a term ${t.label} does not have. Add it in Content, then sync again.`
        );
    }
    const hash = recordHash(r, plan.slugStems);
    const entryId = index.get(r.externalId);
    if (entryId === undefined) {
      const id = syncedEntryId(source.id, r.externalId, (x) => planned.has(x) || !!findEntry(state, x));
      planned.add(id);
      const kept = written(r, hash);
      plan.creates.push({ entryId: id, record: r, hash: kept });
      stamp(id, r, kept);
      continue;
    }
    const entry = c.entries[entryId];
    if (entry.source!.contentHash === hash) {
      // Back as it was when last written: only what an earlier sync did to it for its absence is undone.
      if (entry.draft === (r.draft === true)) plan.unchanged++;
      else {
        plan.republish.push({ entryId, record: r, hash });
        stamp(entryId, r, hash);
      }
      continue;
    }
    // Written without a picture last time, and the same pictures still left out of the same record: tried again and
    // said again, but its entry is as this sync would write it, so it is left as it is.
    const again = stampOf(r, hash);
    if (again !== hash && entry.source!.contentHash === again && entry.draft === (r.draft === true)) {
      noteLost(r);
      plan.unchanged++;
      continue;
    }
    const kept = written(r, hash);
    plan.updates.push({ entryId, record: r, hash: kept });
    stamp(entryId, r, kept);
  }
  const removal = sourceRemoval(source);
  for (const [externalId, entryId] of [...index].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    if (seen.has(externalId)) continue;
    if (removal === 'keep') plan.kept++;
    else if (removal === 'remove') plan.remove.push(entryId);
    // Drafted once: an entry already a draft is left as it is, its file untouched.
    else if (c.entries[entryId].draft) plan.kept++;
    else plan.unpublish.push(entryId);
  }
  // The source's own order, as a converter or API gave it (#2245): planned above by external ID, so the same records
  // plan the same IDs, and only now put back in the order they came in.
  const byRecord = new Map<string, string>([...index, ...plan.creates.map((p): [string, string] => [p.record.externalId, p.entryId])]);
  const removed = new Set(plan.remove);
  const listed = records.map((r) => byRecord.get(r.externalId)!);
  // Each once, however a hand-edited order lists them.
  const kept = [...new Set(orderedEntries(c).map((e) => e.id))].filter(
    (id) => !removed.has(id) && !seen.has(c.entries[id].source!.externalId)
  );
  const order = [...listed, ...kept];
  const now = c.settings.entryOrder;
  if (!Array.isArray(now) || now.length !== order.length || now.some((id, i) => id !== order[i])) plan.order = order;
  return plan;
}

/**
 * The operations that carry out `plan` in the project as it is in `state`, with each picture as the library image
 * `assetIds` gives for its identity. A sync writes a record whole: every detail it leaves out is cleared on its entry,
 * except its address and date, which a new entry is given and an entry keeps. A picture the sync left out (#5636) is
 * written as no picture: an empty one in its field or cell, never the field's default (which may be another picture),
 * and refused where a picture is as one brought in would be; its block out of the text, its featured picture none. A
 * field or cell that must have a picture shows its own default instead, and a list's row whose required picture has
 * none goes without it, as a gallery's photo does once its picture is gone. Removals come last, once every surviving
 * entry says what it now says.
 */
export function syncOperations(plan: SyncPlan, state: ProjectState, assetIds: ReadonlyMap<string, string>): EditOperation[] {
  const c = state.collections[plan.collectionId];
  /** The library image a picture brought in, or null for one the sync left out. */
  const asset = (img: SourceImage): string | null => {
    const key = imageKey(img);
    const id = assetIds.get(key);
    if (id) return id;
    if (plan.missing.has(key)) return null;
    throw new SyncPlanError('A picture of the source was not brought into the library.');
  };
  // A picture in text, given the library image its address brought in.
  const text = (blocks: unknown) =>
    Array.isArray(blocks)
      ? blocks.flatMap((b: { type?: unknown; assetId?: unknown; alt?: unknown }) => {
          if (!b || b.type !== 'image' || typeof b.assetId !== 'string' || !b.assetId.startsWith(TEXT_IMAGE)) return [b];
          const id = asset(textImages([b])[0] ?? { url: '' });
          return id ? [{ ...b, assetId: id }] : [];
        })
      : blocks;
  /** A picture's value: the library image it brought in, or none for one the sync left out. */
  const picture = (ref: { $image: SourceImage }, id: string | null) =>
    id ? { assetId: id, alt: ref.$image.alt ?? '' } : { assetId: null, alt: '' };
  // A list's rows, each picture cell given the library image its address brought in. A picture left out of a cell that
  // must have one is the cell's default, and a row with none to give goes without it.
  const rows = (v: unknown, cells: Readonly<Record<string, PropSchema>>) =>
    Array.isArray(v)
      ? v.flatMap((row) => {
          if (!row || typeof row !== 'object' || Array.isArray(row)) return [row];
          let lost = false;
          const out = Object.fromEntries(
            Object.entries(row as Record<string, unknown>).flatMap(([k, cell]): Array<[string, unknown]> => {
              if (!isImageRef(cell)) return [[k, cell]];
              const id = asset(cell.$image);
              const f = Object.hasOwn(cells, k) ? cells[k] : undefined;
              if (id || f?.type !== 'image' || !f.required) return [[k, picture(cell, id)]];
              if (isEmptyPropValue(f, f.default)) lost = true;
              return [];
            })
          );
          return lost ? [] : [out];
        })
      : v;
  const fields = (r: NormalizedRecord) => {
    // Own keys whatever they are named, so a record's "__proto__" reaches the engine, which refuses it, rather than nothing.
    const terms = Object.fromEntries([
      ...Object.keys(c.settings.taxonomies ?? {}).map((tax): [string, string[]] => [tax, []]),
      ...Object.entries(r.terms ?? {}).map(([tax, ids]): [string, string[]] => [tax, [...ids]])
    ]);
    const values = Object.fromEntries([
      // A list's rows are kept unless the record names them: a mapping that reads no rows into a list (one written
      // before it was mapped, or by hand) says nothing about them. A mapped list is the source's, rows and all.
      ...Object.entries(c.settings.fields ?? {})
        .filter(([, f]) => f?.type !== 'list')
        .map(([name]): [string, unknown] => [name, null]),
      ...Object.entries(r.values ?? {}).map(([name, v]): [string, unknown] => {
        const f = c.settings.fields?.[name];
        if (!isImageRef(v)) return [name, f?.type === 'list' ? rows(v, f.fields) : text(v)];
        const id = asset(v.$image);
        // A field that must have a picture shows its own default for one left out: none would be refused.
        return [name, !id && f?.type === 'image' && f.required ? null : picture(v, id)];
      })
    ]);
    const featured = r.featuredImage ? asset(r.featuredImage.$image) : null;
    return {
      title: r.title,
      ...(r.slug !== undefined ? { slug: r.slug } : {}),
      ...(r.publishedAt !== undefined ? { publishedAt: r.publishedAt } : {}),
      updatedAt: r.updatedAt ?? null,
      draft: r.draft === true,
      // The record's byline as names written out, in its order (#4327, #6184): the source decides its synced entries'.
      authors: r.authors?.length ? r.authors.map((name) => ({ credit: name.replace(/\s+/g, ' ').trim() })) : null,
      excerpt: r.excerpt ?? null,
      featuredImage: featured,
      // The record's own words for its picture, from the record and never the picture's (two records may show one file
      // and say different things of it); none clears yesterday's, the file unchanged. One line within the limit,
      // whatever a converter gave. None for a picture left out.
      featuredImageAlt: featured && r.featuredImage?.$image.alt?.trim() ? oneLine(r.featuredImage.$image.alt, TEXT_LIMITS.imageAlt) : null,
      terms,
      // Its search settings as the record gives them: one it leaves out goes back to what the entry's page says.
      seoTitle: r.seo?.title ?? '',
      description: r.seo?.description ?? '',
      canonical: r.seo?.canonical ?? '',
      noindex: r.seo?.noindex === true,
      nofollow: r.seo?.nofollow === true,
      values,
      body: text(r.body ?? [])
    };
  };
  const ops: EditOperation[] = [];
  const collectionId = plan.collectionId;
  // Surviving entries first, so a link one no longer holds never stops a removal; new entries last, so an address a
  // removed one gave up is free for them.
  // A slug that is a stem is a new entry's alone: an entry keeps the address it was made with.
  const stems = plan.slugStems === true;
  const taken = new Set<string>();
  const withSlug = (p: PlannedEntry, create: boolean) => {
    const { slug, ...rest } = fields(p.record);
    if (!stems) return slug === undefined ? rest : { ...rest, slug };
    if (!create || slug === undefined) return rest;
    // Numbered past every address held now and past the new entries before it, so two posts alike both get one.
    const free = freeEntrySlug(state, collectionId, slug, p.entryId, taken);
    taken.add(free.toLowerCase());
    return { ...rest, slug: free };
  };
  for (const p of plan.updates)
    ops.push({ type: 'entry.update', collectionId, entryId: p.entryId, ...withSlug(p, false) } as EditOperation);
  for (const p of plan.republish) ops.push({ type: 'entry.update', collectionId, entryId: p.entryId, draft: p.record.draft === true });
  for (const id of plan.unpublish) ops.push({ type: 'entry.update', collectionId, entryId: id, draft: true });
  for (const id of plan.remove) ops.push({ type: 'entry.remove', collectionId, entryId: id });
  for (const p of plan.creates) ops.push({ type: 'entry.create', collectionId, entryId: p.entryId, ...withSlug(p, true) } as EditOperation);
  // Last, once every entry it lists is there and every one it leaves out is gone.
  if (plan.order) ops.push({ type: 'entry.reorder', collectionId, entryIds: plan.order });
  return ops;
}

/** The content hash each record had when last synced into the collection, by external ID: the worker fetches no picture of one unchanged. */
export function knownHashes(state: ProjectState, source: SourceDoc): Record<string, string> {
  const c = Object.hasOwn(state.collections ?? {}, source.collectionId) ? state.collections[source.collectionId] : undefined;
  if (c?.settings.sourceId !== source.id) return {};
  const known = new Map<string, string>();
  for (const e of Object.values(c.entries))
    if (e.source?.sourceId === source.id && typeof e.source.externalId === 'string' && !known.has(e.source.externalId))
      known.set(e.source.externalId, e.source.contentHash);
  // Own keys whatever they are named ("__proto__" included).
  return Object.fromEntries(known);
}
