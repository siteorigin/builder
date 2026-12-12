import { describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { checkRecordImport, planRecordImport, recordCheckFailures } from '@pipeline/record-import';
import type { EditOperation } from '@shared/ops';
import { EngineError } from '@engine/tree';
import { checkPlan, planCheckFailures, planPostImport, readerPages } from '../../src/main/posts-import/plan';
import { readWordPress, readWxr } from '../../src/main/posts-import/wxr';
import { XmlError } from '../../src/main/posts-import/xml';
import { readCsvTable, RecordFileError } from '@shared/record-table';
import { caseProject, checkedPlan, checkRead, crashed, HarnessFailure, isRefusal, today } from './helpers/import-harness';

const EXPORT = 'tests/unit/fixtures/posts-import/wordpress/export.xml';

/** The fixture export, read as Import reads it. */
async function exportSource() {
  const read = await readWordPress(EXPORT, readerPages(caseProject()));
  if ('sites' in read) throw new Error('The fixture is one site.');
  return read;
}

describe('the import harness’s check 1', () => {
  it('takes a reader’s own error, saying why, as a refusal', () => {
    expect(isRefusal(new Error('notes.xml is not a WordPress export.'))).toBe(true);
    expect(isRefusal(new RecordFileError('people.csv is empty.'))).toBe(true);
    // A cause that is itself a refusal changes nothing.
    expect(isRefusal(new Error('notes.xml can’t be read.', { cause: new Error('ENOENT') }))).toBe(true);
  });

  it('keeps the very error a reader met behind the refusal it words, and fails it when it is a crash', () => {
    const crash = new TypeError('progress is broken');
    let thrown: unknown;
    try {
      readWxr('<rss><channel></channel></rss>', 'notes.xml', () => {
        throw crash;
      });
    } catch (e) {
      thrown = e;
    }
    expect((thrown as Error).message).toMatch(/notes\.xml is not a WordPress export that can be read: it is damaged\./);
    expect((thrown as Error).cause).toBe(crash);
    expect(isRefusal(thrown)).toBe(false);
  });

  it('takes the readers’ own wording of a damaged file as a refusal, with the error they read it by', () => {
    const xml = (() => {
      try {
        return readWxr('<rss><channel><item>', 'notes.xml');
      } catch (e) {
        return e;
      }
    })();
    expect(xml).toBeInstanceOf(Error);
    expect((xml as Error).cause).toBeInstanceOf(XmlError);
    expect(isRefusal(xml)).toBe(true);
    const csv = (() => {
      try {
        return readCsvTable('people.csv', 'name\n"never closed');
      } catch (e) {
        return e;
      }
    })();
    expect(csv).toBeInstanceOf(RecordFileError);
    expect(((csv as Error).cause as Error).message).toMatch(/never closed/);
    expect(isRefusal(csv)).toBe(true);
  });

  it('fails a JavaScript error, the harness’s own, and a refusal worded around either', () => {
    expect(isRefusal(new TypeError('x is undefined'))).toBe(false);
    expect(isRefusal(new HarnessFailure('A network read gave its sites again.'))).toBe(false);
    expect(isRefusal(Object.assign(new Error('expected 1 to be 2'), { name: 'AssertionError' }))).toBe(false);
    expect(isRefusal(new Error(''))).toBe(false);
    expect(isRefusal(new Error('wrapped', { cause: new SyntaxError('x') }))).toBe(false);
    // However deep it is kept.
    let deep: Error = new ReferenceError('x is not defined');
    for (let i = 0; i < 40; i++) deep = new Error(`layer ${i}`, { cause: deep });
    expect(isRefusal(deep)).toBe(false);
    // A chain that loops back on itself ends.
    const a = new Error('a');
    const b = new Error('b', { cause: a });
    a.cause = b;
    expect(isRefusal(a)).toBe(true);
    // A reader that words a crash as a refusal keeps the crash as its cause, and the case fails.
    const worded = new Error('notes.xml is not a WordPress export that can be read: it is damaged.', {
      cause: new TypeError('x is undefined')
    });
    expect(isRefusal(worded)).toBe(false);
    expect(
      isRefusal(new RecordFileError('people.csv can’t be read.', { cause: new Error('deeper', { cause: new RangeError('too far') }) }))
    ).toBe(false);
  });

  it('fails a read whose refusal hides a crash, and passes one that says why', async () => {
    await expect(checkRead(() => Promise.reject(new Error('damaged', { cause: new TypeError('x') })), 'crash')).rejects.toThrow(
      /crash crashed its reader/
    );
    await expect(checkRead(() => Promise.reject(new Error('notes.xml is not a WordPress export.')), 'refused')).resolves.toEqual({
      refused: 'notes.xml is not a WordPress export.'
    });
  });

  it('takes Import’s check refusing a plan the engine refuses as a refusal, not a crash', async () => {
    const source = await exportSource();
    // A block of a kind the engine doesn't know: the plan is made, and its check refuses it.
    const damaged = { ...source, posts: [{ ...source.posts[0]!, body: [{ type: 'zz', spans: [{ text: 'a' }] }] as never }] };
    const r = await checkRead(() => Promise.resolve(damaged), 'unknown block');
    expect(r).toEqual({
      refused: expect.stringMatching(/^The posts can’t be imported: .*text: expected text or blocks/) as unknown as string
    });
    // What stopped the check is kept, and is no failure.
    const plan = planPostImport(caseProject(), damaged, today);
    expect(planCheckFailures.get(plan)).toBeInstanceOf(Error);
    expect(planCheckFailures.get(plan)).not.toBeInstanceOf(TypeError);
    expect(crashed(planCheckFailures.get(plan))).toBe(false);
  });

  it('fails a plan whose check was stopped by a crash, though Import words it as a problem', async () => {
    const state = caseProject();
    const plan = planPostImport(state, await exportSource(), today, { check: false });
    // A menu the check can't read: it crashes where the check offers the menus, after the engine took the plan.
    plan.menus = [null as never];
    checkPlan(state, plan);
    expect(plan.problems).toEqual([expect.stringMatching(/^The posts can’t be imported: /)]);
    expect(() => checkedPlan(plan, 'menu')).toThrow(/menu crashed Import’s check of its plan: TypeError/);
  });

  it('fails a plan that crashes the planner, as it did before the check', async () => {
    const source = await exportSource();
    const damaged = { ...source, posts: [{ ...source.posts[0]!, body: [{ type: 'p', spans: [null] }] as never }] };
    await expect(checkRead(() => Promise.resolve(damaged), 'null span')).rejects.toThrow(TypeError);
  });

  it('keeps what stopped the check of records, and takes the engine refusing one as a refusal', () => {
    const state = applyOperations(createStarterState('business', 'Corpus', false), [
      {
        type: 'collection.create',
        collectionId: 'records',
        name: 'Records',
        kind: 'structured',
        hasBody: false,
        route: '/records/',
        fields: {}
      }
    ] as EditOperation[]).state;
    const table = readCsvTable('people.csv', 'title\nExample');
    const plan = planRecordImport(state, 'records', table, ['title'], 'skip', { check: false });
    expect(plan.problems).toEqual([]);
    // A record into a collection the project doesn't have: the operation is well formed, and the engine refuses it.
    plan.records[0]!.op = { ...plan.records[0]!.op, collectionId: 'nowhere' } as never;
    checkRecordImport(state, table, plan);
    expect(plan.problems).toHaveLength(1);
    expect(recordCheckFailures.get(plan)).toBeInstanceOf(EngineError);
    expect(crashed(recordCheckFailures.get(plan))).toBe(false);
  });
});
