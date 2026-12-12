/**
 * The WordPress seed grown to the import's limits (#5613): its export, dump and backup, made at test time by the scale
 * generator (helpers/import-scale.ts) and imported through the corpus harness with every check. Each brings 1,000 posts
 * and 200 pages and says what it left out, which importing it again brings (#3652). The backup also brings more than
 * 1,000 pictures, takes a picture 8,000 pixels wide under the size limit and refuses one over it, both read past a member
 * of more than 2 GiB.
 */
import { mkdirSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { planPostImport } from '../../src/main/posts-import/plan';
import { corpusManifest } from './helpers/import-corpus';
import { importAndCheck, today, type ImportSummary } from './helpers/import-harness';
import { readWhole } from './helpers/import-harness-files';
import { LARGE, makeScaleSeeds, VIDEO, type ScaleSeeds } from './helpers/import-scale';

const SCRATCH = resolve(__dirname, '..', '..', '.tmp', 'import-scale');
const { planted } = corpusManifest();
let dir: string;
let seeds: ScaleSeeds;

beforeAll(async () => {
  mkdirSync(SCRATCH, { recursive: true });
  dir = mkdtempSync(join(SCRATCH, 'run-'));
  seeds = await makeScaleSeeds(dir);
}, 120_000);
afterAll(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
});

const MENU = '1 other item (“Main”): only posts and pages are imported.';
const leftOut = (source: string) => [
  MENU,
  `101 more posts: an import brings at most 1,000 new ones. Import the same ${source} again afterwards to bring the rest.`,
  `12 more pages: an import brings at most 200 new ones. Import the same ${source} again afterwards to bring the rest.`
];

/**
 * What the first import brings, and what importing the same file again brings. The export and the dump link every
 * picture by the old site's address: the 1,202 added and the seed's 13. The backup holds them, but for the seed's 3
 * missing ones and the picture over the size limit.
 */
const EXPECT: Record<keyof ScaleSeeds, { summary: ImportSummary; rest: ImportSummary[] }> = {
  export: {
    summary: { posts: 1000, pages: 200, pictures: 0, missingPictures: 1114, offeredDownloads: 0, skipped: leftOut('export') },
    rest: [{ posts: 101, pages: 12, pictures: 0, missingPictures: 101, offeredDownloads: 0, skipped: [MENU] }]
  },
  dump: {
    summary: { posts: 1000, pages: 200, pictures: 0, missingPictures: 1114, offeredDownloads: 0, skipped: leftOut('dump') },
    rest: [{ posts: 101, pages: 12, pictures: 0, missingPictures: 101, offeredDownloads: 0, skipped: [MENU] }]
  },
  backup: {
    summary: { posts: 1000, pages: 200, pictures: 1107, missingPictures: 4, offeredDownloads: 0, skipped: leftOut('backup') },
    rest: [{ posts: 101, pages: 12, pictures: 101, missingPictures: 0, offeredDownloads: 0, skipped: [MENU] }]
  }
};

describe('the WordPress seed at the import’s limits', () => {
  for (const [which, reader] of [
    ['export', 'wxr'],
    ['dump', 'file'],
    ['backup', 'file']
  ] as const)
    it(`imports the grown ${which} in two goes, the second bringing what the first left out`, { timeout: 600_000 }, async () => {
      const outcome = await importAndCheck(reader, seeds[which], {}, planted.values);
      if ('refused' in outcome) throw new Error(`The grown ${which} was refused: ${outcome.refused}`);
      expect({ summary: outcome.summary, rest: outcome.rest }).toEqual(EXPECT[which]);
    });

  it('takes the large picture and refuses the one over the size limit, both past 2 GiB in the backup', { timeout: 300_000 }, async () => {
    expect(statSync(seeds.backup).size).toBeGreaterThan(VIDEO.size);
    expect(VIDEO.size).toBeGreaterThan(2 ** 31);
    const state = createStarterState('business', 'Corpus', false);
    const plan = planPostImport(state, await readWhole(seeds.backup, state), today);
    const taken = plan.media.filter((m) => m.path?.endsWith(`/${LARGE.taken}`));
    expect(taken).toHaveLength(1);
    // Its stamp starts with where its member is in the backup.
    expect(Number(taken[0]!.stamp?.split(':')[0])).toBeGreaterThan(2 ** 31);
    expect(plan.missing.filter((m) => m.ref?.endsWith(`/${LARGE.refused}`)).map((m) => m.problem)).toEqual([
      'it is 28 MB, and an import takes pictures up to 25 MB: add it in Assets'
    ]);
  });
});
