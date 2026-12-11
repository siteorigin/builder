/**
 * The import corpus harness (#5558): takes one file through an import the way the app commits it, and checks what
 * every import must do whatever it reads. The file is read by its reader, planned against a fresh project, and applied
 * through a real project session as one History entry, with no picture copied in (the review's pictures are checked
 * apart). The checks:
 *
 * 1. the read ends with a source, or with one of the readers' own errors, never another throw;
 * 2. the read and the plan finish within a time limit;
 * 3. the import adds no diagnostic that blocks saving;
 * 4. importing the same file again and skipping what is there changes nothing, and updating it makes no duplicates;
 * 5. Undo returns the project exactly as it was, and Redo brings the import back;
 * 6. the reader writes nothing beside the file it reads.
 *
 * What came in is returned as a summary (counts, and the review's lines on what it leaves out) for the corpus manifest
 * to compare.
 */
import { mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { expect } from 'vitest';
import type { ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { blocksSaving, introducedDiagnostics, validateState } from '@pipeline/validate';
import { ProjectSession } from '../../../src/main/project/session';
import { readWordPress } from '../../../src/main/posts-import/wxr';
import { XmlError } from '../../../src/main/posts-import/xml';
import {
  knownPosts,
  planOperations,
  planPostImport,
  readerPages,
  selectPlan,
  type PostImportPlan
} from '../../../src/main/posts-import/plan';
import type { ParsedSource } from '../../../src/main/posts-import/source';

/** The readers the harness drives, by the kind of file a corpus entry names. */
export type CorpusReader = 'wxr';

/** What an import brought, as a corpus manifest records it: small enough to read, steady across reader changes. */
export interface ImportSummary {
  posts: number;
  pages: number;
  /** The pictures the plan would copy in, and those it found missing. */
  pictures: number;
  missingPictures: number;
  /** What the review says it leaves out, line by line. */
  skipped: string[];
}

/** The errors a reader throws on purpose, saying what is wrong with the file. Anything else is a failure. */
const READER_ERRORS = [XmlError];

/** How long one read and plan may take, generous enough for a slow machine running other tests. */
export const READ_LIMIT_MS = 60_000;

/** A fixed day to plan on, so whether a post counts as scheduled doesn't change from one run to the next. */
const today = '2026-12-11';

async function read(reader: CorpusReader, file: string, state: ProjectState): Promise<ParsedSource> {
  switch (reader) {
    case 'wxr':
      return readWordPress(file, readerPages(state), undefined, knownPosts(state), true);
  }
}

/** Every file under `dir`, with its size and time, to show that a read wrote nothing there. */
function listing(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const name of readdirSync(d)) {
      const p = join(d, name);
      const st = statSync(p);
      if (st.isDirectory()) walk(p);
      else out.push(`${relative(dir, p)} ${st.size} ${st.mtimeMs}`);
    }
  };
  walk(dir);
  return out.sort();
}

function summarize(plan: PostImportPlan): ImportSummary {
  return {
    posts: plan.posts.length,
    pages: plan.pages.length,
    pictures: plan.media.length,
    missingPictures: plan.missing.length,
    skipped: [...plan.skipped]
  };
}

/** Read `file` and plan it against `state`, as Import's review does. */
async function readAndPlan(
  reader: CorpusReader,
  file: string,
  state: ProjectState
): Promise<{ refused: string } | { plan: PostImportPlan }> {
  const started = performance.now();
  let source: ParsedSource;
  try {
    source = await read(reader, file, state);
  } catch (e) {
    // Check 1: a reader may refuse a file, but only by saying what is wrong with it.
    if (READER_ERRORS.some((E) => e instanceof E)) return { refused: (e as Error).message };
    throw e;
  }
  const plan = planPostImport(state, source, today);
  const ms = performance.now() - started;
  // Check 2.
  expect(ms, `reading and planning ${file}`).toBeLessThan(READ_LIMIT_MS);
  return { plan };
}

/** How many steps the project's History has applied. */
const applied = (s: ProjectSession) => s.historyInfo().entries.filter((e) => e.applied).length;

