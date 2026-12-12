/**
 * Whether a recorded set of replies, scrubbed, still syncs as the live source did (#5607): each capture replayed
 * (tests/unit/helpers/import-replay.ts) through the same sync, signed in with stand-ins for its secrets as the corpus
 * harness signs in: each of its exchanges asked once, as the live sync asked each, none it has no reply for, and the
 * same outcome. Writing over an address, a cursor or an ID can change what a sync asks next, which only a replay shows.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SourceSyncResult } from '@shared/api';
import { createSyncRunner, type SyncRunner } from '../../src/main/sources/client';
import { createFetchImage, SYNC_PICTURES } from '../../src/main/sources/fetch-image';
import { readSecretNames, syncSource } from '../../src/main/sources/sync';
import { replayServer, type Replay } from '../../tests/unit/helpers/import-replay';
import { entriesOf, type RecordedCapture } from './recorder';
import { importImage, inProcessWorker, plainSession, secretStore, SOURCE, sourceProject, type SourceSettings } from './sync-rig';

/** What a sync did, as its result counts it, or why it failed. */
const outcome = (r: SourceSyncResult) =>
  r.ok
    ? `created ${r.created}, updated ${r.updated}, unpublished ${r.unpublished}, removed ${r.removed}, kept ${r.kept}`
    : `failed (${r.code})`;

/**
 * Why the set in `dir` does not replay as `recorded` synced live (empty when it does), and each capture as it replayed:
 * what the set's manifest entry says it does, since writing over a record's text can change an ID made from it.
 */
export async function replayProblems(
  dir: string,
  s: SourceSettings,
  recorded: readonly RecordedCapture[]
): Promise<{ problems: string[]; replayed: RecordedCapture[] }> {
  const problems: string[] = [];
  const replayed: RecordedCapture[] = [];
  const project = sourceProject(s, (m) => new Error(m));
  const named = readSecretNames(project, project.sources![SOURCE]);
  if ('refused' in named) return { problems: [named.refused], replayed };
  const standIns = Object.fromEntries(named.names.map((n) => [n, `replay-secret-${n}`]));
  const spoolRoot = mkdtempSync(join(tmpdir(), 'verify-spool-'));
  let replay: Replay | undefined;
  let runner: SyncRunner | undefined;
  let worker: ReturnType<typeof inProcessWorker> | undefined;
  try {
    replay = await replayServer(dir, standIns);
    worker = inProcessWorker({
      fetch: replay.fetch,
      safeFetch: replay.safeFetch,
      fetchImage: createFetchImage(replay.safeFetch, { expect: SYNC_PICTURES })
    });
    runner = createSyncRunner(worker.spawn);
    let base = project;
    for (const c of recorded) {
      replay.play(`${c.name}.json`);
      const session = plainSession(base);
      const r = await syncSource(
        {
          session,
          runner,
          secrets: secretStore(standIns),
          approvals: { approved: async () => true },
          spoolRoot,
          current: () => true,
          importImage
        },
        SOURCE
      );
      await worker.settled();
      for (const u of replay.unmatched) problems.push(`${c.name}.json has no reply for ${u}`);
      // Every exchange asked once: one asked again, or never, is a sync that went another way than the live one.
      const times = replay.capture(`${c.name}.json`).map((_, i) => replay!.asked.filter((a) => a.matched === i).length);
      times.forEach(
        (n, i) =>
          n !== 1 && problems.push(`${c.name}.json’s exchange ${i} was asked ${n} times in its replay, where the live sync asked it once`)
      );
      replayed.push({ name: c.name, heard: [], result: r, state: session.state });
      if (outcome(r) !== outcome(c.result))
        problems.push(`${c.name}.json replays as ${outcome(r)}${r.ok ? '' : `: ${r.message}`}, where the live sync ${outcome(c.result)}`);
      if (c === recorded[0]) {
        if (!r.ok) break;
        if (entriesOf(session.state).size !== entriesOf(c.state).size)
          problems.push(
            `baseline.json replays as ${entriesOf(session.state).size} entries, where the live sync made ${entriesOf(c.state).size}`
          );
        base = session.state;
      }
    }
  } finally {
    runner?.stop();
    replay?.release();
    await worker?.settled();
    await replay?.close();
    rmSync(spoolRoot, { recursive: true, force: true });
  }
  return { problems, replayed };
}
