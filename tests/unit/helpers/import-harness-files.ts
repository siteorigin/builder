/**
 * The import corpus harness for a file given to Import as a whole (#5558): told apart as Import tells it
 * (identifyImport), then read by that kind's reader as the import's reader process reads it, and checked in memory with
 * the posts harness's checks 1 to 3 (checkRead) or the records harness's. A ZIP file of a website is extracted first, as
 * its review extracts it. A backup or dump of a WordPress network is read for its first site, as if the author chose it.
 * Check 6 applies too: nothing is written beside the file.
 */
import { mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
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
import type { NetworkRead, ParsedSource } from '../../../src/main/posts-import/source';
import { checkRead, isRefusal } from './import-harness';
import { checkRecords } from './import-harness-sources';

export type FileOutcome = { refused: string } | { ok: true; kind: ImportKind['kind'] };

/** Every file under `dir`, with its size and time. */
function listing(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else {
        const st = statSync(p, { throwIfNoEntry: false });
        out.push(`${relative(dir, p)} ${st?.size ?? '?'} ${st?.mtimeMs ?? '?'}`);
      }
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
  if (!first.sites.length) throw new Error('A network with no sites was read without a refusal.');
  const site = await again(first.sites[0]!, first);
  if ('sites' in site) throw new Error('A network read for one of its sites gave its sites again.');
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
      const site = await extractSiteZip(path, kind.zip, scratch);
      try {
        return await readStaticSite(site.dir, pages, undefined, { key: 'zip:fuzz', label: 'site', name: 'site.zip' });
      } finally {
        rmSync(site.dir, { recursive: true, force: true });
      }
    }
    case 'wordpress': {
      const { backup, zip, dump } = kind;
      if (backup?.format === 'duplicator')
        return oneSite(await readDuplicator(path, pages, undefined, known, true, undefined, undefined, undefined, backup.stamp), (s) =>
          readDuplicator(path, pages, undefined, known, true, undefined, undefined, undefined, backup.stamp, s.id)
        );
      if (backup?.format === 'wpress')
        return oneSite(await readWpressBackup(path, pages, undefined, known, true, undefined, undefined, undefined, backup.stamp), (s) =>
          readWpressBackup(path, pages, undefined, known, true, undefined, undefined, undefined, backup.stamp, undefined, s.id)
        );
      if (dump)
        return oneSite(await readWordPressDump(path, pages, undefined, known, true), (s, n) =>
          readWordPressDump(path, pages, undefined, known, true, undefined, undefined, undefined, undefined, { ...n.dump!, site: s.id })
        );
      return readWordPress(path, pages, undefined, known, true, undefined, undefined, undefined, zip);
    }
    case 'records':
    case 'other':
      throw new Error(`${kind.kind} is not read as posts.`);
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
  let kind: ImportKind;
  try {
    kind = await identifyImport(path);
  } catch (e) {
    if (isRefusal(e)) return { refused: `identify: ${e.message}` };
    throw new Error(`${label} crashed Import telling what it is: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`, { cause: e });
  }
  let outcome: FileOutcome;
  if (kind.kind === 'other') outcome = { refused: kind.looks };
  else if (kind.kind === 'records') {
    const r = await checkRecords(kind.format, path, label);
    outcome = 'refused' in r ? r : { ok: true, kind: kind.kind };
  } else {
    const extractTo = mkdtempSync(join(scratch, 'extract-'));
    try {
      const r = await checkRead((state) => readKind(path, kind, state, extractTo), label);
      outcome = 'refused' in r ? r : { ok: true, kind: kind.kind };
      // An extraction that failed leaves nothing behind.
      expect(readdirSync(extractTo), `what extracting ${label} left behind`).toEqual([]);
    } finally {
      rmSync(extractTo, { recursive: true, force: true });
    }
  }
  // Check 6.
  expect(listing(around), `files in or beside ${label} after reading it`).toEqual(beside);
  return outcome;
}
