import { describe, expect, it } from 'vitest';
import { checkPlan, planPostImport, readerPages } from '../../src/main/posts-import/plan';
import { readWordPress, readWxr } from '../../src/main/posts-import/wxr';
import { readCsvTable, RecordFileError } from '@shared/record-table';
import { caseProject, checkedPlan, checkRead, HarnessFailure, isRefusal, today } from './helpers/import-harness';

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

  it('takes the readers’ own wording of a damaged file as a refusal, with the error they read it by', () => {
    const xml = (() => {
      try {
        return readWxr('<rss><channel><item>', 'notes.xml');
      } catch (e) {
        return e;
      }
    })();
    expect(xml).toBeInstanceOf(Error);
    expect((xml as Error).cause).toBeDefined();
    expect(isRefusal(xml)).toBe(true);
    const csv = (() => {
      try {
        return readCsvTable('people.csv', 'name\n"never closed');
      } catch (e) {
        return e;
      }
    })();
    expect(csv).toBeInstanceOf(RecordFileError);
    expect((csv as Error).cause).toBeDefined();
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
    for (let i = 0; i < 6; i++) deep = new Error(`layer ${i}`, { cause: deep });
    expect(isRefusal(deep)).toBe(false);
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
});
