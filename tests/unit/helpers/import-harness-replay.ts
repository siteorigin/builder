/**
 * The import corpus harness for connected sources (#5606): a source's recorded replies (a manifest `replays` entry),
 * served by a replay (import-replay.ts) and synced by the app's own sync (syncSource, sync.ts), with its worker run in
 * this process, its pictures fetched from the replay by the worker's own fetcher, and the project held by a session that
 * lands a batch whole or not at all. Every case starts from a new project synced from the set's baseline, and checks:
 *
 * 1. the sync ends with records, or fails saying why: never with the bare "could not be read", nor by crashing;
 * 2. a sync finishes within a time limit;
 * 3. what a sync writes adds no diagnostic that blocks saving, and lands in one batch;
 * 4. a second sync of the same replies, asked again with the hashes the project saved, plans nothing and fetches no
 *    picture again;
 * 5. a sync of replies where one record changed changes that record's entry, and no other, in one operation;
 * 6. with each of the replay's faults on the last request a sync makes of the changed replies (a 429 with Retry-After,
 *    a 500, a reply that never comes, a body cut off part way), the sync asks again and recovers (as check 5), or fails
 *    saying why;
 * 7. each of the set's variants (a page sent again, an empty page, a field that changed type, a deleted record) does
 *    what the manifest says.
 *
 * A sync that fails leaves the project exactly as it was: the same state, unchanged within, and revision, with nothing
 * written.
 */
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect } from 'vitest';
import type { AssetRecord, EntryDoc, ProjectState } from '@shared/types';
import type { SourceSyncResult } from '@shared/api';
import { validateOperation, type EditOperation } from '@shared/ops';
import { orderedEntries } from '@shared/collections';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { EngineError } from '@engine/tree';
import { sourceSyncRefusal } from '@engine/sources';
import { blocksSaving, introducedDiagnostics, validateState } from '@pipeline/validate';
import { createSyncRunner, syncFailureMessage, type SyncHandle, type SyncRunner } from '../../../src/main/sources/client';
import { ADAPTERS } from '../../../src/main/sources/adapters';
import { createFetchImage, SYNC_PICTURES } from '../../../src/main/sources/fetch-image';
import type { SyncReply, SyncRequest } from '../../../src/main/sources/protocol';
import { runSync } from '../../../src/main/sources/run';
import type { SecretStore } from '../../../src/main/sources/secrets';
import { readSecretNames, syncSource, type SyncDeps, type SyncSession } from '../../../src/main/sources/sync';
import { CORPUS, type CorpusReplay, type ReplayOutcome, type ReplayVariant } from './import-corpus';
import { crashed, HarnessFailure, READ_LIMIT_MS } from './import-harness';
import { replayServer, type Replay, type ReplayAsk, type ReplayFault } from './import-replay';

const SOURCE = 'replay';
const NAME = 'Replay';
const COLLECTION = 'posts';
const SYNCED_AT = '2026-12-11T10:00:00.000Z';
/**
 * How long past the time the same sync took without it a sync waits for a reply held back, as the runner's own limit
 * (the app's is five minutes): a source that paces its requests (Notion) reaches the one held back before it runs out.
 */
const TIMEOUT_MS = 1_000;

/** A secret's stand-in value, made from its name: what the source signs in with, and what a capture names `${secret:<name>}`. */
const secretValue = (name: string) => `replay-secret-${name}`;

/** Every operation checked as the session checks it, and what that check gives back. */
function checked(ops: EditOperation[], label: string): EditOperation[] {
  return ops.map((op) => {
    const v = validateOperation(op);
    if (!v.ok) throw new HarnessFailure(`${label} wrote an operation the session refuses: ${v.message}`);
    return v.op;
  });
}

/**
 * A project session held in memory, as a sync uses one: a batch is checked as the session checks it and lands whole,
 * or is refused with nothing written. Every batch sent is kept, landed or not.
 */
