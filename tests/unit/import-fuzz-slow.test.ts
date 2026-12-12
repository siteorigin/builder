/**
 * The import fuzzer (#5558): every seed of the import corpus, and a backup, ZIP file and dump of each kind Import takes,
 * changed by the seeded mutator (helpers/import-mutator.ts) and imported through the harness. Each mutant must end in
 * an import or a refusal that says why, within the time limit, adding nothing that blocks saving, and writing nothing
 * beside the file. The whole files of the corpus get six mutants each, each suite of small cases one per case, and the
 * archives a dozen each.
 *
 * The run's seed is fixed (IMPORT_FUZZ_SEED, 5558 unless set), and each mutant's comes from it and the mutant's ID, so a
 * run makes the same mutants every time. A mutant that fails keeps its input in `.tmp/import-fuzz/<seed>/`, and the
 * failure names its ID, seed and mutation: `IMPORT_FUZZ_ONLY=<id>` runs that mutant alone.
 */
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, extname, join, relative, resolve, sep } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { corpusCases, corpusManifest, corpusPath, type CorpusFile } from './helpers/import-corpus';
import { checkCase, checkFile } from './helpers/import-harness';
import { savedFile } from './helpers/import-harness-address';
import { checkRecords, checkWebflowCsv, feedChecker, webflowCsvFields } from './helpers/import-harness-sources';
import { checkWebflowPaste } from './helpers/import-harness-paste';
import { checkImport, listing } from './helpers/import-harness-files';
import type { ImportKind } from '../../src/main/import-kind';
import {
  caseSeed,
  mutate,
  mutateZip,
  MUTATIONS,
  seededRandom,
  writeZip,
  ZIP_MUTATIONS,
  type Mutant,
  type MutantFormat,
  type ZipFileEntry
} from './helpers/import-mutator';
import { backupFiles, databaseDump, duplicatorDaf } from './duplicator-fixture';
import { siteFiles, wpress } from './fixtures/wpress';
import { closeCannedWebs } from './safe-fetch-harness';

const RUN = Number(process.env.IMPORT_FUZZ_SEED ?? 5558);
const ONLY = process.env.IMPORT_FUZZ_ONLY;
const ROOT = resolve(__dirname, '..', '..');
/** This run's mutants, under its seed: a folder of its own, so two runs at once never remove each other's evidence. */
const OUT = join(ROOT, '.tmp', 'import-fuzz', String(RUN), `${process.pid}-${Date.now().toString(36)}`);
const SCRATCH = join(ROOT, '.tmp', 'import-fuzz-scratch', String(process.pid));

/** How many mutants each whole file of the corpus gets, and each archive made here. */
const PER_FILE = 6;
const PER_ARCHIVE = 12;

rmSync(SCRATCH, { recursive: true, force: true });
mkdirSync(SCRATCH, { recursive: true });
afterAll(async () => {
  await closeCannedWebs();
  rmSync(SCRATCH, { recursive: true, force: true });
  // Nothing kept when nothing failed.
  if (existsSync(OUT) && !readdirSync(OUT).length) rmSync(OUT, { recursive: true, force: true });
});

/** What a group of mutants came to: how many were imported, how many refused, and every failure in full. */
interface Tally {
  imported: number;
  refused: number;
  failures: string[];
}
const tally = (): Tally => ({ imported: 0, refused: 0, failures: [] });

/** A mutant's ID as a folder name. */
const folderName = (id: string) => id.replace(/[^\w.-]+/g, '_').slice(-120);

/** The command that runs mutant `id` alone. */
const replay = (id: string) =>
  `IMPORT_FUZZ_SEED=${RUN} IMPORT_FUZZ_ONLY='${id}' npx vitest run --project slow tests/unit/import-fuzz-slow.test.ts`;

/** How many mutants ran: with IMPORT_FUZZ_ONLY, one, or its ID matched none (a typo, say) and the run fails. */
let ran = 0;
afterAll(() => {
  if (ONLY) expect(ran, `mutants IMPORT_FUZZ_ONLY='${ONLY}' names`).toBe(1);
});

/** Whether a group whose IDs all start with `prefix` has a mutant to run: every group does, unless one is asked for. */
const wanted = (prefix: string) => !ONLY || ONLY.startsWith(prefix);

/**
 * Run one mutant: `make` builds it from its seed's random numbers, `stage` puts it in a folder of its own (by default
 * as file `name`) and says what to import, and `check` imports that. Check 6 holds for every mutant: the folder holds
 * the same after the check as before it. The folder is removed when the check passes and kept, named in the failure,
 * when it doesn't.
 */
