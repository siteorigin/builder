/**
 * The import corpus (#5558): the files every import route is tested against, as `tests/import-corpus/manifest.json`
 * lists them. A file is in this repository, named by its path from the repository's root, or belongs to a published
 * suite. A suite whose license allows it is copied into `tests/import-corpus/<suite>/` with its license; one whose
 * license keeps it out is downloaded at its pinned commit, checked against its SHA-256, and kept in
 * `.tmp/import-corpus/` so later runs read it from there.
 */
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, linkSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import type { CorpusReader, ImportSummary } from './import-harness';
import type { RecordsSummary } from './import-harness-sources';
import type { PasteSummary } from './import-harness-paste';

const ROOT = resolve(__dirname, '..', '..', '..');
export const CORPUS = join(ROOT, 'tests', 'import-corpus');
const MANIFEST = join(CORPUS, 'manifest.json');
const CACHE = join(ROOT, '.tmp', 'import-corpus');

/** A published suite: a GitHub repository at one commit, and whether its files may be committed here. */
export interface CorpusSuite {
  repo: string;
  commit: string;
  license: string;
  use: 'download' | 'copy';
}

/** One file of the corpus, with what importing it should bring. */
export type CorpusFile = PostsFile | WebflowCsvFile | WebflowPasteFile;

/** Where a file of the corpus is. */
interface CorpusFileAt {
  /** The suite it belongs to; none for a file in this repository. */
  suite?: string;
  /** Its path in its suite's repository (a file, or a folder for a folder's reader), or from this repository's root. */
  path: string;
  /** For a page read by its address (`web-address`), that address: `path` is then the folder of its site's saved files. */
  address?: string;
  sha256?: string;
}

/**
 * A file of posts and pages, imported whole through a project session. For `web-address`, `path` is a folder of the
 * files saved from a site, each under the address it came from, and `address` the page imported from it (#5608).
 */
export interface PostsFile extends CorpusFileAt {
  reader: CorpusReader;
  /** A known bug the file shows, by its issue number, which the harness checks is still there. */
  known?: { reimportDuplicates?: number };
  expect: ImportSummary;
}

/** A Webflow CMS export, imported as a file of records the way Import maps one (#5609). */
export interface WebflowCsvFile extends CorpusFileAt {
  reader: 'webflow-csv';
  expect: RecordsSummary;
}

/**
 * A section copied in Webflow's Designer, pasted from the system clipboard (#5609): Designer's JSON as its plain text
 * (`.json`), or the web custom data entry Chromium keeps it in (any other extension).
 */
export interface WebflowPasteFile extends CorpusFileAt {
  reader: 'webflow-paste';
  expect: PasteSummary;
}

/**
 * A suite of many small cases in one folder of a copied suite, each read as a file of kind `reader` would be, and
 * checked by the harness's lighter checks: how many there are, and how many a reader refuses.
 */
export interface CorpusCases {
  suite: string;
  path: string;
  /** How the folder holds its cases: html5lib's `.dat` files, a `#data` block each, or a file each (`files`). */
  format: 'html5lib-dat' | 'files';
  /** For `files`, only the files with this extension; every file, without. */
  extension?: string;
  reader: 'web-page' | 'csv' | 'json' | 'feed';
  /** A known bug behind some of its refusals, by its issue number: fixing it lowers `refused`. */
  known?: { refusals?: number };
  expect: { cases: number; refused: number };
}

/**
 * The secrets planted in the WordPress seed's site (#3712): its leak-check markers, its wp-config salts and its users'
 * password hashes. They may be committed only in the files under `in`, and none may reach a project those files are
 * imported into.
 */
export interface CorpusPlanted {
  in: string;
  values: string[];
}

/**
 * What a sync of one of a replay's captures does to the project its baseline was synced into: refuses, saying something
 * that holds `refused` (with `code`, when given), or lands, changing exactly the entries of these records (by their
 * external IDs) in these ways and no other: `kept` are those it keeps although the source no longer has them.
 */
export type ReplayOutcome =
  | { refused: string; code?: string }
  | { created?: string[]; updated?: string[]; unpublished?: string[]; removed?: string[]; kept?: string[] };

/**
 * The failures a source shows in its own shape, each a capture of the set's: a page sent again (or a cursor that loops
 * back), an empty page, a field whose type changed since the last sync, and a record deleted at the source.
 */
export const REPLAY_VARIANTS = ['repeat', 'empty', 'field-type', 'deleted'] as const;
export type ReplayVariant = (typeof REPLAY_VARIANTS)[number];

/**
 * A connected source's recorded replies (#5606), synced through the app's own sync from a replay of them. Its folder,
 * `tests/import-corpus/<adapter>/<set>/`, holds `baseline.json` (a sync of the source), `changed.json` (the same with one
 * record changed), a capture for each variant, and the bodies they answer with (import-replay.ts).
 */