export type ImportOutcome = { refused: string } | { summary: ImportSummary };

/**
 * Import `file` into a new project made from a starter, run every check, and say what came in, or why the reader
 * refused it. The project is removed afterwards.
 */
export async function importAndCheck(
  reader: CorpusReader,
  file: string,
  /**
   * A known bug that breaks check 4 for this file: importing it again adds its posts again (#5559). The harness then
   * checks that it still does, so the fix is noticed, and runs the other checks as usual.
   */
  known: { reimportDuplicates?: number } = {}
): Promise<ImportOutcome> {
  const around = dirname(file);
  const beside = listing(around);
  const dir = mkdtempSync(join(tmpdir(), 'so-import-corpus-'));
  const s = await ProjectSession.create(dir, createStarterState('business', 'Corpus', false));
  try {
    const first = await readAndPlan(reader, file, s.state);
    // Check 6.
    expect(listing(around), `files beside ${file} after reading it`).toEqual(beside);
    if ('refused' in first) return { refused: first.refused };
    const { plan } = first;
    expect(plan.problems, `the plan for ${file}`).toEqual([]);

    const before = structuredClone(s.state);
    const diagnosticsBefore = validateState(before);
    const done = await s.apply(
      { operations: planOperations(plan, new Map(), [], { site: s.state.site }) },
      { label: 'Import', source: 'user' }
    );
    expect(done, `importing ${file}`).toMatchObject({ ok: true });
    const imported = structuredClone(s.state);

    // Check 3.
    const blocking = introducedDiagnostics(diagnosticsBefore, validateState(imported)).filter(blocksSaving);
    expect(blocking, `diagnostics the import of ${file} added`).toEqual([]);

    // Check 4: the same file again, skipping what is here, changes nothing.
    const again = await readAndPlan(reader, file, s.state);
    if ('refused' in again) throw new Error(`${file} was read once and refused the second time: ${again.refused}`);
    if (known.reimportDuplicates) {
      const twice = selectPlan(again.plan, 'skip').posts.filter((p) => !p.existing);
      expect(twice.length, `posts ${file} still imports a second time (#${known.reimportDuplicates}): update its manifest`).toBeGreaterThan(
        0
      );
      expect((await s.undo()).ok).toBe(true);
      expect(s.state, `the project after undoing the import of ${file}`).toEqual(before);
      expect((await s.redo()).ok).toBe(true);
      expect(s.state, `the project after redoing the import of ${file}`).toEqual(imported);
      return { summary: summarize(plan) };
    }
    const skip = selectPlan(again.plan, 'skip');
    const steps = applied(s);
    const skipped = await s.apply(
      { operations: planOperations(skip, new Map(), [], { site: s.state.site }) },
      { label: 'Import again', source: 'user' }
    );
    expect(skipped.ok, `importing ${file} again and skipping what is here`).toBe(true);
    expect(s.state, `the project after importing ${file} again and skipping`).toEqual(imported);
    // And updating it brings no second copy of anything.
    const update = selectPlan(again.plan, 'update');
    expect(
      update.posts.filter((p) => !p.existing),
      `posts ${file} would import a second time`
    ).toEqual([]);
    expect(
      update.pages.filter((p) => !p.existing),
      `pages ${file} would import a second time`
    ).toEqual([]);
    // A second import that changed nothing may still be a step of its own: it is taken back first, changing nothing.
    if (applied(s) > steps) {
      expect((await s.undo()).ok).toBe(true);
      expect(s.state).toEqual(imported);
    }

    // Check 5: the import is one History entry, which Undo takes back whole and Redo brings back.
    expect((await s.undo()).ok).toBe(true);
    expect(s.state, `the project after undoing the import of ${file}`).toEqual(before);
    expect((await s.redo()).ok).toBe(true);
    expect(s.state, `the project after redoing the import of ${file}`).toEqual(imported);

    return { summary: summarize(plan) };
  } finally {
    await s.close();
    rmSync(dir, { recursive: true, force: true });
  }
}
