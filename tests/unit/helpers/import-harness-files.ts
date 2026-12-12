/**
 * The import corpus harness for a file given to Import as a whole (#5558): told apart as Import tells it
 * (identifyImport), then read by that kind's reader as the import's reader process reads it, and checked in memory with
 * the posts harness's checks 1 to 3 (checkRead) or the records harness's. A ZIP file of a website is extracted first, as
 * its review extracts it. A backup or dump of a WordPress network is read for its first site, as if the author chose it.
 * Check 6 applies too: nothing is written beside the file.
 */
import { lstatSync, mkdtempSync, readdirSync, realpathSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative } from 'node:path';
import { expect } from 'vitest';
import type { ProjectState } from '@shared/types';
import { identifyImport, type ImportKind } from '../../../src/main/import-kind';
import { readWordPress } from '../../../src/main/posts-import/wxr';
import { readWordPressDump } from '../../../src/main/posts-import/wordpress-dump';
import { readDuplicator } from '../../../src/main/posts-import/duplicator-read';
import { readWpressBackup } from '../../../src/main/posts-import/wpress-backup';
import { readMarkdownFolder } from '../../../src/main/posts-import/folder';
import { readStaticSite } from '../../../src/main/posts-import/static-site';
import { extractSiteZip } from '../../../src/main/posts-import/site-zip';
import { knownPosts, readerPages } from '../../../src/main/posts-import/plan';
import { importedFolderId, type NetworkRead, type ParsedSource, type SourcePost } from '../../../src/main/posts-import/source';
import { checkRead, HarnessFailure, harnessStep, isRefusal, READ_LIMIT_MS } from './import-harness';
import { checkRecords } from './import-harness-sources';

export type FileOutcome = { refused: string } | { ok: true; kind: ImportKind['kind'] };

/** Every file, folder and link under `dir`, with its size and time. */
export function listing(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      const st = lstatSync(p, { throwIfNoEntry: false });
      out.push(
        `${relative(dir, p)}${e.isDirectory() ? '/' : e.isSymbolicLink() ? ' ->' : ''} ${e.isDirectory() ? '' : (st?.size ?? '?')} ${st?.mtimeMs ?? '?'}`
      );
      if (e.isDirectory()) walk(p);
    }
  };
  walk(dir);
  return out.sort();
}

/** A network's read, for its first site; any other read as it is. */
async function oneSite(
  first: ParsedSource | NetworkRead,
  again: (site: NetworkRead['sites'][number], network: NetworkRead) => Promise<ParsedSource | NetworkRead>
): Promise<ParsedSource> {
  if (!('sites' in first)) return first;
  if (!first.sites.length) throw new HarnessFailure('A network with no sites was read without a refusal.');
  const site = await again(first.sites[0]!, first);
  if ('sites' in site) throw new HarnessFailure('A network read for one of its sites gave its sites again.');
  return site;
}

/** The source in `path`, read by the reader for `kind`, extracting a website's ZIP file into `scratch` first. */
async function readKind(path: string, kind: ImportKind, state: ProjectState, scratch: string): Promise<ParsedSource> {
  const pages = readerPages(state);
  const known = knownPosts(state);
  switch (kind.kind) {
    case 'markdown':
      return readMarkdownFolder(path, pages, undefined, undefined, known);
    case 'static-site': {
      if (!kind.zip) return readStaticSite(path, pages);
      // Known by the ZIP file wherever it is extracted to, and what its extraction left out said first, as Import does
      // (controller/posts-import.ts).
      const name = basename(path);
      const real = harnessStep(`Finding where ${path} really is`, () => realpathSync(path));
      const from = { key: `zip:${importedFolderId(real)}`, label: name.replace(/\.zip$/i, '') || name, name };
      const site = await extractSiteZip(path, kind.zip, scratch);
      try {
        const read = await readStaticSite(site.dir, pages, undefined, from);
        return site.skipped.length ? { ...read, skipped: [...site.skipped, ...read.skipped] } : read;
      } finally {
        harnessStep(`Removing what ${path} was extracted to`, () => rmSync(site.dir, { recursive: true, force: true }));
      }
    }
    case 'wordpress': {
      const { backup, zip, dump } = kind;
      // Posts come in batches as they are read, as the reader process sends them, the rest with the source (client.ts).
      const batches: SourcePost[] = [];
      const emit = (posts: SourcePost[]) => void batches.push(...posts);
      const read: ParsedSource =
        backup?.format === 'duplicator'
          ? await oneSite(await readDuplicator(path, pages, emit, known, true, undefined, undefined, undefined, backup.stamp), (s) =>
              readDuplicator(path, pages, emit, known, true, undefined, undefined, undefined, backup.stamp, s.id)
            )
          : backup?.format === 'wpress'
            ? await oneSite(await readWpressBackup(path, pages, emit, known, true, undefined, undefined, undefined, backup.stamp), (s) =>
                readWpressBackup(path, pages, emit, known, true, undefined, undefined, undefined, backup.stamp, undefined, s.id)
              )
            : dump
              ? await oneSite(await readWordPressDump(path, pages, emit, known, true), (s, n) =>
                  readWordPressDump(path, pages, emit, known, true, undefined, undefined, undefined, undefined, { ...n.dump!, site: s.id })
                )
              : await readWordPress(path, pages, emit, known, true, undefined, undefined, undefined, zip);
      return batches.length ? { ...read, posts: [...batches, ...read.posts] } : read;
    }
    case 'records':
    case 'other':
      throw new Error(`${kind.kind} is not read as posts.`);
  }
}