async function trial(
  t: Tally,
  id: string,
  make: (rng: ReturnType<typeof seededRandom>) => Mutant & { zipMutation?: string },
  name: string,
  check: (path: string, bytes: Buffer) => Promise<{ refused: string } | { ok: true }>,
  stage: (dir: string, bytes: Buffer) => string = (dir, bytes) => {
    writeFileSync(join(dir, name), bytes);
    return join(dir, name);
  }
): Promise<void> {
  if (ONLY && id !== ONLY) return;
  ran++;
  const seed = caseSeed(RUN, id);
  const m = make(seededRandom(seed));
  const dir = join(OUT, folderName(id));
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const path = stage(dir, m.bytes);
  // Which mutant is being read, kept until it has been: a reader that never returns stops the run with no failure to
  // report, and this names the mutant it was reading and how to run it alone.
  const reading = join(OUT, 'reading.txt');
  writeFileSync(reading, `${id}\nrun ${RUN}, seed ${seed}, ${m.zipMutation ?? m.mutation}\ninput: ${path}\nreplay: ${replay(id)}\n`);
  try {
    const before = listing(dir);
    const r = await check(path, m.bytes);
    // Check 6.
    expect(listing(dir), `files in or beside ${id} after reading it`).toEqual(before);
    if ('refused' in r) t.refused++;
    else t.imported++;
    rmSync(dir, { recursive: true, force: true });
  } catch (e) {
    t.failures.push(
      `${id} (run ${RUN}, seed ${seed}, ${m.zipMutation ?? m.mutation}): ${e instanceof Error ? (e.stack ?? e.message) : String(e)}\n` +
        `  input: ${path}\n  replay: ${replay(id)}`
    );
  } finally {
    rmSync(reading, { force: true });
  }
}

/** The failures of `t`, all named, if there are any. */
const noFailures = (t: Tally) => expect(t.failures.length, `${t.failures.length} mutants failed:\n\n${t.failures.join('\n\n')}`).toBe(0);

/** The mutation the `n`th mutant of a seed gets: each of its format's in turn, from a place its ID picks. */
const nth = (format: MutantFormat, id: string, n: number) => {
  const all = MUTATIONS[format];
  return all[(caseSeed(RUN, id) + n) % all.length]!;
};

const formatOf = (path: string): MutantFormat =>
  (({
    '.xml': 'xml',
    '.html': 'html',
    '.htm': 'html',
    '.json': 'json',
    '.csv': 'csv',
    '.md': 'markdown',
    '.markdown': 'markdown',
    '.mdx': 'markdown',
    '.sql': 'sql'
  })[extname(path).toLowerCase()] as MutantFormat | undefined) ?? 'binary';

/** The files under `dir` whose names match `pattern`, by their paths in it with forward slashes, in order. */
const filesIn = (dir: string, pattern: RegExp) =>
  readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((d) => d.isFile() && pattern.test(d.name))
    .map((d) => relative(dir, join(d.parentPath, d.name)).split(sep).join('/'))
    .sort();

/**
 * A copy of a folder with one of its files mutated, read as the folder: a Markdown folder's post, read for posts, or a
 * website's page, given to Import whole (#5596).
 */
async function folderMutant(t: Tally, file: CorpusFile, path: string, id: string, n: number, site: boolean): Promise<void> {
  const format: MutantFormat = site ? 'html' : 'markdown';
  const files = filesIn(path, site ? /\.html?$/i : /\.(?:md|markdown|mdx)$/i);
  const at = files[caseSeed(RUN, id) % files.length]!;
  await trial(
    t,
    id,
    (rng) => mutate(readFileSync(join(path, at)), format, rng, nth(format, `${file.suite}/${file.path}`, n)),
    'folder',
    (folder) => checkFile(site ? 'file' : 'markdown-folder', folder, `${id} (${at})`),
    // The folder, copied, with the mutant in its file's place.
    (dir, bytes) => {
      const folder = join(dir, 'folder');
      cpSync(path, folder, { recursive: true });
      writeFileSync(join(folder, at), bytes);
      return folder;
    }
  );
}

/**
 * A copy of a site's saved files with the page at a seed's address mutated (#5608), read by that address: its
 * stylesheets and pictures fetched and downloaded from the copy as the app fetches them.
 */
