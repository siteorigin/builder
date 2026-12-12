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
 * 4. importing the same file again and skipping what is there changes nothing, and updating it makes no duplicates. A
 *    file past an import's limits (#3652) is imported again first, as its review says to, until nothing is left out:
 *    each time brings only posts and pages that aren't there yet;
 * 5. Undo returns the project exactly as it was, and Redo brings the import back;
 * 6. the reader writes nothing beside the file it reads;
 * 7. for a file holding planted secrets (a WordPress seed's leak-check markers and password hashes, #3712), none of them
 *    reaches the imported project, in its state or in any file written to its folder.
 *
 * What came in is returned as a summary (counts, and the review's lines on what it leaves out) for the corpus manifest
 * to compare.
 *
 * A suite of many small cases (html5lib's) is checked lighter, by `checkCase`: each is read, planned and applied in
 * memory, with checks 1 to 3, so a thousand of them take seconds rather than a project session each. The fuzzer's
 * mutants are checked the same way, by `checkRead` and `checkFile`.
 */
import { lstatSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { expect } from 'vitest';
import type { ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { blocksSaving, introducedDiagnostics, validateState } from '@pipeline/validate';
import { applyOperations } from '@pipeline/apply';
import { validateOperation } from '@shared/ops';
import { secretForms } from '@shared/sources';
import { ProjectSession } from '../../../src/main/project/session';
import { readWordPress } from '../../../src/main/posts-import/wxr';
import { readMarkdownFolder } from '../../../src/main/posts-import/folder';
import { readWebPage } from '../../../src/main/posts-import/web-page';
import { readSavedPage } from './import-harness-address';
import {
  knownPosts,
  planCheckFailures,
  planOperations,
  planPostImport,
  readerPages,
  selectPlan,
  type PostImportPlan
} from '../../../src/main/posts-import/plan';
import { offeredDownloads } from '../../../src/main/posts-import/preview';
import type { ParsedSource } from '../../../src/main/posts-import/source';

/**
 * The readers the harness drives, by the kind of file a corpus entry names: a WordPress export, a folder of Markdown
 * posts, a saved web page read as if fetched from `PAGE_URL`, a page read by its address from a folder of the files
 * saved from its site (`web-address`, #5608: import-harness-address.ts), or a file given to Import as a whole (a
 * database dump, a backup, or a website's folder or ZIP file, #5596), told apart as Import tells it and read by the
 * reader Import picks for it.
 */
export type CorpusReader = 'wxr' | 'markdown-folder' | 'web-page' | 'web-address' | 'file';

/** Where a saved web page is read as having come from. */
export const PAGE_URL = 'https://corpus.example/notes/page/';

/** What an import brought, as a corpus manifest records it: small enough to read, steady across reader changes. */
export interface ImportSummary {
  posts: number;
  pages: number;
  /** The pictures the plan would copy in, and those it found missing. */
  pictures: number;
  missingPictures: number;
  /** The addresses the review offers to download the missing pictures from (#2131), each once. Recorded only where an entry states it. */
  offeredDownloads?: number;
  /** What the review says it leaves out, line by line. */
  skipped: string[];
}

/** JavaScript's own errors: a reader that throws one has failed, whatever its message says. */
const CRASHES = [TypeError, RangeError, ReferenceError, SyntaxError, EvalError, URIError];

/** A check of the harness's own failing inside a read: never a reader's refusal, whatever it says. */
export class HarnessFailure extends Error {}

/** `run`, a step of the harness's own (a scratch folder made or removed), whose failure is a HarnessFailure (check 1). */
export function harnessStep<T>(what: string, run: () => T): T {
  try {
    return run();
  } catch (e) {
    throw new HarnessFailure(`${what}: ${e instanceof Error ? e.message : String(e)}`, { cause: e });
  }
}

/**
 * Check 1: whether `e` is a reader refusing a file, with its reason, rather than a failure. A failed assertion, or a
 * HarnessFailure, thrown inside a read is the harness's, and fails the case.
 */
export const isRefusal = (e: unknown): e is Error => e instanceof Error && !!e.message && !crashed(e);

/** Whether `e`, or an error it was made from (its cause, as a reader keeps it when it words a refusal), is a failure. */
export function crashed(e: unknown): boolean {
  const seen = new Set<unknown>();
  for (let at = e; at instanceof Error && !seen.has(at) && seen.size < 64; at = at.cause) {
    seen.add(at);
    if (CRASHES.some((E) => at instanceof E) || at instanceof HarnessFailure || at.name === 'AssertionError') return true;
  }
  return false;
}

/**
 * `plan`, failing the case when Import's check of it was stopped by a failure rather than refused by the engine: the
 * check words either as a problem (checkPlan, plan.ts), and keeps the error behind it (check 1).
 */
export function checkedPlan(plan: PostImportPlan, label: string): PostImportPlan {
  const e = planCheckFailures.get(plan);
  if (e !== undefined && crashed(e))
    throw new Error(`${label} crashed Import’s check of its plan: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`, {
      cause: e
    });
  return plan;
}

/** `source` planned against `state`, as Import's review plans it, and checked as it checks the plan. */
const planImport = (state: ProjectState, source: ParsedSource, label: string) => checkedPlan(planPostImport(state, source, today), label);

/** How long one read and plan may take, generous enough for a slow machine running other tests. */
export const READ_LIMIT_MS = 60_000;

/** A fixed day to plan on, so whether a post counts as scheduled doesn't change from one run to the next. */
export const today = '2026-12-11';

async function read(reader: CorpusReader, file: string, state: ProjectState, address?: string): Promise<ParsedSource> {
  switch (reader) {
    case 'wxr':
      return readWordPress(file, readerPages(state), undefined, knownPosts(state), true);
    case 'markdown-folder':
      return readMarkdownFolder(file, readerPages(state), undefined, undefined, knownPosts(state));
    case 'web-page':
      return readWebPage(readFileSync(file, 'utf8'), PAGE_URL, readerPages(state));
    case 'web-address':
      if (!address) throw new HarnessFailure(`${file} is read by its address, and none was given.`);
      return readSavedPage(file, address, readerPages(state));
    case 'file': {
      // Imported when asked for: the files harness imports this one for its checks. Its failing to load is the harness's.
      const { readWhole } = await import('./import-harness-files').catch((e: unknown) => {
        throw new HarnessFailure(`The files harness didn't load: ${e instanceof Error ? e.message : String(e)}`, { cause: e });
      });
      return readWhole(file, state);
    }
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
    offeredDownloads: offeredDownloads(plan).length,
    skipped: [...plan.skipped]
  };
}

/** Read `file` and plan it against `state`, as Import's review does. */
async function readAndPlan(
  reader: CorpusReader,
  file: string,
  state: ProjectState,
  address?: string
): Promise<{ refused: string } | { plan: PostImportPlan }> {
  const started = performance.now();
  let source: ParsedSource;
  try {
    source = await read(reader, file, state, address);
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

/**
 * Check 7: where each of the `planted` values reached a project, in its `state` or in a file in its folder `dir`, as
 * `<where>: <value>`. None for a project they never reached. A value is looked for as text may carry it (secretForms): as
 * written, as JSON writes it, and encoded as an address or a form does.
 */
export function plantedLeaks(planted: readonly string[], state: ProjectState, dir: string): string[] {
  if (!planted.length) return [];
  const leaks: string[] = [];
  const forms = planted.map((v) => [v, secretForms(v)] as const);
  const reached = (where: string, text: string) => {
    for (const [v, all] of forms) if (all.some((f) => text.includes(f))) leaks.push(`${where}: ${v}`);
  };
  reached('the project', JSON.stringify(state));
  for (const written of readdirSync(dir, { recursive: true, encoding: 'utf8' }).sort())
    if (lstatSync(join(dir, written)).isFile()) reached(written.split('\\').join('/'), readFileSync(join(dir, written), 'latin1'));
  return leaks;
}

/** How many steps the project's History has applied. */
const applied = (s: ProjectSession) => s.historyInfo().entries.filter((e) => e.applied).length;

/** What came in, and for a file past an import's limits, what each import of it again brought. */
export type ImportOutcome = { refused: string } | { summary: ImportSummary; rest?: ImportSummary[] };

/** A line of the review saying an import left posts or pages out past its limit, which importing again brings. */
const OVER_LIMIT = /: an import brings at most [\d,]+ new ones\. Import the same \w+ again afterwards to bring the rest\.$/;
/** The most times a file past the limits is imported again, so a plan that never runs out stops the test. */
const MAX_AGAIN = 10;

/**
 * Import `file` into a new project made from a starter, run every check, and say what came in, or why the reader
 * refused it. The project is removed afterwards.
 */
export async function importAndCheck(
  reader: CorpusReader,
  file: string,
  /**
   * A known bug that breaks check 4 for this file: importing it again adds its posts or pages again (#5559 was one, #5617 is one). The
   * harness then checks that it still does, so the fix is noticed, and runs the other checks as usual.
   */
  known: { reimportDuplicates?: number } = {},
  /** The secrets planted in the file, which must not reach the project (check 7). */
  planted: readonly string[] = [],
  /** For a page read by its address (`web-address`), that address: `file` is the folder of its site's saved files. */
  address?: string
): Promise<ImportOutcome> {
  const around = statSync(file).isDirectory() ? file : dirname(file);
  const beside = listing(around);
  const dir = mkdtempSync(join(tmpdir(), 'so-import-corpus-'));
  const s = await ProjectSession.create(dir, createStarterState('business', 'Corpus', false));
  try {
    const first = await readAndPlan(reader, file, s.state, address);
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

    // Past an import's limits, the same file again brings what was left out, and nothing that is already here.
    const rest: ImportSummary[] = [];
    for (let last = plan; last.skipped.some((line) => OVER_LIMIT.test(line));) {
      expect(rest.length, `times ${file} was imported again to bring what its limits left out`).toBeLessThan(MAX_AGAIN);
      const next = await readAndPlan(reader, file, s.state);
      if ('refused' in next) throw new Error(`${file} was read once and refused the next time: ${next.refused}`);
      const more = selectPlan(next.plan, 'skip');
      expect(more.posts.length + more.pages.length, `posts and pages importing ${file} again brings`).toBeGreaterThan(0);
      expect(
        more.posts.filter((p) => p.existing).length + more.pages.filter((p) => p.existing).length,
        `posts and pages already here that importing ${file} again brings`
      ).toBe(0);
      const brought = await s.apply(
        { operations: planOperations(more, new Map(), [], { site: s.state.site }) },
        { label: 'Import the rest', source: 'user' }
      );
      expect(brought, `importing ${file} again to bring the rest`).toMatchObject({ ok: true });
      rest.push(summarize(more));
      last = next.plan;
    }
    const imported = structuredClone(s.state);

    // Check 7.
    expect(plantedLeaks(planted, imported, dir), `planted secrets in the project ${file} was imported into`).toEqual([]);

    // Check 3.
    const blocking = introducedDiagnostics(diagnosticsBefore, validateState(imported)).filter(blocksSaving);
    expect(blocking, `diagnostics the import of ${file} added`).toEqual([]);

    // Check 4: the same file again, skipping what is here, changes nothing.
    const again = await readAndPlan(reader, file, s.state, address);
    if ('refused' in again) throw new Error(`${file} was read once and refused the second time: ${again.refused}`);
    if (known.reimportDuplicates) {
      const skipping = selectPlan(again.plan, 'skip');
      const twice = [...skipping.posts, ...skipping.pages].filter((p) => !p.existing);
      expect(
        twice.length,
        `posts and pages ${file} still imports a second time (#${known.reimportDuplicates}): update its manifest`
      ).toBeGreaterThan(0);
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

    // Check 5: the import is one History entry, which Undo takes back whole and Redo brings back; each import of the
    // rest is one more.
    for (let n = 0; n <= rest.length; n++) expect((await s.undo()).ok).toBe(true);
    expect(s.state, `the project after undoing the import of ${file}`).toEqual(before);
    for (let n = 0; n <= rest.length; n++) expect((await s.redo()).ok).toBe(true);
    expect(s.state, `the project after redoing the import of ${file}`).toEqual(imported);

    return rest.length ? { summary: summarize(plan), rest } : { summary: summarize(plan) };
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

/** Read `file` with the corpus reader `reader` (by `address`, for `web-address`), in memory, with checks 1 to 3 (checkRead). */
export const checkFile = (reader: CorpusReader, file: string, label: string, address?: string) =>
  checkRead((state) => read(reader, file, state, address), label);

/**
 * Read one small case (`text`, as a file of kind `reader` would hold it), plan it and apply it in memory, with checks 1
 * to 3. Says why the reader refused it, if it did.
 */
export const checkCase = (reader: 'web-page', text: string, label: string): Promise<{ refused: string } | { ok: true }> =>
  checkRead((state) => readWebPage(text, PAGE_URL, readerPages(state)), `${label} (${reader})`);