/**
 * The posts in `path`, told apart as Import tells it and read by the reader it picks, as a corpus entry read as a whole
 * file is. A file Import would refuse, or read as records rather than posts, is refused here too, as a reader refuses
 * one: a fuzzed copy of a seed may well be either.
 */
export async function readWhole(path: string, state: ProjectState): Promise<ParsedSource> {
  const kind = await identifyImport(path);
  if (kind.kind === 'other') throw new Error(`Import refused ${path}: ${kind.looks}`);
  if (kind.kind === 'records') throw new Error(`Import reads ${path} as records, not posts.`);
  // The harness's own folder: a full disk, or one that won't let go of it, never passes as the reader's refusal.
  const scratch = harnessStep(`No scratch folder to read ${path} with`, () => mkdtempSync(join(tmpdir(), 'so-import-whole-')));
  try {
    return await readKind(path, kind, state, scratch);
  } finally {
    harnessStep(`Removing the scratch folder ${path} was read with`, () => rmSync(scratch, { recursive: true, force: true }));
  }
}

/**
 * Give `path` to Import: tell what it is, read it with its kind's reader, plan and apply it in memory. Says why it was
 * refused (as Import's own word on what it looks like, or its reader's), or what kind it was read as. `scratch` is a
 * folder for a website's ZIP file to be extracted into, which is left empty.
 */
export async function checkImport(path: string, label: string, scratch: string): Promise<FileOutcome> {
  const around = statSync(path).isDirectory() ? path : dirname(path);
  const beside = listing(around);
  const started = performance.now();
  let outcome: FileOutcome | undefined;
  let kind: ImportKind | undefined;
  try {
    kind = await identifyImport(path);
  } catch (e) {
    if (!isRefusal(e))
      throw new Error(`${label} crashed Import telling what it is: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`, {
        cause: e
      });
    outcome = { refused: `identify: ${e.message}` };
  }
  if (!kind) {
    // Refused while telling what it is, above.
  } else if (kind.kind === 'other') outcome = { refused: kind.looks };
  else if (kind.kind === 'records') {
    const r = await checkRecords(kind.format, path, label);
    outcome = 'refused' in r ? r : { ok: true, kind: kind.kind };
  } else {
    const extractTo = mkdtempSync(join(scratch, 'extract-'));
    const k = kind;
    try {
      const r = await checkRead((state) => readKind(path, k, state, extractTo), label);
      outcome = 'refused' in r ? r : { ok: true, kind: k.kind };
      // An extraction that failed leaves nothing behind.
      expect(readdirSync(extractTo), `what extracting ${label} left behind`).toEqual([]);
    } finally {
      rmSync(extractTo, { recursive: true, force: true });
    }
  }
  // Check 2, however it ended: telling what it is included.
  expect(performance.now() - started, `telling, reading and planning ${label}`).toBeLessThan(READ_LIMIT_MS);
  // Check 6.
  expect(listing(around), `files in or beside ${label} after reading it`).toEqual(beside);
  return outcome!;
}
