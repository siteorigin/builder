/**
 * The import corpus harness (#5558): takes one file through an import the way the app commits it, and checks what
 * every import must do whatever it reads. The file is read by its reader, planned against a fresh project, and applied
 * through a real project session as one History entry, with no picture copied in (the review's pictures are checked
 * apart). The checks:
 *
 * 1. the read ends with a source, or the reader refuses the file with an error of its own saying why: never one of
 *    JavaScript's own errors (a TypeError, say), whose text would reach the review as if it were a reason;
 * 2. the read and the plan finish within a time limit;
 * 3. the import adds no diagnostic that blocks saving;
 * 4. importing the same file again and skipping what is there changes nothing, and updating it makes no duplicates;
 * 5. Undo returns the project exactly as it was, and Redo brings the import back;
 * 6. the reader writes nothing beside the file it reads.
 *
 * What came in is returned as a summary (counts, and the review's lines on what it leaves out) for the corpus manifest
 * to compare.
 *
 * A suite of many small cases (html5lib's) is checked lighter, by `checkCase`: each is read, planned and applied in
 * memory, with checks 1 to 3, so a thousand of them take seconds rather than a project session each. The fuzzer's
 * mutants are checked the same way, by `checkRead` and `checkFile`.
 */
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { expect } from 'vitest';
import type { ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { blocksSaving, introducedDiagnostics, validateState } from '@pipeline/validate';
import { applyOperations } from '@pipeline/apply';
import { validateOperation } from '@shared/ops';
import { ProjectSession } from '../../../src/main/project/session';
import { readWordPress } from '../../../src/main/posts-import/wxr';
import { readMarkdownFolder } from '../../../src/main/posts-import/folder';
import { readWebPage } from '../../../src/main/posts-import/web-page';
import {
  knownPosts,
  planOperations,
  planPostImport,
  readerPages,
  selectPlan,
  type PostImportPlan
} from '../../../src/main/posts-import/plan';
import type { ParsedSource } from '../../../src/main/posts-import/source';

/**
 * The readers the harness drives, by the kind of file a corpus entry names: a WordPress export, a folder of Markdown
 * posts, or a saved web page read as if fetched from `PAGE_URL`.
 */
export type CorpusReader = 'wxr' | 'markdown-folder' | 'web-page';

/** Where a saved web page is read as having come from. */
export const PAGE_URL = 'https://corpus.example/notes/page/';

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

/** JavaScript's own errors: a reader that throws one has failed, whatever its message says. */
const CRASHES = [TypeError, RangeError, ReferenceError, SyntaxError, EvalError, URIError];

/** A check of the harness's own failing inside a read: never a reader's refusal, whatever it says. */
export class HarnessFailure extends Error {}

/**
 * Check 1: whether `e` is a reader refusing a file, with its reason, rather than a failure. A failed assertion, or a
 * HarnessFailure, thrown inside a read is the harness's, and fails the case.
 */
export const isRefusal = (e: unknown): e is Error => e instanceof Error && !!e.message && !crashed(e);

/** Whether `e`, or an error it was made from (its cause, as a reader keeps it when it words a refusal), is a failure. */
function crashed(e: unknown): boolean {
  for (let at = e, n = 0; at instanceof Error && n < 8; at = at.cause, n++)
    if (CRASHES.some((E) => at instanceof E) || at instanceof HarnessFailure || at.name === 'AssertionError') return true;
  return false;
}

/** The problem Import's own check of a plan words for anything that went wrong applying it (checkPlan, plan.ts). */
const CHECK_REFUSED = 'The posts can’t be imported: ';

/**
 * `source` planned against `state`, as Import's review plans it. Import's check of the plan turns whatever stopped it
 * into a problem, a crash included: a plan it refused is made again unchecked and applied here, and a failure behind
 * the refusal fails the case rather than passing as one (check 1).
 */
function planImport(state: ProjectState, source: ParsedSource, label: string): PostImportPlan {
  const plan = planPostImport(state, source, today);
  if (!plan.problems.some((p) => p.startsWith(CHECK_REFUSED))) return plan;
  try {
    const raw = planPostImport(state, source, today, { check: false });
    const ops = planOperations(raw, new Map(), [], { site: state.site });
    for (const op of ops) if (!validateOperation(op).ok) return plan;
    applyOperations(state, ops);
  } catch (e) {
    if (crashed(e))
      throw new Error(`${label} crashed Import’s check of its plan: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`, {
        cause: e
      });
  }
  return plan;
}

/** How long one read and plan may take, generous enough for a slow machine running other tests. */
export const READ_LIMIT_MS = 60_000;

/** A fixed day to plan on, so whether a post counts as scheduled doesn't change from one run to the next. */
export const today = '2026-12-11';

async function read(reader: CorpusReader, file: string, state: ProjectState): Promise<ParsedSource> {
  switch (reader) {
    case 'wxr':
      return readWordPress(file, readerPages(state), undefined, knownPosts(state), true);
    case 'markdown-folder':
      return readMarkdownFolder(file, readerPages(state), undefined, undefined, knownPosts(state));
    case 'web-page':
      return readWebPage(readFileSync(file, 'utf8'), PAGE_URL, readerPages(state));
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
    // Check 1.
    if (!isRefusal(e)) throw e;
    expect(performance.now() - started, `reading ${file}`).toBeLessThan(READ_LIMIT_MS);
    return { refused: e.message };
  }
  const plan = planImport(state, source, file);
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
  const around = statSync(file).isDirectory() ? file : dirname(file);
  const beside = listing(around);
  const dir = mkdtempSync(join(tmpdir(), 'so-import-corpus-'));
  const s = await ProjectSession.create(dir, createStarterState('business', 'Corpus', false));
  try {
    const first = await readAndPlan(reader, file, s.state);
    // Check 6.
    expect(listing(around), `files in or beside ${file} after reading it`).toEqual(beside);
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

/** The project a case is planned against: made once, as nothing a case does changes it. */
let caseState: ProjectState | undefined;

/** The project every in-memory check plans against, made from a starter once. */
export const caseProject = (): ProjectState => (caseState ??= createStarterState('business', 'Corpus', false));

/**
 * Read a source with `read`, plan it and apply it in memory, with checks 1 to 3: the read ends with a source or a
 * refusal of its own, both within the time limit, and the import adds no diagnostic that blocks saving. Says why the
 * reader refused it, if it did. `read` is given the pages and posts of the project it is planned against.
 */
export async function checkRead(
  read: (state: ProjectState) => Promise<ParsedSource>,
  label: string
): Promise<{ refused: string } | { ok: true }> {
  const state = caseProject();
  const started = performance.now();
  const elapsed = () => expect(performance.now() - started, `reading and planning ${label}`).toBeLessThan(READ_LIMIT_MS);
  let source: ParsedSource;
  try {
    source = await read(state);
  } catch (e) {
    if (isRefusal(e)) {
      elapsed();
      return { refused: e.message };
    }
    throw new Error(`${label} crashed its reader: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`, { cause: e });
  }
  const plan = planImport(state, source, label);
  elapsed();
  if (plan.problems.length) return { refused: plan.problems.join(' ') };
  const ops = planOperations(plan, new Map(), [], { site: state.site }).map((op) => {
    const v = validateOperation(op);
    if (!v.ok) throw new Error(`${label} planned an operation the session refuses: ${JSON.stringify(v)}`);
    return v.op;
  });
  const { state: after } = applyOperations(state, ops);
  const blocking = introducedDiagnostics(validateState(state), validateState(after)).filter(blocksSaving);
  expect(blocking, `diagnostics importing ${label} added`).toEqual([]);
  return { ok: true };
}

/** Read `file` with the corpus reader `reader`, in memory, with checks 1 to 3 (checkRead). */
export const checkFile = (reader: CorpusReader, file: string, label: string) => checkRead((state) => read(reader, file, state), label);

/**
 * Read one small case (`text`, as a file of kind `reader` would hold it), plan it and apply it in memory, with checks 1
 * to 3. Says why the reader refused it, if it did.
 */
export const checkCase = (reader: 'web-page', text: string, label: string): Promise<{ refused: string } | { ok: true }> =>
  checkRead((state) => readWebPage(text, PAGE_URL, readerPages(state)), `${label} (${reader})`);
