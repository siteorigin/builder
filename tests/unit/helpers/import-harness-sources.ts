/**
 * The import corpus harness for records and feeds (#5558), which reach a project by their own paths rather than the
 * posts import's. Each case is read, planned and applied in memory, with the checks those paths share with the posts
 * harness (import-harness.ts):
 *
 * 1. the read ends with records, or a refusal saying why: never one of JavaScript's own errors, nor a sync that fails
 *    without a reason. A record whose text is longer than an entry takes stops a sync, as the app's sync is stopped,
 *    saying why (#5577);
 * 2. reading and planning finish within a time limit;
 * 3. applying the plan adds no diagnostic that blocks saving;
 * 4. the same feed again changes nothing: a second sync plans nothing. A file of records is only known again by a
 *    column mapped to the slug (a title alone never names an entry: record-import.ts), so for one with no such column
 *    this check is that importing it again adds each record again, as the review says it will.
 */
import { expect } from 'vitest';
import type { ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { validateOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { EngineError } from '@engine/tree';
import { blocksSaving, introducedDiagnostics, validateState } from '@pipeline/validate';
import { planRecordImport, recordCheckFailures, type RecordMapping, type RecordTarget } from '@pipeline/record-import';
import { MAX_RECORD_FILE_BYTES, readRecordTable, type RecordFormat } from '@shared/record-table';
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
  const read = await readTextFile(file, MAX_RECORD_FILE_BYTES);
  if (!read.ok) return refused(read.problem);
  let table;
  try {
    table = readRecordTable(label, read.text, format);
  } catch (e) {
    if (isRefusal(e)) return refused(e.message);
    throw new Error(`${label} crashed the ${format} reader: ${String(e)}`, { cause: e });
  }
  // A text field for each column after the first, as many as a collection takes: the rest are left out, as Import's
  // mapping leaves a column out.
  const mapped = table.columns.slice(1, 1 + MAX_RECORD_FIELDS);
  const fields = Object.fromEntries(mapped.map((c, i) => [`f${i + 1}`, { type: 'string', label: c || `Column ${i + 2}`, default: '' }]));
  const state = applyOperations(createStarterState('business', 'Corpus', false), [
    { type: 'collection.create', collectionId: 'records', name: 'Records', kind: 'structured', hasBody: false, route: '/records/', fields }
  ] as EditOperation[]).state;
  const mapping: RecordMapping = table.columns.map((_, i): RecordTarget | null =>
    i === 0 ? 'title' : i <= mapped.length ? `field:f${i}` : null
  );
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
  if (plan.problems.length) return refused(plan.problems.join(' '));
  const after = applyOperations(
    state,
    checked(
      plan.records.map((r) => r.op),
      label
    )
  ).state;
  noBlocking(state, after, `importing ${label}`);
  // Check 4: the same file again, skipping what is here. With no slug column nothing names an entry already here.
  const again = planRecordImport(after, 'records', table, mapping, 'skip');
  expect(again.problems, `importing ${label} again`).toEqual([]);
  const twice = applyOperations(
    after,
    checked(
      again.records.map((r) => r.op),
      label
    )
  ).state;
  const added = entryCount(twice, 'records') - entryCount(after, 'records');
  expect(added, `entries importing ${label} again added`).toBe(mapping.includes('slug') ? 0 : entryCount(after, 'records'));
  return { ok: true, entries: entryCount(after, 'records') };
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
    const assets = keys.map((key, i) => ({
      type: 'asset.add',
      asset: {
        id: `a_feed${i}`,
        name: `picture-${i}.jpg`,
        file: `static/assets/picture-${i}-1a2b3c4d.jpg`,
        mime: 'image/jpeg',
        bytes: 10,
        hash: `h${i}`,
        kind: 'image',
        createdAt: SYNCED_AT
      }
    })) as EditOperation[];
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
