/**
 * The import corpus's connected sources (#5606): each set of recorded replies the manifest names, synced through the
 * app's own sync from a replay of them (import-harness-replay.ts). Here each set is synced, synced again, synced with one
 * record changed, and synced with its last reply cut off part way; the slow suite (import-corpus-slow.test.ts) adds every
 * other fault and each of the set's variants.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { corpusManifest, CORPUS } from './helpers/import-corpus';
import { replayChecker, type ReplayChecker } from './helpers/import-harness-replay';
import { replySetProblems } from '../../scripts/import-corpus/scrub';

const manifest = corpusManifest();

describe('the import corpus’s connected sources', () => {
  it('has sets of replies for sources that page differently', () => {
    // A feed's one reply, and Ghost's pages by number.
    expect(manifest.replays.map((r) => r.adapter)).toEqual(expect.arrayContaining(['feed', 'ghost']));
  });

  for (const entry of manifest.replays)
    describe(entry.path, () => {
      let checker: ReplayChecker;
      beforeAll(async () => {
        checker = await replayChecker(entry);
      });
      afterAll(() => checker?.close());

      it('syncs, plans nothing when synced again, and changes only the entry of the one record that changed', () => checker.checkSyncs());

      it('writes nothing when the last reply of a sync is cut off part way', () => checker.checkFault('cut-off'));

      // As a recording is checked before it is kept (#5607): no credential but a placeholder, no address that expires,
      // no email address but a stand-in.
      it('is safe to commit', () => expect(replySetProblems(join(CORPUS, entry.path))).toEqual([]));
    });
});
