/**
 * Whether a recorded set of replies, scrubbed, still syncs as the live source did (#5607): each capture replayed
 * (tests/unit/helpers/import-replay.ts) through the same sync, signed in with stand-ins for its secrets as the corpus
 * harness signs in, with no request the set has no reply for, and the same outcome as its live sync. Writing over an
 * address, a cursor or an ID can change what a sync asks next, which only a replay shows.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SourceSyncResult } from '@shared/api';
import { createSyncRunner } from '../../src/main/sources/client';
import { createFetchImage, SYNC_PICTURES } from '../../src/main/sources/fetch-image';
import { readSecretNames, syncSource } from '../../src/main/sources/sync';
import { replayServer } from '../../tests/unit/helpers/import-replay';
import { entriesOf, type RecordedCapture } from './recorder';
import { importImage, inProcessWorker, plainSession, secretStore, SOURCE, sourceProject, type SourceSettings } from './sync-rig';

/** What a sync did, as its result counts it, or why it failed. */
const outcome = (r: SourceSyncResult) =>
  r.ok
    ? `created ${r.created}, updated ${r.updated}, unpublished ${r.unpublished}, removed ${r.removed}, kept ${r.kept}`
    : `failed (${r.code})`;

/** Why the set in `dir` does not replay as `recorded` synced live: empty when it does. */
export async function replayProblems(dir: string, s: SourceSettings, recorded: readonly RecordedCapture[]): Promise<string[]> {
  const problems: string[] = [];
  const project = sourceProject(s, (m) => new Error(m));
  const named = readSecretNames(project, project.sources![SOURCE]);
  if ('refused' in named) return [named.refused];
  const standIns = Object.fromEntries(named.names.map((n) => [n, `replay-secret-${n}`]));
  const replay = await replayServer(dir, standIns);
  const worker = inProcessWorker({
    fetch: replay.fetch,
    safeFetch: replay.safeFetch,
    fetchImage: createFetchImage(replay.safeFetch, { expect: SYNC_PICTURES })
  });
  const runner = createSyncRunner(worker.spawn);
  const spoolRoot = mkdtempSync(join(tmpdir(), 'verify-spool-'));
  try {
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
    runner.stop();
    replay.release();
    await worker.settled();
    await replay.close();
    rmSync(spoolRoot, { recursive: true, force: true });
  }
  return problems;
}
