/**
 * A connected source's sync as the import corpus runs it (#5606, #5607): the app's own sync (syncSource) of one source
 * into a collection of a new project, its worker run in this process by the code the real one runs (runSync), reading
 * through whatever fetch and safe-fetch it is given: a replay of recorded replies (tests/unit/helpers/import-harness-replay.ts)
 * or the live source being recorded (recorder.ts).
 */
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import type { AssetRecord, ProjectState } from '@shared/types';
import { validateOperation, type EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { EngineError } from '@engine/tree';
import { ADAPTERS } from '../../src/main/sources/adapters';
import type { SyncHandle } from '../../src/main/sources/client';
import type { SyncReply, SyncRequest } from '../../src/main/sources/protocol';
import { runSync, type RunDeps } from '../../src/main/sources/run';
import type { SecretStore } from '../../src/main/sources/secrets';
import type { SyncDeps, SyncSession } from '../../src/main/sources/sync';

/** The source's ID, its name, and the collection it syncs into. */
export const SOURCE = 'replay';
export const NAME = 'Replay';
export const COLLECTION = 'posts';

/** A source's settings as the corpus names them: a manifest `replays` entry's, or a recording's. */
export interface SourceSettings {
  adapter: string;
  config: Record<string, unknown>;
  mapping?: Record<string, unknown>;
  removal?: 'unpublish' | 'remove' | 'keep';
  fields?: Record<string, unknown>;
}

/** Every operation checked as the session checks it, and what that check gives back; one refused is `fail`'s error. */
function checkedOps(ops: EditOperation[], fail: (message: string) => Error): EditOperation[] {
  return ops.map((op) => {
    const v = validateOperation(op);
    if (!v.ok) throw fail(v.message);
    return v.op;
  });
}

/** A new project with a collection to sync into and the source, set up as `s` says. */
export function sourceProject(s: SourceSettings, fail: (message: string) => Error): ProjectState {
  return applyOperations(
    createStarterState('business', 'Corpus', false),
    checkedOps(
      [
        { type: 'collection.create', collectionId: COLLECTION, name: 'Posts', route: '/posts/', ...(s.fields ? { fields: s.fields } : {}) },
        {
          type: 'source.upsert',
          sourceId: SOURCE,
          name: NAME,
          adapter: s.adapter,
          collectionId: COLLECTION,
          config: s.config,
          ...(s.mapping ? { mapping: s.mapping } : {}),
          ...(s.removal ? { removal: s.removal } : {})
        }
      ] as EditOperation[],
      (m) => fail(`the source’s settings are refused: ${m}`)
    )
  ).state;
}

/** The sync worker, run in this process by the code the real one runs, reading through `net`. */
export function inProcessWorker(net: Omit<RunDeps, 'adapters' | 'signal'>) {
  const requests: SyncRequest[] = [];
  const replies: SyncReply[] = [];
  const crashes: unknown[] = [];
  const running = new Set<Promise<unknown>>();
  const spawn = (): SyncHandle => {
    const events = new EventEmitter();
    const abort = new AbortController();
    return {
      postMessage: (m: SyncRequest) => {
        requests.push(structuredClone(m));
        const run = runSync(m, { ...net, adapters: ADAPTERS, signal: abort.signal }).then(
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

/** A secret store that signs in with `values`, each by its name. */
export const secretStore = (values: Readonly<Record<string, string>>): SecretStore =>
  ({
    resolve: async (_project: string, names: readonly string[]) => Object.fromEntries(names.map((n) => [n, values[n] ?? ''])),
    values: async () => Object.values(values)
  }) as unknown as SecretStore;

/** A picture brought into the library as a record named by its bytes' hash: the same bytes are the same record. */
export const importImage: SyncDeps['importImage'] = async (img, known, createdAt) => {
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
};

/** A project session held in memory, without the harness's checks: a batch lands whole, or is refused with nothing written. */
export function plainSession(start: ProjectState): SyncSession {
  let state = start;
  let revision = 1;
  return {
    get state() {
      return state;
    },
    get revision() {
      return revision;
    },
    async apply(batch, opts) {
      if (batch.expectedRevision !== undefined && batch.expectedRevision !== revision)
        return { ok: false, revision, error: { code: 'STALE_REVISION', message: 'The project changed.', recoverable: true } };
      try {
        const ops = checkedOps(batch.operations, (m) => new EngineError('INVALID_ARGUMENT', m));
        state = applyOperations(state, ops, { sourceSync: opts.sourceSync }).state;
      } catch (e) {
        if (e instanceof EngineError) return { ok: false, revision, error: { code: e.code, message: e.message, recoverable: true } };
        throw e;
      }
      revision++;
      return { ok: true, revision };
    },
    withImport: (fn) => fn()
  };
}