function memorySession(start: ProjectState, label: string) {
  let state = start;
  let revision = 1;
  const batches: Array<{ operations: EditOperation[]; landed: boolean }> = [];
  const session: SyncSession = {
    get state() {
      return state;
    },
    get revision() {
      return revision;
    },
    async apply(batch, opts) {
      const sent = { operations: batch.operations, landed: false };
      batches.push(sent);
      if (batch.expectedRevision !== undefined && batch.expectedRevision !== revision)
        return { ok: false, revision, error: { code: 'STALE_REVISION', message: 'The project changed.', recoverable: true } };
      const ops = checked(batch.operations, label);
      const refused = sourceSyncRefusal(ops, opts.sourceSync);
      if (refused) throw new HarnessFailure(`${label} wrote what its sync may not: ${refused}`);
      let after: ProjectState;
      try {
        after = applyOperations(state, ops, { sourceSync: opts.sourceSync }).state;
      } catch (e) {
        if (e instanceof EngineError && !crashed(e))
          return { ok: false, revision, error: { code: e.code, message: e.message, recoverable: true } };
        throw e;
      }
      expect(introducedDiagnostics(validateState(state), validateState(after)).filter(blocksSaving), `diagnostics ${label} added`).toEqual(
        []
      );
      state = after;
      revision++;
      sent.landed = true;
      return { ok: true, revision };
    },
    withImport: (fn) => fn()
  };
  return { session, batches };
}

/** The sync worker, run in this process by the code the real one runs, reading through the replay. */
function inProcessWorker(replay: Replay) {
  const requests: SyncRequest[] = [];
  const replies: SyncReply[] = [];
  const crashes: unknown[] = [];
  const running = new Set<Promise<unknown>>();
  // As the worker fetches a sync's pictures (worker.ts), on the replay's network.
  const fetchImage = createFetchImage(replay.safeFetch, { expect: SYNC_PICTURES });
  const spawn = (): SyncHandle => {
    const events = new EventEmitter();
    const abort = new AbortController();
    return {
      postMessage: (m: SyncRequest) => {
        requests.push(structuredClone(m));
        const run = runSync(m, {
          adapters: ADAPTERS,
          fetch: replay.fetch,
          safeFetch: replay.safeFetch,
          fetchImage,
          signal: abort.signal
        }).then(
          (reply: SyncReply) => {
            replies.push(reply);
            events.emit('message', reply);
          },
          (e: unknown) => {
            crashes.push(e);
            events.emit('exit', 1);
          }
        );
        running.add(run);
        void run.finally(() => running.delete(run));
      },
      on: (ev: string, l: (x: never) => void) => (events.on(ev, l as (x: unknown) => void), undefined),
      // The runner ends a sync it gave up on: its reads are stopped.
      kill: () => (abort.abort(), true)
    } as unknown as SyncHandle;
  };
  return { spawn, requests, replies, crashes, settled: () => Promise.all([...running]) };
}

/** Each entry of the collection by the external ID of the record it came from. */
function entriesOf(state: ProjectState): Map<string, EntryDoc> {
  const c = state.collections[COLLECTION];
  return new Map(Object.values(c?.entries ?? {}).map((e) => [String(e.source?.externalId), e]));
}

/** The collection's entries in the order the website lists them. */
const entryOrder = (state: ProjectState) => orderedEntries(state.collections[COLLECTION]!).map((e) => e.id);

/** An entry as the website shows it: without where it was synced from. */
const shown = (e: EntryDoc | undefined) => JSON.stringify(e ? { ...e, source: undefined } : e);

/** Whether a request fetched a picture, at any hop of its way: what a sync fetches only for a record that changed. */
const isPicture = (a: ReplayAsk) => /^image\//i.test(a.accept);

type Changes = { created: string[]; updated: string[]; unpublished: string[]; removed: string[] };

