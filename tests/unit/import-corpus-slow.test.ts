/**
 * Every file of the import corpus (#5558), imported through the harness: each passes every check an import must, and
 * brings what its manifest entry says. A suite kept out of the repository by its license is downloaded on the first
 * run, so this file needs the network once.
 */
import { describe, expect, it } from 'vitest';
import { corpusManifest, corpusPath } from './helpers/import-corpus';
import { importAndCheck } from './helpers/import-harness';

const manifest = corpusManifest();

describe('the import corpus', () => {
  for (const file of manifest.files)
    it(`imports ${file.suite ? `${file.suite}/` : ''}${file.path} as its manifest says`, { timeout: 180_000 }, async () => {
      const path = await corpusPath(manifest, file);
      const outcome = await importAndCheck(file.reader, path, file.known);
      if ('refused' in outcome) throw new Error(`The reader refused ${file.path}: ${outcome.refused}`);
      expect(outcome.summary).toEqual(file.expect);
    });
});
