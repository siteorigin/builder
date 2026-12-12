/**
 * Every file of the import corpus (#5558), imported through the harness: each passes every check an import must, and
 * brings what its manifest entry says. Each suite of small cases is read case by case with the lighter checks. A suite
 * kept out of the repository by its license is downloaded on the first run, so this file needs the network once.
 */
import { describe, expect, it } from 'vitest';
import { corpusCases, corpusManifest, corpusPath } from './helpers/import-corpus';
import { checkCase, importAndCheck } from './helpers/import-harness';

const manifest = corpusManifest();

describe('the import corpus', () => {
  for (const file of manifest.files)
    it(`imports ${file.suite ? `${file.suite}/` : ''}${file.path} as its manifest says`, { timeout: 180_000 }, async () => {
      const path = await corpusPath(manifest, file);
      const outcome = await importAndCheck(file.reader, path, file.known);
      if ('refused' in outcome) throw new Error(`The reader refused ${file.path}: ${outcome.refused}`);
      expect(outcome.summary).toEqual(file.expect);
    });

  for (const entry of manifest.cases)
    it(`reads every case of ${entry.suite}/${entry.path} without a crash`, { timeout: 600_000 }, async () => {
      const cases = corpusCases(entry);
      const refused: string[] = [];
      for (const c of cases) {
        const r = await checkCase(entry.reader, c.text, c.label);
        if ('refused' in r) refused.push(`${c.label}: ${r.refused}`);
      }
      expect({ cases: cases.length, refused: refused.length }, refused.slice(0, 20).join('\n')).toEqual(entry.expect);
    });
});
