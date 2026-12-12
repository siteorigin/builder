/**
 * Every file of the import corpus (#5558), imported through the harness: each passes every check an import must, and
 * brings what its manifest entry says. Each suite of small cases is read case by case with the lighter checks, and each
 * connected source's recorded replies are synced from a replay of them with every fault and variant (#5606). A suite
 * kept out of the repository by its license is downloaded on the first run, so this file needs the network once.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CORPUS, corpusCases, corpusManifest, corpusPath, plantedFor, REPLAY_VARIANTS } from './helpers/import-corpus';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readCsvTable } from '@shared/record-table';
import { checkCase, importAndCheck } from './helpers/import-harness';
import { checkRecords, checkWebflowCsv, feedChecker, type CaseOutcome } from './helpers/import-harness-sources';
import { checkWebflowPaste } from './helpers/import-harness-paste';
import { replayChecker, type ReplayChecker } from './helpers/import-harness-replay';
import { REPLAY_FAULTS } from './helpers/import-replay';
import { closeCannedWebs } from './safe-fetch-harness';

const manifest = corpusManifest();
afterAll(() => closeCannedWebs());

describe('the import corpus', () => {
  for (const file of manifest.files)
    it(
      `imports ${file.suite ? `${file.suite}/` : ''}${file.path}${file.address ? ` at ${file.address}` : ''} as its manifest says`,
      { timeout: 180_000 },
      async () => {
        const path = await corpusPath(manifest, file);
        const outcome =
          file.reader === 'webflow-csv'
            ? await checkWebflowCsv(path, file.path)
            : file.reader === 'webflow-paste'
              ? await checkWebflowPaste(path, file.path)
              : await importAndCheck(file.reader, path, file.known, plantedFor(manifest, file), file.address);
        if ('refused' in outcome) throw new Error(`The reader refused ${file.path}: ${outcome.refused}`);
        // The download offer is checked only for an entry that states it.
        const summary: Record<string, unknown> = { ...outcome.summary };
        if (!('offeredDownloads' in file.expect)) delete summary.offeredDownloads;
        expect(summary).toEqual(file.expect);
      }
    );

  for (const entry of manifest.cases)
    it(`reads every case of ${entry.suite}/${entry.path} without a crash`, { timeout: 600_000 }, async () => {
      const cases = corpusCases(entry);
      expect(cases.length, `cases found in ${entry.suite}/${entry.path}`).toBeGreaterThan(0);
      const refused: string[] = [];
      const checkFeed = entry.reader === 'feed' ? await feedChecker() : undefined;
      for (const c of cases) {
        const r: CaseOutcome | { ok: true } =
          entry.reader === 'web-page'
            ? await checkCase('web-page', c.text, c.label)
            : entry.reader === 'feed'
              ? await checkFeed!(readFileSync(c.file), c.label)
              : await checkRecords(entry.reader, c.file, c.label);
        if ('refused' in r) refused.push(`${c.label}: ${r.refused}`);
      }
      expect({ cases: cases.length, refused: refused.length }, refused.slice(0, 20).join('\n')).toEqual(entry.expect);
    });

  for (const entry of manifest.replays)
    describe(`the replies of ${entry.path}`, () => {
      let checker: ReplayChecker;
      beforeAll(async () => {
        checker = await replayChecker(entry);
      });
      afterAll(() => checker?.close());

      it('sync, plan nothing when synced again, and change only the entry of the one record that changed', () => checker.checkSyncs());

      for (const fault of REPLAY_FAULTS)
        it(`recover from a ${fault} on the last reply of a sync, or fail saying why and write nothing`, () => checker.checkFault(fault));

      for (const variant of REPLAY_VARIANTS)
        it.skipIf('skip' in entry.variants[variant])(`do what the manifest says with the ${variant} variant`, async () => {
          expect(await checker.checkVariant(variant)).toBe(true);
        });
    });

  it('reads csv-spectrum’s files as the suite says they read', () => {
    const dir = join(CORPUS, 'csv-spectrum');
    for (const name of readdirSync(join(dir, 'csvs'))) {
      const table = readCsvTable(name, readFileSync(join(dir, 'csvs', name), 'utf8'));
      const read = table.rows.map((r) => Object.fromEntries(table.columns.map((c, i) => [c, r[i] ?? ''])));
      let want = JSON.parse(readFileSync(join(dir, 'json', name.replace(/\.csv$/, '.json')), 'utf8'));
      // The suite's own answer for this file is wrong: a phone number the file doesn't have, and an object for a list.
      if (name === 'location_coordinates.csv') want = [{ ...want, 'Contact Phone Number': '2095257564' }];
      // The suite's file lost its CRLF line endings upstream, so its cell has a newline alone where the answer has CRLF.
      if (name === 'newlines_crlf.csv') want = JSON.parse(JSON.stringify(want).replaceAll('\\r\\n', '\\n'));
      expect(read, name).toEqual(want);
    }
  });
});