/** What a sync did to each entry, by its record's external ID. A change none of these name fails the case. */
function changesBetween(before: ProjectState, after: ProjectState, label: string): Changes {
  const was = entriesOf(before);
  const now = entriesOf(after);
  const out: Changes = { created: [], updated: [], unpublished: [], removed: [] };
  for (const [id, e] of now) {
    const old = was.get(id);
    if (!old) out.created.push(id);
    else if (JSON.stringify(old) === JSON.stringify(e)) continue;
    // Drafted, and nothing else about it changed.
    else if (old.draft !== true && JSON.stringify({ ...old, draft: true }) === JSON.stringify(e)) out.unpublished.push(id);
    else if (old.source?.contentHash !== e.source?.contentHash) out.updated.push(id);
    else throw new HarnessFailure(`${label} changed the entry of ${id} in a way a sync never says: ${JSON.stringify([old, e])}`);
  }
  for (const id of was.keys()) if (!now.has(id)) out.removed.push(id);
  for (const k of Object.keys(out) as Array<keyof Changes>) out[k].sort();
  return out;
}

type Landing = Exclude<ReplayOutcome, { refused: string }>;

export interface ReplayChecker {
  /** Checks 1 to 5: the baseline synced into a new project, the same replies again, then the changed ones. */
  checkSyncs(): Promise<void>;
  /** Check 6 for `fault`. */
  checkFault(fault: ReplayFault): Promise<void>;
  /** Check 7 for `variant`: false when the set has none, for the reason its manifest gives. */
  checkVariant(variant: ReplayVariant): Promise<boolean>;
  close(): Promise<void>;
}