async function addressMutant(t: Tally, file: CorpusFile, path: string, name: string, id: string, n: number): Promise<void> {
  const address = file.address!;
  const page = relative(path, savedFile(path, address));
  await trial(
    t,
    id,
    (rng) => mutate(readFileSync(join(path, page)), 'html', rng, nth('html', name, n)),
    'site',
    (site) => checkFile('web-address', site, `${id} (${page})`, address),
    // The site, copied, with the mutant in its page's place.
    (dir, bytes) => {
      const site = join(dir, 'site');
      cpSync(path, site, { recursive: true });
      writeFileSync(join(site, page), bytes);
      return site;
    }
  );
}

/** A small website, as a ZIP file of one holds it. */
const SITE: ZipFileEntry[] = [
  {
    name: 'bakery/index.html',
    data: Buffer.from(
      '<!DOCTYPE html><html><head><title>Bakery</title><link rel="stylesheet" href="css/site.css"></head><body><h1>Bakery</h1><p>Fresh bread <a href="about.html">daily</a>.</p><img src="images/logo.png" alt="Logo"></body></html>'
    )
  },
  {
    name: 'bakery/about.html',
    data: Buffer.from('<!DOCTYPE html><html><head><title>About</title></head><body><h1>About us</h1><p>Since 1990.</p></body></html>')
  },
  { name: 'bakery/css/site.css', data: Buffer.from('body { font-family: serif; } h1 { color: #333; }') },
  { name: 'bakery/images/logo.png', data: Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex') }
];

/**
 * The reference content's website (#5596), as a ZIP file of its folder holds it: every file of the site Eleventy built,
 * under one folder named for the site.
 */
const referenceSite = (): ZipFileEntry[] => {
  const dir = join(ROOT, 'tests', 'import-corpus', 'website', 'site', 'hillside-notes.example.com');
  return filesIn(dir, /./).map((name) => ({ name: `hillside-notes/${name}`, data: readFileSync(join(dir, name)) }));
};

/** A WordPress export packed in a ZIP file with its uploads (#3702). */
const zippedExport = (): ZipFileEntry[] => [
  { name: 'export/site.WordPress.2026-12-01.xml', data: readFileSync(join(__dirname, 'fixtures/posts-import/wordpress/export.xml')) },
  { name: 'export/uploads/2026/01/a.jpg', data: Buffer.from('ffd8ffe000104a464946', 'hex') }
];

interface ArchiveSeed {
  label: string;
  /** The name its mutants are given: Import tells a file by what it holds, but a reader may name it by its extension. */
  name: string;
  /** The seed itself, which Import must take as `kind`, so its mutants start from a file that goes all the way through. */
  bytes: () => Buffer;
  kind: ImportKind['kind'];
  mutant: (rng: ReturnType<typeof seededRandom>, n: number) => Mutant & { zipMutation?: string };
}

/**
 * A seed held as a ZIP file's members: half its mutants rebuild the ZIP file broken one of the ways a ZIP file is,
 * the rest break its bytes.
 */
const zipSeed = (label: string, name: string, kind: ImportKind['kind'], entries: () => ZipFileEntry[]): ArchiveSeed => ({
  label,
  name,
  kind,
  bytes: () => writeZip(entries()),
  mutant: (rng, n) =>
    n % 2 === 0 ? mutateZip(entries(), rng, ZIP_MUTATIONS[(n / 2) % ZIP_MUTATIONS.length]) : mutate(writeZip(entries()), 'binary', rng)
});

const bytesSeed = (label: string, name: string, kind: ImportKind['kind'], format: MutantFormat, bytes: () => Buffer): ArchiveSeed => ({
  label,
  name,
  kind,
  bytes,
  mutant: (rng, n) => mutate(bytes(), format, rng, MUTATIONS[format][n % MUTATIONS[format].length])
});

const ARCHIVES: ArchiveSeed[] = [
  zipSeed('a website’s ZIP file', 'site.zip', 'static-site', () => SITE),
  zipSeed('the reference website’s ZIP file', 'hillside-notes.zip', 'static-site', referenceSite),
  zipSeed('a WordPress export in a ZIP file', 'export.zip', 'wordpress', zippedExport),
  zipSeed('a Duplicator backup', 'backup.zip', 'wordpress', () => backupFiles().map((f) => ({ name: f.name, data: f.data }))),
  bytesSeed('a Duplicator DupArchive', 'backup.daf', 'wordpress', 'binary', () => duplicatorDaf()),
  bytesSeed('an All-in-One WP Migration backup', 'backup.wpress', 'wordpress', 'binary', () =>
    wpress(siteFiles({ '2026/01/a.jpg': Buffer.from('ffd8ffe000104a464946', 'hex') }))
  ),
  bytesSeed('a WordPress database dump', 'site.sql', 'wordpress', 'sql', () => Buffer.from(databaseDump()))
];

const manifest = corpusManifest();

describe('the import fuzzer', () => {
  it(`reads ${PER_FILE} mutants of each whole file of the corpus without a crash`, { timeout: 900_000 }, async () => {
    const t = tally();
    for (const file of manifest.files) {
      // Pages read by their address share their site's folder, so each is named by its address too.
      const name = `${file.suite ?? 'repo'}/${file.path}${file.address ? `@${file.address}` : ''}`;
      if (!wanted(`file:${name}#`)) continue;
      const path = await corpusPath(manifest, file);
      // A Webflow export's mutants keep the fields its collection was made with, so a damaged cell meets its field's check.
      const seedFields = file.reader === 'webflow-csv' ? await webflowCsvFields(path) : undefined;
      for (let n = 0; n < PER_FILE; n++) {
        const id = `file:${name}#${n}`;
        if (file.reader === 'markdown-folder') await folderMutant(t, file, path, id, n, false);
        // A website's folder given to Import whole: one of its pages mutated.
        else if (file.reader === 'file' && statSync(path).isDirectory()) await folderMutant(t, file, path, id, n, true);
        else if (file.reader === 'web-address') await addressMutant(t, file, path, name, id, n);
        else {
          const format = file.reader === 'wxr' ? 'xml' : formatOf(path);
          // A Webflow export goes to Import's records, and a Designer copy to the paste's readers, not a file reader.
          const check =
            file.reader === 'webflow-csv'
              ? (mutant: string) => checkWebflowCsv(mutant, id, seedFields)
              : file.reader === 'webflow-paste'
                ? (mutant: string) => checkWebflowPaste(mutant, id)
                : (mutant: string) => checkFile(file.reader, mutant, id);
          await trial(t, id, (rng) => mutate(readFileSync(path), format, rng, nth(format, name, n)), basename(path), check);
        }
      }
    }
    noFailures(t);
    // A mutant that leaves a file readable is the one that goes furthest: some must.
    if (!ONLY) expect(t.imported, 'mutants of whole files that were imported').toBeGreaterThan(0);
  });

  for (const entry of manifest.cases)
    it(`reads a mutant of every case of ${entry.suite}/${entry.path} without a crash`, { timeout: 900_000 }, async () => {
      if (!wanted('case:')) return;
      const t = tally();
      const checkFeed = entry.reader === 'feed' ? await feedChecker() : undefined;
      for (const c of corpusCases(entry)) {
        // Named with forward slashes on every system, so a replay's ID is the same everywhere.
        const id = `case:${c.label.replaceAll('\\', '/')}`;
        const format: MutantFormat =
          entry.reader === 'web-page' ? 'html' : entry.reader === 'feed' ? 'xml' : entry.reader === 'csv' ? 'csv' : 'json';
        // A case read from its own file is mutated as its bytes, so bytes that are not UTF-8 stay as they are.
        const seed = entry.format === 'files' ? readFileSync(c.file) : Buffer.from(c.text);
        const name = entry.format === 'files' ? basename(c.file) : 'case.html';
        await trial(
          t,
          id,
          (rng) => mutate(seed, format, rng),
          name,
          (file, bytes) =>
            entry.reader === 'web-page'
              ? checkCase('web-page', bytes.toString('utf8'), id)
              : entry.reader === 'feed'
                ? checkFeed!(bytes, id)
                : checkRecords(entry.reader, file, id)
        );
      }
      noFailures(t);
    });

  for (const seed of ARCHIVES)
    it(`imports ${PER_ARCHIVE} mutants of ${seed.label} without a crash`, { timeout: 900_000 }, async () => {
      if (!wanted(`archive:${seed.label}#`)) return;
      // The seed itself first: Import takes it as what it is, and reads it whole.
      const dir = join(SCRATCH, 'seed');
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, seed.name), seed.bytes());
      expect(await checkImport(join(dir, seed.name), seed.label, SCRATCH), `importing ${seed.label} as it was made`).toEqual({
        ok: true,
        kind: seed.kind
      });
      rmSync(dir, { recursive: true, force: true });
      const t = tally();
      for (let n = 0; n < PER_ARCHIVE; n++) {
        const id = `archive:${seed.label}#${n}`;
        await trial(
          t,
          id,
          (rng) => seed.mutant(rng, n),
          seed.name,
          (file) => checkImport(file, id, SCRATCH)
        );
      }
      noFailures(t);
    });
});
