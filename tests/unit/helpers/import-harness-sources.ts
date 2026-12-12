/**
 * The import corpus harness for records and feeds (#5558), and Webflow CMS exports (#5609), which reach a project by
 * their own paths rather than the posts import's. Each case is read, planned and applied in memory, with the checks those paths share with the posts
 * harness (import-harness.ts):
 *
 * 1. the read ends with records, or a refusal saying why: never one of JavaScript's own errors, nor a sync that fails
 *    without a reason. A record whose text is longer than an entry takes stops a sync, as the app's sync is stopped,
 *    saying why (#5577);
 * 2. reading and planning finish within a time limit;
 * 3. applying the plan adds no diagnostic that blocks saving;
 * 4. the same feed again changes nothing: a second sync plans nothing. A file of records is only known again by its
 *    slug cell (a title alone never names an entry: record-import.ts), so this check is that importing it again adds
 *    each record with no slug again, as the review says it will, and no other.
 */
import { createHash } from 'node:crypto';
import { expect } from 'vitest';
import type { CollectionFieldSchema, ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { validateOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { EngineError } from '@engine/tree';
import { blocksSaving, introducedDiagnostics, validateState } from '@pipeline/validate';
import {
  isHtmlCell,
  isWebflowExport,
  planRecordImport,
  recordCheckFailures,
  suggestMapping,
  type RecordImportPlan,
  type RecordMapping,
  type RecordTarget
} from '@pipeline/record-import';
import { MAX_RECORD_FILE_BYTES, readRecordTable, type RecordFormat, type RecordTable } from '@shared/record-table';
import { effectiveMapping } from '@shared/sources';
import { runSync, type ImageFetcher } from '../../../src/main/sources/run';
import { ADAPTERS } from '../../../src/main/sources/adapters';
import { planIsEmpty, planSourceSync, syncOperations } from '../../../src/main/sources/reconcile';
import { readTextFile } from '../../../src/main/text-file';
import { cannedWeb } from '../safe-fetch-harness';
import { crashed, isRefusal, READ_LIMIT_MS } from './import-harness';

export type CaseOutcome = { refused: string } | { ok: true; entries: number };

/** Every operation checked as the session checks it, and what that check gives back. */
function checked(ops: EditOperation[], label: string): EditOperation[] {
  return ops.map((op) => {
    const v = validateOperation(op);
    if (!v.ok) throw new Error(`${label} planned an operation the session refuses: ${v.message}`);
    return v.op;
  });
}

function noBlocking(before: ProjectState, after: ProjectState, label: string) {
  expect(introducedDiagnostics(validateState(before), validateState(after)).filter(blocksSaving), `diagnostics ${label} added`).toEqual([]);
}

const entryCount = (s: ProjectState, collectionId: string) => Object.keys(s.collections[collectionId]?.entries ?? {}).length;

/** The read of a file of records as Import reads it, refused unless it is UTF-8 text, with the time it started. */
async function readTable(format: RecordFormat, file: string, label: string): Promise<{ refused: string } | { table: RecordTable }> {
  const read = await readTextFile(file, MAX_RECORD_FILE_BYTES);
  if (!read.ok) return { refused: read.problem };
  try {
    return { table: readRecordTable(label, read.text, format) };
  } catch (e) {
    if (isRefusal(e)) return { refused: e.message };
    throw new Error(`${label} crashed the ${format} reader: ${String(e)}`, { cause: e });
  }
}

/** A collection of records, `records`, with `fields`, made in a new project from a starter. */
const recordsProject = (fields: Record<string, CollectionFieldSchema>): ProjectState =>
  applyOperations(createStarterState('business', 'Corpus', false), [
    { type: 'collection.create', collectionId: 'records', name: 'Records', kind: 'structured', hasBody: false, route: '/records/', fields }
  ] as unknown as EditOperation[]).state;

/** A stand-in library image, `a_<key>`, as the app adds a downloaded picture before the entries or section showing it. */
export const standInPicture = (key: string, at: string) =>
  ({
    type: 'asset.add',
    asset: {
      id: `a_${key}`,
      name: `picture-${key}.jpg`,
      file: `static/assets/picture-${key}-1a2b3c4d.jpg`,
      mime: 'image/jpeg',
      bytes: 10,
      hash: `h${key}`,
      kind: 'image',
      createdAt: at
    }
  }) as EditOperation;

/** The stand-in library image of the picture at `url`: the same one each time an import gives that address. */
const recordPictureKey = (url: string) => `record${createHash('sha256').update(url).digest('hex').slice(0, 16)}`;

/**
 * `plan`'s operations as the app lands them on `state` once its pictures are in the library (controller/sources.ts):
 * each picture's address standing in as a library image of its own, added first unless an earlier import added it (the
 * app's download of the same picture is that image again), and each record's picture field naming it.
 */
function landedOperations(state: ProjectState, plan: RecordImportPlan): EditOperation[] {
  const urls = [...new Set(plan.records.flatMap((r) => r.pictures ?? []).map((p) => p.url))];
  const records = plan.records.map(({ op, pictures }) => {
    if (!pictures?.length) return op;
    const out = { ...op } as Record<string, unknown>;
    out.values = { ...((out.values as Record<string, unknown> | undefined) ?? {}) };
    for (const p of pictures) (out.values as Record<string, unknown>)[p.field] = `a_${recordPictureKey(p.url)}`;
    return out as EditOperation;
  });
  const added = urls.map(recordPictureKey).filter((key) => !Object.hasOwn(state.assets.assets, `a_${key}`));
  return [...added.map((key) => standInPicture(key, SYNCED_AT)), ...records];
}

/**
 * Plan `table` into the `records` collection of `state` as `mapping` maps it, land it with its pictures standing in,
 * and check it as Import's review checks it (checks 1 to 4). Says why it was refused, or what it came to.
 */
function importTable(
  state: ProjectState,
  table: RecordTable,
  mapping: RecordMapping,
  label: string,
  started: number
): { refused: string } | { plan: RecordImportPlan; after: ProjectState } {
  const plan = planRecordImport(state, 'records', table, mapping, 'skip');
  expect(performance.now() - started, `reading and planning ${label}`).toBeLessThan(READ_LIMIT_MS);
  // Check 1: Import's check of the plan words whatever stopped it as a problem, and keeps the error behind it.
  // The engine refuses a record with an EngineError: anything else behind the problem is a failure.
  const failure = recordCheckFailures.get(plan);
  if (failure !== undefined && (!(failure instanceof EngineError) || crashed(failure)))
    throw new Error(
      `${label} crashed Import’s check of its records: ${failure instanceof Error ? (failure.stack ?? failure.message) : String(failure)}`,
      {
        cause: failure
      }
    );
  if (plan.problems.length) return { refused: plan.problems.join(' ') };
  const after = applyOperations(state, checked(landedOperations(state, plan), label)).state;
  noBlocking(state, after, `importing ${label}`);
  // Check 4: the same file again, skipping what is here. A record is only known again by its slug cell: each one with
  // none (or with no column mapped to the slug) is added again, as the review says it will be, and no other is.
  const again = planRecordImport(after, 'records', table, mapping, 'skip');
  expect(again.problems, `importing ${label} again`).toEqual([]);
  const slugAt = mapping.indexOf('slug');
  const unnamed = (row: number) => slugAt < 0 || !String(table.rows[row]?.[slugAt] ?? '').trim();
  const creates = (p: RecordImportPlan) => p.records.filter((r) => r.op.type === 'entry.create').map((r) => r.row);
  expect(creates(again), `records importing ${label} again adds`).toEqual(creates(plan).filter(unnamed));
  const twice = applyOperations(after, checked(landedOperations(after, again), label)).state;
  expect(entryCount(twice, 'records') - entryCount(after, 'records'), `entries importing ${label} again added`).toBe(
    creates(plan).filter(unnamed).length
  );
  return { plan, after };
}

/**
 * Import CSV or JSON file `file` of records into a new collection made for it, with a text field for each column after
 * the first, which is the title: every cell is read into the project. The file is read as Import reads it, refused
 * unless it is UTF-8 text.
 */
export async function checkRecords(format: RecordFormat, file: string, label: string): Promise<CaseOutcome> {
  const started = performance.now();
  const refused = (why: string): CaseOutcome => {
    expect(performance.now() - started, `reading ${label}`).toBeLessThan(READ_LIMIT_MS);
    return { refused: why };
  };
  const read = await readTable(format, file, label);
  if ('refused' in read) return refused(read.refused);
  const { table } = read;
  // A text field for each column after the first, as many as a collection takes: the rest are left out, as Import's
  // mapping leaves a column out.
  const mapped = table.columns.slice(1, 1 + MAX_RECORD_FIELDS);
  const state = recordsProject(
    Object.fromEntries(mapped.map((c, i) => [`f${i + 1}`, { type: 'string', label: c || `Column ${i + 2}`, default: '' }]))
  );
  const mapping: RecordMapping = table.columns.map((_, i): RecordTarget | null =>
    i === 0 ? 'title' : i <= mapped.length ? `field:f${i}` : null
  );
  const r = importTable(state, table, mapping, label, started);
  if ('refused' in r) return refused(r.refused);
  return { ok: true, entries: entryCount(r.after, 'records') };
}

/**
 * The columns every Webflow CMS export has, which hold an item's own details rather than its collection's fields: a
 * collection made for the file has no field for them, as one made in the editor for a Webflow collection wouldn't.
 */
const WEBFLOW_DETAILS = new Set([
  'Name',
  'Slug',
  'Collection ID',
  'Locale ID',
  'Item ID',
  'Archived',
  'Draft',
  'Created On',
  'Updated On',
  'Published On'
]);

/** A picture's whole web address, as a Webflow export gives an image field's: one ending in a picture's extension. */
const PICTURE_ADDRESS = /^https?:\/\/\S+\.(?:avif|gif|jpe?g|png|svg|webp)(?:[?#]\S*)?$/i;

/**
 * The field a column's cells want, as an author setting up a collection for the file would choose it: formatted text
 * when a cell is HTML (Webflow writes rich text as HTML), a picture when a cell is a picture's address, a yes or no
 * when every cell is true or false, and text otherwise. Labelled with the column's name, so Import's mapping finds it.
 */
function fieldFor(cells: string[], column: string, at: number): CollectionFieldSchema {
  const label = column.trim() || `Column ${at + 1}`;
  const filled = cells.map((c) => c.trim()).filter(Boolean);
  if (filled.some(isHtmlCell)) return { type: 'richtext', label, default: [] } as unknown as CollectionFieldSchema;
  // Any one picture's address makes it a picture's column: a damaged address in another row is then refused as a
  // picture's, as Import refuses it, rather than taken in as text.
  if (filled.some((c) => PICTURE_ADDRESS.test(c)))
    return { type: 'image', label, default: { src: '', alt: '' } } as unknown as CollectionFieldSchema;
  if (filled.length && filled.every((c) => /^(?:true|false)$/i.test(c)))
    return { type: 'boolean', label, default: false } as unknown as CollectionFieldSchema;
  return { type: 'string', label, default: '' } as unknown as CollectionFieldSchema;
}

/** The fields a collection made for Webflow export `table` has: one for each of its collection's own columns (fieldFor). */
export function webflowFields(table: RecordTable): Record<string, CollectionFieldSchema> {
  const own = table.columns
    .map((c, i) => ({ c, i }))
    .filter(({ c }) => !WEBFLOW_DETAILS.has(c.trim()))
    .slice(0, MAX_RECORD_FIELDS);
  return Object.fromEntries(
    own.map(({ c, i }, n) => [
      `f${n + 1}`,
      fieldFor(
        table.rows.map((r) => (typeof r[i] === 'string' ? r[i] : '')),
        c,
        i
      )
    ])
  );
}

/** The fields a collection made for Webflow export file `file` has (webflowFields), for its mutants to keep. */
export async function webflowCsvFields(file: string): Promise<Record<string, CollectionFieldSchema>> {
  const read = await readTable('csv', file, file);
  if ('refused' in read) throw new Error(`${file} can’t be read as a Webflow export: ${read.refused}`);
  return webflowFields(read.table);
}

/** What importing a Webflow CMS export brought, as the corpus manifest records it. */
export interface RecordsSummary {
  /** Whether Import takes the file for a Webflow export, by its header. */
  webflow: boolean;
  entries: number;
  published: number;
  drafts: number;
  /** Entries whose formatted text fields hold formatted text, read from the file's HTML. */
  richText: number;
  /** The pictures the plan would download, each address once: counted, never fetched. */
  pictures: number;
}

/**
 * Import a Webflow CMS export, CSV file `file`, as Import would (#5609): into a new collection with a field for each of
 * its collection's own columns that can take what they hold (fieldFor), mapped as Import's review suggests
 * (suggestMapping, which reads a Webflow export's name, slug, flags and dates), with checks 1 to 4. Each picture stands
 * in as a library image of its own, as the app adds a downloaded one, so nothing is fetched from Webflow's CDN.
 */
export async function checkWebflowCsv(
  file: string,
  label: string,
  /**
   * The collection's fields, as webflowFields made them for the file a mutant was made from: the fuzzer's mutants keep
   * their seed's fields, so a damaged cell meets the check of the field its column really is (a picture's, a yes or
   * no's) rather than turning the column into text. Without them, they are made for `file` itself.
   */
  fields?: Record<string, CollectionFieldSchema>
): Promise<{ refused: string } | { ok: true; summary: RecordsSummary; state: ProjectState }> {
  const started = performance.now();
  const refused = (why: string) => {
    expect(performance.now() - started, `reading ${label}`).toBeLessThan(READ_LIMIT_MS);
    return { refused: why };
  };
  const read = await readTable('csv', file, label);
  if ('refused' in read) return refused(read.refused);
  const { table } = read;
  const state = recordsProject(fields ?? webflowFields(table));
  const collection = state.collections.records;
  const r = importTable(state, table, suggestMapping(collection, table.columns), label, started);
  if ('refused' in r) return refused(r.refused);
  const entries = Object.values(r.after.collections.records.entries);
  const rich = Object.entries(collection.settings.fields ?? {})
    .filter(([, f]) => f.type === 'richtext')
    .map(([name]) => name);
  return {
    ok: true,
    summary: {
      webflow: isWebflowExport(table.columns),
      entries: entries.length,
      published: entries.filter((e) => e.draft === false).length,
      drafts: entries.filter((e) => e.draft !== false).length,
      richText: entries.filter((e) => rich.some((f) => Array.isArray(e.values?.[f]) && (e.values[f] as unknown[]).length > 0)).length,
      pictures: r.plan.pictures
    },
    state: r.after
  };
}

/** How many custom fields a collection takes (MAX_FIELDS, collections.ts). */
const MAX_RECORD_FIELDS = 30;

/** The engine's refusal of an entry's text longer than it takes (values.ts), which a sync doesn't cut to fit yet (#5577). */
const TEXT_TOO_LONG = /: text is too long: it (?:is longer than [\d,]+ characters|has more than \d+ paragraphs, headings and lists)\.$/;

/** Where a feed is served from, to the sync as to the reader. */
export const FEED_URL = 'https://feeds.example.com/corpus.xml';

const noImages: ImageFetcher = async () => {
  throw new Error('No picture is fetched in a sample sync.');
};

const SYNCED_AT = '2026-12-11T10:00:00.000Z';

/**
 * A feed reader for a run of cases: one canned web server answering every request with the case being read, so each
 * goes through the sync's own fetch, decoding and sniffing.
 */
export async function feedChecker() {
  let body: Buffer = Buffer.alloc(0);
  const web = await cannedWeb({
    '*': () => new Response(new Uint8Array(body), { status: 200, headers: { 'content-type': 'application/xml' } })
  });
  const project = applyOperations(createStarterState('business', 'Corpus', false), [
    { type: 'collection.create', collectionId: 'posts', name: 'Posts', route: '/posts/' },
    { type: 'source.upsert', sourceId: 'feed', name: 'Feed', adapter: 'feed', collectionId: 'posts', config: { url: FEED_URL } }
  ] as EditOperation[]).state;
  const source = project.sources!.feed;

  return async function checkFeed(bytes: Buffer, label: string): Promise<CaseOutcome> {
    body = bytes;
    const started = performance.now();
    const r = await runSync(
      {
        id: 1,
        adapter: 'feed',
        config: { url: FEED_URL },
        mapping: effectiveMapping('feed', undefined),
        secrets: {},
        known: {},
        mode: 'sample'
      },
      { adapters: ADAPTERS, fetchImage: noImages, safeFetch: web.fetch }
    );
    // Check 1: a sync that fails says why; one that fails with no reason met an error nothing expected.
    if (!r.ok) {
      if (r.code === 'failed' && !r.detail) throw new Error(`${label} failed the feed sync with no reason`);
      expect(performance.now() - started, `syncing ${label}`).toBeLessThan(READ_LIMIT_MS);
      return { refused: `${r.code}: ${r.detail ?? ''}` };
    }
    const plan = planSourceSync(project, source, r.records, SYNCED_AT);
    expect(performance.now() - started, `reading and planning ${label}`).toBeLessThan(READ_LIMIT_MS);
    const grant = { sourceSync: { sourceId: source.id, collectionId: plan.collectionId, provenance: plan.provenance } };
    // Each picture stands in as a library image of its own, as the sync adds them before its entries.
    const keys = [...plan.images.keys()];
    const assets = keys.map((_, i) => standInPicture(`feed${i}`, SYNCED_AT));
    const ids = new Map(keys.map((key, i) => [key, `a_feed${i}`]));
    const withPictures = applyOperations(project, checked(assets, label)).state;
    const ops = checked(syncOperations(plan, withPictures, ids), label);
    let after: ProjectState;
    try {
      after = applyOperations(withPictures, ops, grant).state;
    } catch (e) {
      // A record whose text is longer than an entry takes stops the whole sync, which says why, as the app's sync does
      // (sync.ts): #5577. Any other refusal by the engine is a plan it should never have made.
      if (e instanceof EngineError && TEXT_TOO_LONG.test(e.message))
        return { refused: `not synced (#5577): ${e.message.replace(/^Operation \d+ \([\w.]+\): /, '')}` };
      throw e;
    }
    noBlocking(withPictures, after, `syncing ${label}`);
    // Check 4: syncing the same feed again plans nothing.
    const again = planSourceSync(after, after.sources!.feed, r.records, SYNCED_AT);
    expect(planIsEmpty(again), `a second sync of ${label} plans changes`).toBe(true);
    return { ok: true, entries: entryCount(after, 'posts') };
  };
}