/** A checker of the replies `entry` names, with a replay of its own; close it when done. */
export async function replayChecker(entry: CorpusReplay): Promise<ReplayChecker> {
  const label = `${entry.path}`;
  const project = applyOperations(
    createStarterState('business', 'Corpus', false),
    checked(
      [
        {
          type: 'collection.create',
          collectionId: COLLECTION,
          name: 'Posts',
          route: '/posts/',
          ...(entry.fields ? { fields: entry.fields } : {})
        },
        {
          type: 'source.upsert',
          sourceId: SOURCE,
          name: NAME,
          adapter: entry.adapter,
          collectionId: COLLECTION,
          config: entry.config,
          ...(entry.mapping ? { mapping: entry.mapping } : {}),
          ...(entry.removal ? { removal: entry.removal } : {})
        }
      ] as EditOperation[],
      label
    )
  ).state;
  const named = readSecretNames(project, project.sources![SOURCE]);
  if ('refused' in named) throw new HarnessFailure(`${label}’s settings name their secrets wrongly: ${named.refused}`);
  const secretValues = Object.fromEntries(named.names.map((n) => [n, secretValue(n)]));
  const values = Object.values(secretValues);
  const spoolRoot = mkdtempSync(join(tmpdir(), 'replay-spool-'));
  let replay: Replay;
  try {
    replay = await replayServer(join(CORPUS, entry.path), secretValues);
  } catch (e) {
    rmSync(spoolRoot, { recursive: true, force: true });
    throw e;
  }
  const worker = inProcessWorker(replay);
  const runner = createSyncRunner(worker.spawn);
  /** Every runner a case made, so a case that ran past its test's time is stopped before the next starts. */
  const runners = new Set<SyncRunner>([runner]);
  const secrets = {
    resolve: async (_project: string, names: readonly string[]) => Object.fromEntries(names.map((n) => [n, secretValue(n)])),
    values: async () => values
  } as unknown as SecretStore;

  /** A new project, and how a sync of it is made. */
  const start = (from = project) => {
    const { session, batches } = memorySession(from, label);
    const deps: SyncDeps = {
      session,
      runner,
      secrets,
      approvals: { approved: async () => true },
      spoolRoot,
      current: () => true,
      now: () => new Date(SYNCED_AT),
      importImage: async (img, known, createdAt) => {
        const hash = createHash('sha256').update(img.bytes).digest('hex');
        const same = known.find((a) => a.hash === hash);
        if (same) return { record: same, existing: true };
        const record = {
          id: `a_${hash.slice(0, 12)}`,
          name: img.name,
          file: `static/assets/picture-${hash.slice(0, 8)}${img.ext}`,
          mime: img.mime,
          bytes: img.bytes.length,
          hash,
          kind: 'image',
          createdAt
        } as AssetRecord;
        return { record, existing: false };
      }
    };
    /** The exchanges that fetched its baseline's pictures, each hop of the way. */
    return { session, batches, deps, pictures: new Set<number>() };
  };
  type Case = ReturnType<typeof start>;

  /** Every sync a case before this one left behind (one that ran past its test's time) ended, and its reads finished. */
  const reset = async () => {
    for (const r of runners) r.stop();
    replay.release();
    await worker.settled();
    worker.crashes.splice(0);
  };

  /** Sync `c` from capture `capture` of the set, with `fault` on its exchange at `at`. */
  const sync = async (c: Case, capture: string, fault?: { kind: ReplayFault; at: number; afterMs?: number }) => {
    replay.play(capture, fault);
    const before = {
      state: c.session.state,
      revision: c.session.revision,
      batches: c.batches.length,
      saved: JSON.stringify(c.session.state)
    };
    // A held reply is waited for as long as the same sync took without it, and a little more.
    const syncRunner = fault?.afterMs !== undefined ? createSyncRunner(worker.spawn, { timeoutMs: fault.afterMs + TIMEOUT_MS }) : runner;
    runners.add(syncRunner);
    const started = performance.now();
    let result: SourceSyncResult;
    try {
      result = await syncSource({ ...c.deps, runner: syncRunner }, SOURCE);
    } finally {
      // A reply held back ends, and the reads of a sync the runner gave up on finish, before the next sync starts.
      replay.release();
      await worker.settled();
    }
    const took = performance.now() - started;
    if (syncRunner !== runner) runners.delete(syncRunner);
    const what = `${label}: syncing ${capture}${fault ? ` with a ${fault.kind} at exchange ${fault.at}` : ''}`;
    // Check 1: a sync that crashes is no sync that says why.
    if (worker.crashes.length) {
      const e = worker.crashes.splice(0)[0];
      throw new Error(`${what} crashed the sync: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`, { cause: e });
    }
    expect(replay.unmatched, `requests ${what} made that ${capture} has no reply for`).toEqual([]);
    // What it fetched to its spool, its pictures, is gone once it ends, landed or not.
    expect(readdirSync(spoolRoot), `files ${what} left in its spool`).toEqual([]);
    // Check 2.
    expect(took, what).toBeLessThan(READ_LIMIT_MS);
    const batches = c.batches.slice(before.batches);
    if (!result.ok) {
      expect(result.message, `${what} failed without saying why`).not.toBe(syncFailureMessage(NAME, 'failed'));
      expect(result.code, `${what} stopped unexpectedly`).not.toBe('crashed');
      // Nothing written: the very project it started from, as it was.
      expect(c.session.state === before.state && c.session.revision === before.revision, `${what} failed, and changed the project`).toBe(
        true
      );
      expect(JSON.stringify(c.session.state) === before.saved, `${what} failed, and changed the project within`).toBe(true);
      expect(
        batches.filter((b) => b.landed),
        `${what} failed, and landed a batch`
      ).toEqual([]);
    } else expect(batches.filter((b) => b.landed).length, `${what} landed in more than one batch`).toBeLessThanOrEqual(1);
    return { result, before, batches, what, took };
  };
  type Synced = Awaited<ReturnType<typeof sync>>;

  /** Every exchange of `capture` was asked for, but those of `pictures`, which none was. */
  const everyExchangeAsked = (capture: string, what: string, pictures = new Set<number>()) => {
    const asked = new Set(replay.asked.map((a) => a.matched));
    const missed = replay
      .capture(capture)
      .flatMap((x, i) => (asked.has(i) || pictures.has(i) ? [] : [`${x.request.method} ${x.request.path}`]));
    expect(missed, `exchanges of ${capture} ${what} never asked for`).toEqual([]);
    expect(
      replay.asked.filter((a) => a.matched !== null && pictures.has(a.matched)).map((a) => a.url),
      `pictures ${what} fetched again`
    ).toEqual([]);
  };

  /** A new project, synced from the baseline: check 1, and how many entries it made. */
  const baseline = async () => {
    await reset();
    const c = start();
    const r = await sync(c, 'baseline.json');
    if (!r.result.ok) throw new Error(`${r.what} failed: ${r.result.message}`);
    everyExchangeAsked('baseline.json', 'its sync');
    expect(entriesOf(c.session.state).size, `entries ${r.what} made`).toBe(entry.expect.entries);
    expect(r.result.created, `entries ${r.what} says it made`).toBe(entry.expect.entries);
    for (const a of replay.asked) if (a.matched !== null && isPicture(a)) c.pictures.add(a.matched);
    return c;
  };

  /** That `r` landed, changing exactly what `want` says, as its counts say too. */
  const landed = (r: Synced, after: ProjectState, want: Landing) => {
    if (!r.result.ok) throw new Error(`${r.what} failed: ${r.result.message}`);
    const sorted = (ids?: string[]) => [...(ids ?? [])].sort();
    const changes = {
      created: sorted(want.created),
      updated: sorted(want.updated),
      unpublished: sorted(want.unpublished),
      removed: sorted(want.removed)
    };
    expect(changesBetween(r.before.state, after, r.what), `what ${r.what} changed`).toEqual(changes);
    const was = entriesOf(r.before.state);
    const kept = sorted(want.kept);
    // Those it keeps or removes are records it had synced that the source no longer sent.
    const reply = worker.replies.at(-1);
    if (!reply?.ok) throw new HarnessFailure(`${r.what} landed, with no records from its worker`);
    const sent = new Set(reply.records.map((x) => x.externalId));
    for (const id of [...kept, ...changes.removed])
      expect(was.has(id) && !sent.has(id), `${id}, which ${r.what} keeps or removes, synced before and gone from the source`).toBe(true);
    for (const id of kept) expect(shown(entriesOf(after).get(id)), `${id}, which ${r.what} keeps`).toBe(shown(was.get(id)));
    expect(
      {
        created: r.result.created,
        updated: r.result.updated,
        unpublished: r.result.unpublished,
        removed: r.result.removed,
        kept: r.result.kept,
        unchanged: r.result.unchanged
      },
      `what ${r.what} says it changed`
    ).toEqual({
      created: changes.created.length,
      updated: changes.updated.length,
      unpublished: changes.unpublished.length,
      removed: changes.removed.length,
      kept: kept.length,
      // Every record it had that is still there as it was.
      unchanged: was.size - changes.updated.length - changes.unpublished.length - changes.removed.length - kept.length
    });
  };

  /** That `r` changed the changed record's entry, what the website shows of it included, in one operation, and nothing else. */
  const changedAlone = (c: Case, r: Synced, order: string[]) => {
    landed(r, c.session.state, { updated: [entry.expect.changed] });
    if (r.result.ok) expect(r.result.reordered, `${r.what} reordered the entries`).toBeFalsy();
    const id = entry.expect.changed;
    expect(shown(entriesOf(c.session.state).get(id)), `${id}’s entry, which ${r.what} changed`).not.toBe(
      shown(entriesOf(r.before.state).get(id))
    );
    // Its entry's own change, with the pictures it brings, and nothing else.
    expect(
      r.batches
        .flatMap((b) => b.operations)
        .filter((op) => op.type !== 'asset.add')
        .map((op) => [op.type, (op as { entryId?: string }).entryId]),
      `operations ${r.what} wrote`
    ).toEqual([['entry.update', entriesOf(c.session.state).get(id)?.id]]);
    expect(entryOrder(c.session.state), `the order ${r.what} left the entries in`).toEqual(order);
  };

  /**
   * The last request for the source's records a sync of the changed replies makes, its pictures aside: a fault there
   * comes after every other page was read.
   */
  const lastChanged = () => {
    const at = replay.capture('changed.json').findLastIndex((x) => {
      const type = Object.entries(x.response.headers ?? {}).find(([h]) => h.toLowerCase() === 'content-type')?.[1] ?? '';
      return x.response.status >= 200 && x.response.status < 300 && !/^image\//i.test(type);
    });
    if (at < 0) throw new HarnessFailure(`${label}’s changed.json has no page of records to add a fault to.`);
    return at;
  };

  return {
    async checkSyncs() {
      const c = await baseline();
      // Check 4: the same replies again, asked again with what the project saved of them.
      const synced = c.session.state;
      const saved = Object.fromEntries([...entriesOf(synced)].map(([id, e]) => [id, e.source!.contentHash]));
      const same = await sync(c, 'baseline.json');
      if (!same.result.ok) throw new Error(`${same.what} again failed: ${same.result.message}`);
      everyExchangeAsked('baseline.json', 'a second sync', c.pictures);
      expect(worker.requests.at(-1)?.known, `the hashes ${same.what} again was sent`).toEqual(saved);
      expect(same.result, `what syncing ${label} again changed`).toMatchObject({
        created: 0,
        updated: 0,
        unpublished: 0,
        removed: 0,
        unchanged: entry.expect.entries
      });
      expect(same.result.reordered, `${same.what} again reordered the entries`).toBeFalsy();
      expect(same.batches, `batches ${same.what} again sent`).toEqual([]);
      expect(c.session.state === synced, `${same.what} again changed the project`).toBe(true);
      // Check 5: one record changed at the source changes its entry alone, in its place.
      const order = entryOrder(c.session.state);
      changedAlone(c, await sync(c, 'changed.json'), order);
    },

    async checkFault(kind) {
      const c = await baseline();
      const order = entryOrder(c.session.state);
      const at = lastChanged();
      // A reply that never comes is waited for past the time the same sync takes without it, from the same project.
      const afterMs = kind === 'timeout' ? (await sync(start(c.session.state), 'changed.json')).took : undefined;
      const r = await sync(c, 'changed.json', { kind, at, afterMs });
      expect(replay.injected, `${r.what}: the replay never gave its fault`).toBe(true);
      // Check 6: recovered by asking again, the change landed as it would have without the fault...
      if (r.result.ok) {
        expect(replay.asked.filter((a) => a.matched === at).length, `${r.what} landed without asking again`).toBeGreaterThan(1);
        return changedAlone(c, r, order);
      }
      // ...or failed saying what went wrong.
      if (kind === 'timeout') expect(r.result.code, r.what).toBe('timeout');
      if (kind === 'cut-off') expect(r.result.code, r.what).toBe('invalid');
      if (kind === '429' || kind === '500') expect(r.result.message, r.what).toMatch(new RegExp(`\\b${kind}\\b`));
    },

    async checkVariant(variant) {
      const v = entry.variants[variant];
      if ('skip' in v) return false;
      const c = await baseline();
      const r = await sync(c, v.replies);
      // Check 7.
      if ('refused' in v.expect) {
        if (r.result.ok) throw new Error(`${r.what} synced, where it should fail saying “${v.expect.refused}”.`);
        expect(r.result.message, r.what).toContain(v.expect.refused);
        if (v.expect.code) expect(r.result.code, r.what).toBe(v.expect.code);
      } else landed(r, c.session.state, v.expect);
      return true;
    },

    async close() {
      await reset();
      await replay.close();
      rmSync(spoolRoot, { recursive: true, force: true });
    }
  };
}
