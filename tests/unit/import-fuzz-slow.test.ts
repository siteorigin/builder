/**
 * The import fuzzer (#5558): broken copies of the import corpus, read by each import route's reader with the harness's
 * lighter checks. A broken file may be refused, as long as the refusal says why; it must never crash a reader, hang
 * it, or bring in anything that blocks saving.
 *
 * Every run uses a fixed seed, so it makes the same cases each time. A failure names the seed, the case, its mutations
 * and the file it wrote, which stays in `.tmp/import-fuzz/` to read; passing cases are removed. To run more cases, or
 * other ones:
 *
 *   IMPORT_FUZZ_RUNS=500 IMPORT_FUZZ_SEED=7 npx vitest run --project slow tests/unit/import-fuzz-slow.test.ts
 */
import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, join, relative } from 'node:path';
import { afterAll, describe, expect, it, onTestFailed } from 'vitest';
import { CORPUS, corpusManifest, corpusPath } from './helpers/import-corpus';
import { checkFile, type CorpusReader } from './helpers/import-harness';
import { checkRecords, feedChecker } from './helpers/import-harness-sources';
import { mutate, random, caseSeed, type SeedFormat } from './helpers/mutate';
import { closeCannedWebs } from './safe-fetch-harness';

const RUN_SEED = Number(process.env.IMPORT_FUZZ_SEED ?? 5558);
const RUNS = Number(process.env.IMPORT_FUZZ_RUNS ?? 40);
const ROOT = join(CORPUS, '..', '..');
const OUT = join(ROOT, '.tmp', 'import-fuzz', String(RUN_SEED));

type Reader = CorpusReader | 'csv' | 'json' | 'feed';

interface Seed {
  reader: Reader;
  format: SeedFormat;
  /** A file, or a folder for a folder reader, by its path from the repository; or a downloaded corpus file, by its manifest path. */
  path: string;
  download?: boolean;
}

const SEEDS: Seed[] = [
  { reader: 'wxr', format: 'xml', path: 'tests/unit/fixtures/posts-import/wordpress/export.xml' },
  { reader: 'wxr', format: 'xml', path: 'theme-preview.xml', download: true },
  { reader: 'wxr', format: 'xml', path: '64-block-test-data.xml', download: true },
  { reader: 'markdown-folder', format: 'markdown', path: 'tests/unit/fixtures/posts-import/markdown' },
  { reader: 'markdown-folder', format: 'markdown', path: 'tests/import-corpus/eleventy-base-blog/content/blog' },
  { reader: 'markdown-folder', format: 'markdown', path: 'tests/import-corpus/hugo-basic-example/content/post' },
  { reader: 'web-page', format: 'html', path: 'tests/import-corpus/fuzz-seeds/article.html' },
  { reader: 'feed', format: 'xml', path: 'tests/import-corpus/fuzz-seeds/feed.xml' },
  { reader: 'feed', format: 'xml', path: 'tests/import-corpus/feedparser/tests/wellformed/atom10/entry_source_contributor_multiple.xml' },
  { reader: 'csv', format: 'csv', path: 'tests/import-corpus/csv-spectrum/csvs/quotes_and_newlines.csv' },
  { reader: 'csv', format: 'csv', path: 'tests/import-corpus/csv-spectrum/csvs/utf8.csv' },
  { reader: 'json', format: 'json', path: 'tests/import-corpus/csv-spectrum/json/comma_in_quotes.json' },
  { reader: 'json', format: 'json', path: 'tests/import-corpus/csv-spectrum/json/utf8.json' }
];

/** Every file under `dir` a folder reader reads, by its path from the folder. */
const filesIn = (dir: string) =>
  readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((d) => d.isFile() && /\.(md|markdown|mdx|html?)$/i.test(d.name))
    .map((d) => relative(dir, join(d.parentPath, d.name)))
    .sort();

/** A seed's own run seed, so seeds of one format don't get the same cases: the run's seed mixed with the seed's path. */
const seedOf = (seed: Seed) => [...seed.path].reduce((h, c) => Math.imul(h ^ c.charCodeAt(0), 0x01000193) >>> 0, RUN_SEED ^ 0x811c9dc5);

async function seedPath(seed: Seed): Promise<string> {
  if (!seed.download) return join(ROOT, seed.path);
  const manifest = corpusManifest();
  const file = manifest.files.find((f) => f.path === seed.path);
  if (!file) throw new Error(`${seed.path} isn't in the corpus manifest`);
  return corpusPath(manifest, file);
}

rmSync(OUT, { recursive: true, force: true });
afterAll(() => closeCannedWebs());

describe('the import fuzzer', () => {
  for (const seed of SEEDS)
    it(`reads ${RUNS} broken copies of ${basename(seed.path)} (${seed.reader}) without a crash`, { timeout: 900_000 }, async () => {
      const source = await seedPath(seed);
      const folder = statSync(source).isDirectory();
      const files = folder ? filesIn(source) : [];
      const checkFeed = seed.reader === 'feed' ? await feedChecker() : undefined;
      const runSeed = seedOf(seed);
      let current = '';
      onTestFailed(() => console.error(`The import fuzzer stopped at ${current}`));
      const outcomes = { read: 0, refused: 0 };
      const mutations: Record<string, number> = {};

      for (let n = 0; n < RUNS; n++) {
        const dir = join(OUT, `${seed.reader}-${basename(seed.path)}`, String(n));
        mkdirSync(dir, { recursive: true });
        // A folder's case breaks one of its files, chosen by the case's own seed.
        const target = folder ? files[random(caseSeed(runSeed, n) ^ 0x5eed).int(files.length)] : basename(source);
        const original = readFileSync(folder ? join(source, target) : source);
        const m = mutate(original, seed.format, runSeed, n);
        let input: string;
        if (folder) {
          input = join(dir, basename(source));
          cpSync(source, input, { recursive: true });
          writeFileSync(join(input, target), m.bytes);
        } else {
          input = join(dir, target);
          writeFileSync(input, m.bytes);
        }
        for (const name of m.names) mutations[name] = (mutations[name] ?? 0) + 1;
        current = `case ${n} (IMPORT_FUZZ_SEED=${RUN_SEED}, case seed ${m.seed}: ${m.names.join(', ')}${folder ? ` on ${target}` : ''}), written to ${input}`;
        const label = `${basename(seed.path)} ${current}`;

        const r =
          seed.reader === 'feed'
            ? await checkFeed!(m.bytes, label)
            : seed.reader === 'csv' || seed.reader === 'json'
              ? await checkRecords(seed.reader, input, label)
              : await checkFile(seed.reader, input, label);
        outcomes['refused' in r ? 'refused' : 'read']++;
        rmSync(dir, { recursive: true, force: true });
      }
      console.info(`${basename(seed.path)}: ${outcomes.read} read, ${outcomes.refused} refused; mutations ${JSON.stringify(mutations)}`);
      // A fuzzer whose every case is refused tests only the refusal: some broken copies must still be read.
      if (RUNS >= 20) expect(outcomes.read, `broken copies of ${seed.path} read`).toBeGreaterThan(0);
    });
});