export interface CorpusReplay {
  /** Its folder under `tests/import-corpus/`. */
  path: string;
  adapter: string;
  /** The source's settings as an author saves them, each secret named (`{ "$secret": "<name>" }`), never its value. */
  config: Record<string, unknown>;
  mapping?: Record<string, unknown>;
  removal?: 'unpublish' | 'remove' | 'keep';
  /** The custom fields of the collection it syncs into, as `collection.create` takes them, for a mapping that fills them. */
  fields?: Record<string, unknown>;
  /** How many entries the baseline's sync makes, and the external ID of the one record `changed.json` changes. */
  expect: { entries: number; changed: string };
  /** Each variant's capture and what it does, or why the source has no such shape (a feed is one reply, never paged). */
  variants: Record<ReplayVariant, { replies: string; expect: ReplayOutcome } | { skip: string }>;
}

export interface CorpusManifest {
  suites: Record<string, CorpusSuite>;
  planted: CorpusPlanted;
  files: CorpusFile[];
  cases: CorpusCases[];
  replays: CorpusReplay[];
}

export const corpusManifest = (): CorpusManifest => JSON.parse(readFileSync(MANIFEST, 'utf8')) as CorpusManifest;

/** The planted values `file` holds, which none of may reach a project it is imported into (check 7). */
export const plantedFor = (manifest: CorpusManifest, file: CorpusFile): readonly string[] =>
  !file.suite && file.path.startsWith(manifest.planted.in) ? manifest.planted.values : [];

const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

/**
 * Where `file` is on this computer: in the repository, or in the cache, downloaded first when it isn't there or no
 * longer matches its checksum.
 */
export async function corpusPath(manifest: CorpusManifest, file: CorpusFile): Promise<string> {
  if (!file.suite) return join(ROOT, file.path);
  const suite = manifest.suites[file.suite];
  if (!suite) throw new Error(`${file.path} names suite ${file.suite}, which the manifest doesn't list.`);
  if (suite.use === 'copy') return join(CORPUS, file.suite, file.path);
  if (!file.sha256) throw new Error(`${file.path} in ${file.suite} has no sha256 to check its download against.`);
  // Each file in a folder of its own, so a download of another never appears beside one being read (check 6).
  const local = join(CACHE, file.suite, suite.commit, file.sha256.slice(0, 16), file.path);
  if (existsSync(local) && sha256(readFileSync(local)) === file.sha256) return local;
  const url = `https://raw.githubusercontent.com/${suite.repo}/${suite.commit}/${file.path}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Downloading ${url} answered ${res.status}.`);
  const bytes = Buffer.from(await res.arrayBuffer());
  const got = sha256(bytes);
  if (got !== file.sha256) throw new Error(`${url} has SHA-256 ${got}, not the ${file.sha256} the manifest pins.`);
  mkdirSync(dirname(local), { recursive: true });
  // Written in a folder of its own and linked into place, so a run stopped halfway leaves no partial file to be read as
  // the real one, and nothing appears in or changes beside a file another test file is reading at the time (the fuzzer
  // and the corpus suite download the same files at once on a fresh machine). A copy already in place is kept.
  const parts = join(CACHE, '.parts');
  mkdirSync(parts, { recursive: true });
  const part = join(parts, `${process.pid}-${randomUUID()}`);
  writeFileSync(part, bytes);
  try {
    linkSync(part, local);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    if (sha256(readFileSync(local)) !== file.sha256) renameSync(part, local);
  } finally {
    rmSync(part, { force: true });
  }
  return local;
}

/** Directive lines in an html5lib `.dat` file, each of which ends a `#data` block. */
const DAT_DIRECTIVES = /^#(?:data|errors|new-errors|document|document-fragment|script-on|script-off)$/;

/** A case: its label naming its file and place, its file, and its text (a `.dat` block's, or the file's as UTF-8). */
export interface CorpusCase {
  label: string;
  file: string;
  text: string;
}

/** The cases of `entry`, in file order. */
export function corpusCases(entry: CorpusCases): CorpusCase[] {
  const dir = join(CORPUS, entry.suite, entry.path);
  if (entry.format === 'files')
    return readdirSync(dir, { recursive: true, withFileTypes: true })
      .filter((d) => d.isFile() && (!entry.extension || d.name.endsWith(entry.extension)))
      .map((d) => join(d.parentPath, d.name))
      .sort()
      .map((file) => ({ label: `${entry.suite}/${relative(join(CORPUS, entry.suite), file)}`, file, text: readFileSync(file, 'utf8') }));
  const out: CorpusCase[] = [];
  for (const name of readdirSync(dir)
    .filter((n) => n.endsWith('.dat'))
    .sort()) {
    const lines = readFileSync(join(dir, name), 'utf8').split('\n');
    for (let i = 0; i < lines.length; i++) {
      if (lines[i] !== '#data') continue;
      const start = i + 1;
      let end = start;
      while (end < lines.length && !DAT_DIRECTIVES.test(lines[end])) end++;
      out.push({ label: `${entry.suite}/${entry.path}/${name}:${start}`, file: join(dir, name), text: lines.slice(start, end).join('\n') });
      i = end - 1;
    }
  }
  return out;
}
