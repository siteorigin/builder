/**
 * The import corpus (#5558): the files every import route is tested against, as `tests/import-corpus/manifest.json`
 * lists them. A file is either in this repository, named by its path from the repository's root, or belongs to a
 * published suite whose license keeps it out of the repository: that one is downloaded at its pinned commit, checked
 * against its SHA-256, and kept in `.tmp/import-corpus/` so later runs read it from there.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import type { CorpusReader, ImportSummary } from './import-harness';

const ROOT = resolve(__dirname, '..', '..', '..');
const MANIFEST = join(ROOT, 'tests', 'import-corpus', 'manifest.json');
const CACHE = join(ROOT, '.tmp', 'import-corpus');

/** A published suite: a GitHub repository at one commit, and whether its files may be committed here. */
export interface CorpusSuite {
  repo: string;
  commit: string;
  license: string;
  use: 'download' | 'copy';
}

/** One file of the corpus, with what importing it should bring. */
export interface CorpusFile {
  /** The suite it belongs to; none for a file in this repository. */
  suite?: string;
  /** Its path in its suite's repository, or from this repository's root. */
  path: string;
  sha256?: string;
  reader: CorpusReader;
  /** A known bug the file shows, by its issue number, which the harness checks is still there. */
  known?: { reimportDuplicates?: number };
  expect: ImportSummary;
}

export interface CorpusManifest {
  suites: Record<string, CorpusSuite>;
  files: CorpusFile[];
}

export const corpusManifest = (): CorpusManifest => JSON.parse(readFileSync(MANIFEST, 'utf8')) as CorpusManifest;

const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

/**
 * Where `file` is on this computer: in the repository, or in the cache, downloaded first when it isn't there or no
 * longer matches its checksum.
 */
export async function corpusPath(manifest: CorpusManifest, file: CorpusFile): Promise<string> {
  if (!file.suite) return join(ROOT, file.path);
  const suite = manifest.suites[file.suite];
  if (!suite) throw new Error(`${file.path} names suite ${file.suite}, which the manifest doesn't list.`);
  if (!file.sha256) throw new Error(`${file.path} in ${file.suite} has no sha256 to check its download against.`);
  const local = join(CACHE, file.suite, suite.commit, file.path);
  if (existsSync(local) && sha256(readFileSync(local)) === file.sha256) return local;
  const url = `https://raw.githubusercontent.com/${suite.repo}/${suite.commit}/${file.path}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Downloading ${url} answered ${res.status}.`);
  const bytes = Buffer.from(await res.arrayBuffer());
  const got = sha256(bytes);
  if (got !== file.sha256) throw new Error(`${url} has SHA-256 ${got}, not the ${file.sha256} the manifest pins.`);
  mkdirSync(dirname(local), { recursive: true });
  // Written beside its place and moved in, so a run stopped halfway leaves no partial file to be read as the real one.
  writeFileSync(`${local}.part`, bytes);
  renameSync(`${local}.part`, local);
  return local;
}
