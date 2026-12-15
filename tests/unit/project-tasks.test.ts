/**
 * The project's to-do list (#1927): `siteorigin/tasks.json`, changed only through the task operations (undo, redo,
 * History), carried by Duplicate project and saved versions (beside a Git snapshot's tree, never in it), and left out of
 * every export, the website, a live session's guests and the AI.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EditOperation } from '@shared/ops';
import type { LiveNote } from '@shared/live/notes';
import type { ProjectState, ProjectTasksDoc } from '@shared/types';
import { SCHEMA_VERSION } from '@shared/types';

const env = vi.hoisted(() => ({ userData: '' }));
vi.mock('electron', () => ({ app: { getPath: () => env.userData, isPackaged: false } }));

const { validateOperation } = await import('@shared/ops');
const { tasksDocProblem } = await import('@shared/task-schemas');
const { MAX_TASKS, TASKS_FILE, isTaskOp, newTaskId, noteTaskParts, notesTickedOff, rewrittenSourceNote, taskFromNote, taskTargetFound } =
  await import('@shared/tasks');
const { TEXT_LIMITS } = await import('@shared/text-limits');
const { createStarterState } = await import('@catalogue/starters');
const { applyOperations } = await import('@pipeline/apply');
const { generateProject } = await import('@generator/index');
const { isCanonicalPath, foreignDocument, readState, stateToDocs, ProjectFormatError } = await import('../../src/main/project/documents');
const { ProjectSession } = await import('../../src/main/project/session');
const { docChanges } = await import('../../src/main/project/turn-review');
const { copyProjectSource, isPrivateProjectFile, isProjectTasks } = await import('../../src/main/export');
const { createPreviewStage, removePreviewStage, syncPreviewStage } = await import('../../src/main/runtime/stage');
const { previewFsPolicy } = await import('../../src/runtime/policy');
const { publicationState } = await import('../../src/main/publication');
const { liveSnapshot } = await import('../../src/shared/live/snapshot');
const { canEditOperation, checkEditBatch } = await import('../../src/shared/live/capabilities');
const { checkHeld, heldSummary, placeOf, readFields, shownField, typedText } = await import('@shared/held');
const { describeReview } = await import('../../src/renderer/src/lib/versions');

const dirs: string[] = [];
const temp = (name: string) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), `so-tasks-${name}-`)));
  dirs.push(d);
  return d;
};
beforeEach(() => {
  env.userData = temp('userdata');
});
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

const fresh = () => createStarterState('business', 'Harbour Pottery', false);
const apply = (s: ProjectState, ops: EditOperation[]) => applyOperations(s, ops).state;
const ids = (s: ProjectState) => (s.tasks?.items ?? []).map((t) => t.id);
/** Words no output outside the project may ever carry. */
const SECRET = 'Chase Ana for the unpaid deposit';
const A = 'task_aaaa1111';
const B = 'task_bbbb2222';
const C = 'task_cccc3333';
const add = (taskId: string, title: string, extra: Partial<EditOperation & { type: 'task.add' }> = {}): EditOperation =>
  ({ type: 'task.add', taskId, title, ...extra }) as EditOperation;
const listed = (s = fresh()) =>
  apply(s, [add(A, 'Replace the placeholder quotes'), add(B, SECRET, { note: 'She said Friday.' }), add(C, 'Finish the privacy page')]);

describe('the task operations', () => {
  it('take a title of one line up to its limit, a note, a link and a task ID, and refuse anything else whole', () => {
    expect(validateOperation(add(A, 'x'.repeat(TEXT_LIMITS.taskTitle))).ok).toBe(true);
    expect(
      validateOperation(add(A, 'Wire the form', { note: 'x'.repeat(TEXT_LIMITS.taskNote), target: { kind: 'site', field: 'baseUrl' } })).ok
    ).toBe(true);
    expect(validateOperation(add(A, 'x'.repeat(TEXT_LIMITS.taskTitle + 1))).ok).toBe(false);
    expect(validateOperation(add(A, 'Wire the form', { note: 'x'.repeat(TEXT_LIMITS.taskNote + 1) })).ok).toBe(false);
    expect(validateOperation(add(A, '   ')).ok).toBe(false);
    expect(validateOperation(add(A, 'Two\nlines')).ok).toBe(false);
    expect(validateOperation(add(A, 'Two\rlines')).ok).toBe(false);
    expect(validateOperation(add('n_abcdefgh', 'Wrong kind of ID')).ok).toBe(false);
    expect(validateOperation(add(A, 'Bad link', { target: { kind: 'site', field: 'globalCss' } as never })).ok).toBe(false);
    // An entry is found by its ID alone, which is unique across the project.
    expect(validateOperation(add(A, 'Bad link', { target: { kind: 'entry', collectionId: 'news', entryId: 'en_1' } as never })).ok).toBe(
      false
    );
    expect(validateOperation(add(A, 'Entry link', { target: { kind: 'entry', entryId: 'en_1' } })).ok).toBe(true);
    expect(validateOperation({ type: 'task.update', taskId: A, note: null, target: null }).ok).toBe(true);
    expect(validateOperation({ type: 'task.move', taskId: A, anchorId: B, side: 'between' }).ok).toBe(false);
    expect(TASKS_FILE).toBe('siteorigin/tasks.json');
    expect(newTaskId()).toMatch(/^task_[a-z0-9]{8}$/);
    expect(isTaskOp({ type: 'task.clearCompleted' })).toBe(true);
    expect(isTaskOp({ type: 'brief.update' })).toBe(false);
  });

  it('add tasks in order or before another, each with its own ID, and the list is no document once it is empty', () => {
    const s = fresh();
    expect(s.tasks).toBeUndefined();
    const one = apply(s, [add(A, 'Replace the placeholder quotes', { note: '', target: { kind: 'page', pageId: 'home' } })]);
    expect(one.tasks).toEqual({
      schemaVersion: SCHEMA_VERSION,
      items: [{ id: A, title: 'Replace the placeholder quotes', done: false, target: { kind: 'page', pageId: 'home' } }]
    });
    const three = apply(one, [add(B, 'Second', { note: 'Ask Ana' }), add(C, 'First', { beforeId: A })]);
    expect(ids(three)).toEqual([C, A, B]);
    expect(three.tasks?.items[2]).toEqual({ id: B, title: 'Second', done: false, note: 'Ask Ana' });
    expect(() => apply(three, [add(A, 'Again')])).toThrow(/already has a task/);
    expect(() => apply(three, [add('task_dddd4444', 'Lost', { beforeId: 'task_zzzz9999' })])).toThrow(/no task task_zzzz9999/);
    // Removing the last task leaves no list at all, as for a project that never had one.
    expect(apply(one, [{ type: 'task.remove', taskId: A }]).tasks).toBeUndefined();
    // Nothing else in the project changes, and the state given is never changed.
    expect(one.tasks?.items).toHaveLength(1);
    const { tasks: _tasks, ...rest } = three;
    expect(rest).toEqual(s);
  });

  it('hold at most MAX_TASKS tasks, completed ones included', () => {
    const taskIds = Array.from({ length: MAX_TASKS }, (_, i) => `task_${String(i).padStart(8, '0')}`);
    const full = apply(
      fresh(),
      taskIds.map((id, i) => add(id, `Task ${i}`))
    );
    expect(full.tasks?.items).toHaveLength(MAX_TASKS);
    expect(() => apply(full, [add('task_overflow1', 'One more')])).toThrow(new RegExp(`at most ${MAX_TASKS}`));
    const allDone = apply(
      full,
      taskIds.map((taskId) => ({ type: 'task.setDone', taskId, done: true }) as EditOperation)
    );
    expect(() => apply(allDone, [add('task_overflow1', 'One more')])).toThrow(new RegExp(`at most ${MAX_TASKS}`));
    // A stored list over the limit is not read.
    expect(
      tasksDocProblem({
        schemaVersion: SCHEMA_VERSION,
        items: [...full.tasks!.items, { id: 'task_overflow1', title: 'One more', done: false }]
      })
    ).toMatch(/items/);
  });

  it('edit a title, a note and a link, each only when given, taking a note or link away with null', () => {
    const s = listed();
    const edited = apply(s, [
      { type: 'task.update', taskId: A, title: 'Replace the quotes on Home', target: { kind: 'section', pageId: 'home', nodeId: 'n_x' } }
    ]);
    expect(edited.tasks?.items[0]).toEqual({
      id: A,
      title: 'Replace the quotes on Home',
      done: false,
      target: { kind: 'section', pageId: 'home', nodeId: 'n_x' }
    });
    expect(edited.tasks?.items[1]).toEqual(s.tasks?.items[1]);
    const cleared = apply(edited, [
      { type: 'task.update', taskId: A, target: null },
      { type: 'task.update', taskId: B, note: null }
    ]);
    expect(cleared.tasks?.items[0]).not.toHaveProperty('target');
    expect(cleared.tasks?.items[1]).not.toHaveProperty('note');
    expect(apply(s, [{ type: 'task.update', taskId: B, note: '' }]).tasks?.items[1]).not.toHaveProperty('note');
    expect(apply(s, [{ type: 'task.update', taskId: A, note: 'Use the ones from the survey' }]).tasks?.items[0].note).toBe(
      'Use the ones from the survey'
    );
    expect(() => apply(s, [{ type: 'task.update', taskId: A }])).toThrow(/needs a title, note, link or place in the AI queue/);
    expect(() => apply(s, [{ type: 'task.update', taskId: 'task_zzzz9999', title: 'Gone' }])).toThrow(/no task/);
  });

  it('tick a task off and back, move it beside another, and clear the completed ones, keeping the rest in order', () => {
    const s = listed();
    const ticked = apply(s, [{ type: 'task.setDone', taskId: B, done: true }]);
    expect(ticked.tasks?.items.map((t) => t.done)).toEqual([false, true, false]);
    // Ticking a task that is already done changes nothing.
    expect(applyOperations(ticked, [{ type: 'task.setDone', taskId: B, done: true }]).state.tasks).toBe(ticked.tasks);
    expect(apply(ticked, [{ type: 'task.setDone', taskId: B, done: false }]).tasks?.items[1].done).toBe(false);
    expect(ids(apply(s, [{ type: 'task.move', taskId: C, anchorId: A, side: 'before' }]))).toEqual([C, A, B]);
    expect(ids(apply(s, [{ type: 'task.move', taskId: A, anchorId: C, side: 'after' }]))).toEqual([B, C, A]);
    expect(ids(apply(s, [{ type: 'task.move', taskId: A, anchorId: B, side: 'after' }]))).toEqual([B, A, C]);
    expect(() => apply(s, [{ type: 'task.move', taskId: A, anchorId: A, side: 'after' }])).toThrow(/beside itself/);
    expect(() => apply(s, [{ type: 'task.move', taskId: A, anchorId: 'task_zzzz9999', side: 'after' }])).toThrow(/no task/);
    // A task moves among its own group, in the places that group holds: a completed task between them keeps its place,
    // so a move down and back up leaves the list as it was.
    const D = 'task_dddd4444';
    const mixed = apply(apply(s, [add(D, 'Done already', { beforeId: B })]), [{ type: 'task.setDone', taskId: D, done: true }]);
    expect(ids(mixed)).toEqual([A, D, B, C]);
    const up = apply(mixed, [{ type: 'task.move', taskId: B, anchorId: A, side: 'before' }]);
    expect(ids(up)).toEqual([B, D, A, C]);
    expect(ids(apply(up, [{ type: 'task.move', taskId: B, anchorId: A, side: 'after' }]))).toEqual([A, D, B, C]);
    expect(() => apply(mixed, [{ type: 'task.move', taskId: B, anchorId: D, side: 'before' }])).toThrow(
      /among the tasks to do, or among the completed ones/
    );
    const cleared = apply(apply(s, [{ type: 'task.setDone', taskId: B, done: true }]), [{ type: 'task.clearCompleted' }]);
    expect(ids(cleared)).toEqual([A, C]);
    // With nothing completed, clearing changes nothing; with everything completed, it leaves no list.
    expect(applyOperations(s, [{ type: 'task.clearCompleted' }]).state.tasks).toBe(s.tasks);
    expect(
      apply(
        apply(
          s,
          [A, B, C].map((taskId) => ({ type: 'task.setDone', taskId, done: true }) as EditOperation)
        ),
        [{ type: 'task.clearCompleted' }]
      ).tasks
    ).toBeUndefined();
  });

  it('lead to Published by, Languages and Privacy & cookies, and say they are there', () => {
    for (const field of ['identity', 'language', 'privacyConsent'] as const)
      expect(taskTargetFound(fresh(), { kind: 'site', field })).toBe(true);
  });

  it('say whether the place a task leads to is still there', () => {
    const s = apply(fresh(), [
      { type: 'collection.create', collectionId: 'news', name: 'News' } as EditOperation,
      { type: 'entry.create', collectionId: 'news', entryId: 'en_launch1', title: 'Launch' } as EditOperation
    ]);
    expect(taskTargetFound(s, { kind: 'entry', entryId: 'en_launch1' })).toBe(true);
    const pageId = s.site.homePageId!;
    const nodeId = s.pages[pageId].rootIds[0];
    expect(taskTargetFound(s, { kind: 'page', pageId })).toBe(true);
    expect(taskTargetFound(s, { kind: 'page', pageId: 'gone' })).toBe(false);
    expect(taskTargetFound(s, { kind: 'section', pageId, nodeId })).toBe(true);
    expect(taskTargetFound(s, { kind: 'section', pageId, nodeId: 'n_gone' })).toBe(false);
    expect(taskTargetFound(s, { kind: 'entry', entryId: 'en_gone' })).toBe(false);
    expect(taskTargetFound(s, { kind: 'site', field: 'name' })).toBe(true);
  });

  it('keep the note a task was made from for the task’s life, and make a note a task once (#4040)', () => {
    const s = apply(fresh(), [
      add(A, 'Swap the hero photo', { sourceNoteId: 'n-photo001', sourceNoteText: 'Swap the hero photo' }),
      add(B, 'Fix the menu')
    ]);
    expect(s.tasks!.items[0]).toEqual({
      id: A,
      title: 'Swap the hero photo',
      done: false,
      sourceNoteId: 'n-photo001',
      sourceNoteText: 'Swap the hero photo'
    });
    expect(taskFromNote(s, 'n-photo001')?.id).toBe(A);
    expect(taskFromNote(s, 'n-other001')).toBeUndefined();
    // Edits, ticks and moves keep it.
    const edited = apply(s, [
      { type: 'task.update', taskId: A, title: 'Swap the photo', note: 'The client sent one.', queued: true },
      { type: 'task.move', taskId: A, anchorId: B, side: 'after' },
      { type: 'task.setDone', taskId: A, done: true }
    ]);
    // What the note said goes with it, whatever the task is changed to (#5749).
    expect(edited.tasks!.items[1]).toMatchObject({ id: A, done: true, sourceNoteId: 'n-photo001', sourceNoteText: 'Swap the hero photo' });
    // A second task from the same note is refused, its task done or not; removing it frees the note.
    for (const at of [s, edited])
      expect(() => apply(at, [add(C, 'Swap it again', { sourceNoteId: 'n-photo001', sourceNoteText: 'Swap the hero photo' })])).toThrow(
        /already a task/
      );
    const freed = apply(edited, [{ type: 'task.remove', taskId: A }]);
    expect(
      taskFromNote(
        apply(freed, [add(C, 'Swap it again', { sourceNoteId: 'n-photo001', sourceNoteText: 'Swap the hero photo' })]),
        'n-photo001'
      )?.id
    ).toBe(C);
    // Only a note's ID is one, and only a note's words are what it said; the two go together (#5749).
    expect(validateOperation(add(C, 'Bad', { sourceNoteId: 'not a note id', sourceNoteText: 'Swap it' })).ok).toBe(false);
    expect(validateOperation(add(C, 'Bad', { sourceNoteId: 'n-photo002', sourceNoteText: '  Swap it ' })).ok).toBe(false);
    expect(() => apply(fresh(), [add(C, 'Swap it', { sourceNoteId: 'n-photo002' })])).toThrow(/names the note and what it says/);
    expect(() => apply(fresh(), [add(C, 'Swap it', { sourceNoteText: 'Swap it' })])).toThrow(/names the note and what it says/);
  });

  it('name the notes whose tasks a change ticked off, and no others (#4040)', () => {
    const s = apply(fresh(), [
      add(A, 'Swap the hero photo', { sourceNoteId: 'n-photo001', sourceNoteText: 'Swap the hero photo' }),
      add(B, 'Fix the menu', { sourceNoteId: 'n-menu0001', sourceNoteText: 'Fix the menu' }),
      add(C, 'Finish the privacy page')
    ]);
    const ticked = apply(s, [
      { type: 'task.setDone', taskId: A, done: true },
      { type: 'task.setDone', taskId: C, done: true }
    ]);
    expect(notesTickedOff(s, ticked)).toEqual([{ id: 'n-photo001', text: 'Swap the hero photo' }]);
    // Already done, reopened, or added done in the same change: nothing ticked off by it.
    expect(notesTickedOff(ticked, ticked)).toEqual([]);
    expect(notesTickedOff(ticked, s)).toEqual([]);
    expect(notesTickedOff(fresh(), ticked)).toEqual([]);
  });

  it('name the note a task was made from as rewritten only while it is open and says something else (#5749)', () => {
    const [task] = apply(fresh(), [add(A, 'Keep the gallery', { sourceNoteId: 'n-photo001', sourceNoteText: 'Keep the gallery' })]).tasks!
      .items;
    const note = (text: string, resolved = false): LiveNote => ({
      id: 'n-photo001',
      text,
      authorName: 'Sam',
      authorRole: 'host',
      createdAt: 1,
      pageId: 'home',
      target: null,
      resolved
    });
    const rewritten = note('Remove the gallery');
    expect(rewrittenSourceNote(task, [rewritten])).toBe(rewritten);
    expect(rewrittenSourceNote(task, [note('Keep the gallery')])).toBeNull();
    expect(rewrittenSourceNote(task, [note('Remove the gallery', true)])).toBeNull();
    expect(rewrittenSourceNote(task, [])).toBeNull();
    // Only the note it was made from: another note saying something else is not it.
    expect(rewrittenSourceNote(task, [{ ...rewritten, id: 'n-other001' }, note('Keep the gallery')])).toBeNull();
    expect(rewrittenSourceNote(task, null)).toBeNull();
    expect(rewrittenSourceNote({ id: B, title: 'Fix the menu', done: false }, [rewritten])).toBeNull();
  });
});

describe('the to-do list on disk', () => {
  const write = (dir: string, docs: Map<string, string>) => {
    for (const [path, text] of docs) {
      mkdirSync(join(dir, path, '..'), { recursive: true });
      writeFileSync(join(dir, path), text);
    }
  };

  it('is a canonical document, written only while it holds a task, and read back as it was', async () => {
    expect(isCanonicalPath(TASKS_FILE)).toBe(true);
    expect(stateToDocs(fresh()).has(TASKS_FILE)).toBe(false);
    const s = apply(listed(), [
      { type: 'task.setDone', taskId: C, done: true },
      { type: 'task.update', taskId: A, target: { kind: 'site', field: 'favicon' } }
    ]);
    const docs = stateToDocs(s);
    expect(JSON.parse(docs.get(TASKS_FILE)!)).toEqual(s.tasks);
    expect(s.tasks?.items.map((t) => [t.done, !!t.note, !!t.target])).toEqual([
      [false, false, true],
      [false, true, false],
      [true, false, false]
    ]);
    const dir = temp('disk');
    write(dir, docs);
    expect((await readState(dir)).tasks).toEqual(s.tasks);
    // A list in another format is seen before the project is read, like every other document.
    writeFileSync(join(dir, TASKS_FILE), JSON.stringify({ ...s.tasks, schemaVersion: SCHEMA_VERSION + 1 }));
    expect(await foreignDocument(dir)).toEqual({ path: TASKS_FILE, version: SCHEMA_VERSION + 1 });
  });

  it('stops the read, naming the file, when the list is damaged', async () => {
    const dir = temp('damaged');
    write(dir, stateToDocs(fresh()));
    const item = { id: A, title: 'Wire the form', done: false };
    for (const [doc, why] of [
      [[], /is not a project to-do list/],
      [{ schemaVersion: SCHEMA_VERSION, items: [] }, /items/],
      [{ schemaVersion: SCHEMA_VERSION, items: [item, { ...item, title: 'Twice' }] }, /two tasks with the ID task_aaaa1111/],
      [{ schemaVersion: SCHEMA_VERSION, items: [{ ...item, done: 'yes' }] }, /items\.0\.done/],
      [{ schemaVersion: SCHEMA_VERSION, items: [{ ...item, target: { kind: 'page' } }] }, /items\.0\.target/],
      [{ schemaVersion: SCHEMA_VERSION, items: [{ ...item, colour: 'red' }] }, /is not a project to-do list/],
      [
        { schemaVersion: SCHEMA_VERSION, items: [{ ...item, sourceNoteId: 'no such id', sourceNoteText: 'Fix it' }] },
        /items\.0\.sourceNoteId/
      ],
      [{ schemaVersion: SCHEMA_VERSION, items: [{ ...item, sourceNoteId: 'n-photo001' }] }, /without the note’s ID and its words both/],
      [{ schemaVersion: SCHEMA_VERSION, items: [{ ...item, sourceNoteText: 'Fix it' }] }, /without the note’s ID and its words both/],
      [{ schemaVersion: SCHEMA_VERSION, items: [{ ...item, sourceNoteId: 'n-photo001', sourceNoteText: '' }] }, /items\.0\.sourceNoteText/],
      [
        {
          schemaVersion: SCHEMA_VERSION,
          items: [
            { ...item, sourceNoteId: 'n-photo001', sourceNoteText: 'Fix it' },
            { ...item, id: B, done: true, sourceNoteId: 'n-photo001', sourceNoteText: 'Fix it' }
          ]
        },
        /two tasks made from the note n-photo001/
      ]
    ] as Array<[unknown, RegExp]>) {
      expect(tasksDocProblem(doc), JSON.stringify(doc)).toMatch(why);
      writeFileSync(join(dir, TASKS_FILE), JSON.stringify(doc));
      await expect(readState(dir)).rejects.toThrow(ProjectFormatError);
      await expect(readState(dir)).rejects.toThrow(/siteorigin\/tasks\.json/);
    }
    expect(tasksDocProblem({ schemaVersion: SCHEMA_VERSION, items: [item] })).toBeNull();
    expect(
      tasksDocProblem({ schemaVersion: SCHEMA_VERSION, items: [{ ...item, sourceNoteId: 'n-photo001', sourceNoteText: 'Fix it' }] })
    ).toBeNull();
  });
});

describe('the to-do list in a project session', () => {
  async function session() {
    const dir = temp('session');
    const s = await ProjectSession.create(dir, fresh());
    return { dir, s };
  }
  const onDisk = (dir: string): ProjectTasksDoc | null =>
    existsSync(join(dir, TASKS_FILE)) ? JSON.parse(readFileSync(join(dir, TASKS_FILE), 'utf8')) : null;

  it('saves each change as a History step of its own, survives reopening, and undoes back to no list at all', async () => {
    const { dir, s } = await session();
    expect(onDisk(dir)).toBeNull();
    expect((await s.apply({ operations: [add(A, 'Replace the placeholder quotes')] }, { label: 'Add project task' })).ok).toBe(true);
    expect((await s.apply({ operations: [{ type: 'task.setDone', taskId: A, done: true }] }, { label: 'Complete project task' })).ok).toBe(
      true
    );
    expect(onDisk(dir)).toEqual({ schemaVersion: SCHEMA_VERSION, items: [{ id: A, title: 'Replace the placeholder quotes', done: true }] });
    expect(
      s
        .historyInfo()
        .entries.slice(-2)
        .map((e) => e.label)
    ).toEqual(['Add project task', 'Complete project task']);
    // A change that changes nothing (ticking a done task, clearing with nothing to clear) makes no step.
    const steps = s.historyInfo().entries.length;
    expect((await s.apply({ operations: [{ type: 'task.setDone', taskId: A, done: true }] }, { label: 'Complete project task' })).ok).toBe(
      true
    );
    expect(
      (
        await s.apply(
          {
            operations: [
              { type: 'task.setDone', taskId: A, done: false },
              { type: 'task.setDone', taskId: A, done: true }
            ]
          },
          { label: 'Complete project task' }
        )
      ).ok
    ).toBe(true);
    expect(s.historyInfo().entries.length).toBe(steps);
    expect(
      (await s.apply({ operations: [{ type: 'task.update', taskId: A, title: 'Replace the quotes' }] }, { label: 'Edit project task' })).ok
    ).toBe(true);
    expect(
      (
        await s.apply(
          { operations: [{ type: 'task.update', taskId: A, title: 'Replace the placeholder quotes' }] },
          { label: 'Edit project task' }
        )
      ).ok
    ).toBe(true);
    expect(
      s
        .historyInfo()
        .entries.slice(-2)
        .map((e) => e.label)
    ).toEqual(['Edit project task', 'Edit project task']);
    expect(s.historyInfo().entries.length).toBe(steps + 2);
    await s.undo();
    await s.undo();
    await s.close();

    const again = await ProjectSession.open(dir, 'test');
    expect(again.state.tasks?.items[0].done).toBe(true);
    expect((await again.undo()).ok).toBe(true);
    expect(again.state.tasks?.items).toEqual([{ id: A, title: 'Replace the placeholder quotes', done: false }]);
    expect((await again.undo()).ok).toBe(true);
    // The first task made the file: undoing it removes the file, rather than keeping the list that was there.
    expect(again.state.tasks).toBeUndefined();
    expect(onDisk(dir)).toBeNull();
    expect((await again.redo()).ok).toBe(true);
    expect((await again.redo()).ok).toBe(true);
    expect(again.state.tasks?.items[0]).toEqual({ id: A, title: 'Replace the placeholder quotes', done: true });
    expect(onDisk(dir)?.items[0].done).toBe(true);
    await again.close();
  });

  it('is changed by a run only as its task tool composed the change, never alone or beside another change (#1928)', async () => {
    const { dir, s } = await session();
    for (const ops of [
      [add(A, 'Written by a model')],
      [{ type: 'site.update', name: 'Elsewhere' }, add(A, 'Slipped in')],
      [{ type: 'task.setDone', taskId: A, done: true }],
      [{ type: 'task.clearCompleted' }],
      [{ type: 'task.remove', taskId: A }]
    ] as EditOperation[][]) {
      const r = await s.apply({ operations: ops }, { label: 'AI', source: 'ai' });
      expect(r.ok).toBe(false);
      expect(r.error?.code).toBe('SCOPE_MISMATCH');
    }
    expect(s.state.tasks).toBeUndefined();
    expect(s.state.site.name).toBe('Harbour Pottery');
    expect(onDisk(dir)).toBeNull();
    // With the tool's grant: exactly the batch it composed, in order, and nothing it never composes.
    const granted = [add(A, 'Replace the quotes')] as EditOperation[];
    const refusedWith = async (operations: EditOperation[], grant: EditOperation[]) =>
      (await s.apply({ operations }, { label: 'AI', source: 'ai', taskWrite: { ops: grant } })).error?.message;
    expect(await refusedWith([add(A, 'Something else')], granted)).toMatch(/only the changes it composed/);
    expect(await refusedWith([...granted, add(B, 'Extra')], granted)).toMatch(/only the changes it composed/);
    expect(await refusedWith([{ type: 'site.update', name: 'Elsewhere' }, ...granted] as EditOperation[], granted)).toMatch(
      /to-do list alone/
    );
    expect(await refusedWith([{ type: 'task.clearCompleted' }], [{ type: 'task.clearCompleted' }] as EditOperation[])).toMatch(
      /only the changes it composed/
    );
    // A move only as the grant names it: the one the tool composes to line a task up for the AI (#4032).
    expect(
      await refusedWith(
        [{ type: 'task.move', taskId: A, anchorId: B, side: 'before' }] as EditOperation[],
        [{ type: 'task.move', taskId: A, anchorId: B, side: 'after' }] as EditOperation[]
      )
    ).toMatch(/only the changes it composed/);
    const two = [add(A, 'One'), add(B, 'Two')];
    expect(await refusedWith([...two].reverse(), two)).toMatch(/only the changes it composed/);
    expect(s.state.tasks).toBeUndefined();
    const r = await s.apply({ operations: granted }, { label: 'AI', source: 'ai', taskWrite: { ops: granted } });
    expect(r.ok).toBe(true);
    expect(s.state.tasks?.items.map((t) => t.title)).toEqual(['Replace the quotes']);
    await s.close();
  });

  it('sees a list written outside the app', async () => {
    const { dir, s } = await session();
    writeFileSync(
      join(dir, TASKS_FILE),
      JSON.stringify({ schemaVersion: SCHEMA_VERSION, items: [{ id: A, title: 'Written by hand', done: false }] })
    );
    // An export's saved version waits for it to be read, rather than holding the project without it.
    expect(await s.captureExported('Exported')).toEqual({ changed: TASKS_FILE });
    expect((await s.reloadFromDisk()).ok).toBe(true);
    expect(s.state.tasks?.items[0].title).toBe('Written by hand');
    await s.close();
  });

  it('is carried by a saved version and brought back by restoring it, which one Undo takes back', async () => {
    const { dir, s } = await session();
    mkdirSync(join(dir, 'static', 'downloads'), { recursive: true });
    writeFileSync(join(dir, 'static', 'downloads', 'proposal.pdf'), '%PDF-1.4 draft');
    expect(
      (await s.apply({ operations: [add(A, 'Send /downloads/proposal.pdf'), add(B, SECRET)] }, { label: 'Add project task' })).ok
    ).toBe(true);
    const saved = await s.saveVersion('Two tasks');
    expect(saved.ok).toBe(true);
    const store = (
      s as unknown as { versions: { versions: Array<{ id: string; docs: Record<string, string>; media: Record<string, unknown> }> } }
    ).versions;
    const v = store.versions.find((x) => x.id === saved.id)!;
    expect(Object.keys(v.docs)).toContain(TASKS_FILE);
    // A file a task names is not one the site uses.
    expect(Object.keys(v.media)).not.toContain('static/downloads/proposal.pdf');

    // Ticked, added to and reordered since: the version's list comes back as it was saved.
    expect(
      (
        await s.apply(
          {
            operations: [
              { type: 'task.move', taskId: B, anchorId: A, side: 'before' },
              { type: 'task.setDone', taskId: A, done: true },
              add(C, 'Added later')
            ]
          },
          { label: 'Edit project tasks' }
        )
      ).ok
    ).toBe(true);
    const review = await s.reviewVersion(saved.id!);
    expect(review.review?.tasks).toBe(true);
    expect(review.review?.unchanged).toBe(false);
    expect(describeReview(review.review!)).toContain('Replaces the project’s to-do list with the one it saved');
    const restored = await s.restoreVersion(saved.id!, review.review!.revision);
    expect(restored.ok).toBe(true);
    expect(ids(s.state)).toEqual([A, B]);
    expect(s.state.tasks?.items.every((t) => !t.done)).toBe(true);
    expect(onDisk(dir)?.items.map((t) => t.id)).toEqual([A, B]);
    // The list the restore replaced comes back with one Undo.
    expect((await s.undo()).ok).toBe(true);
    expect(ids(s.state)).toEqual([B, A, C]);
    await s.close();
  });

  it('is taken away by restoring a version saved before there was a list, and a change to it alone is a version of its own', async () => {
    const { s } = await session();
    const before = await s.saveVersion('No tasks');
    expect((await s.apply({ operations: [add(A, 'Replace the placeholder quotes')] }, { label: 'Add project task' })).ok).toBe(true);
    const review = (await s.reviewVersion(before.id!)).review!;
    expect(review).toMatchObject({ tasks: true, unchanged: false, site: false });
    expect(review.pages).toEqual({ back: [], gone: [], changed: [] });
    // Only the list differs from the version saved before it: still a version of its own.
    const after = await s.saveVersion('One task');
    expect(after.ok).toBe(true);
    expect(after.id).not.toBe(before.id);
    expect((await s.restoreVersion(before.id!, review.revision)).ok).toBe(true);
    expect(s.state.tasks).toBeUndefined();
    await s.close();
  });
});

describe('History rows for the to-do list', () => {
  it('say how many tasks changed and how, never what they say or where they lead', () => {
    const s = fresh();
    const was = listed().tasks!;
    const now = apply(listed(), [
      { type: 'task.setDone', taskId: A, done: true },
      { type: 'task.update', taskId: B, title: `${SECRET} again`, target: { kind: 'page', pageId: 'home' } },
      { type: 'task.remove', taskId: C },
      add('task_dddd4444', 'New'),
      add('task_eeee5555', 'Newer')
    ]).tasks!;
    const rows = docChanges({ path: TASKS_FILE, before: was as never, after: now as never }, s);
    expect(rows).toEqual([
      { owner: 'Project tasks', property: '2 tasks', change: 'added' },
      { owner: 'Project tasks', property: 'Task', change: 'removed' },
      { owner: 'Project tasks', property: 'Done', change: 'changed', detail: '1 task ticked off' },
      { owner: 'Project tasks', property: 'Task', change: 'changed' }
    ]);
    expect(JSON.stringify(rows)).not.toMatch(/Ana|home|placeholder/);
    const linked = apply(listed(), [{ type: 'task.update', taskId: C, target: { kind: 'site', field: 'name' } }]).tasks!;
    expect(docChanges({ path: TASKS_FILE, before: was as never, after: linked as never }, s)).toEqual([
      { owner: 'Project tasks', property: 'Task', change: 'changed' }
    ]);
    const moved = apply(listed(), [{ type: 'task.move', taskId: C, anchorId: A, side: 'before' }]).tasks!;
    expect(docChanges({ path: TASKS_FILE, before: was as never, after: moved as never }, s)).toEqual([
      { owner: 'Project tasks', property: 'Order', change: 'changed' }
    ]);
    expect(docChanges({ path: TASKS_FILE, before: null, after: was as never }, s)).toEqual([
      { owner: 'Project tasks', property: '3 tasks', change: 'added' }
    ]);
  });
});

describe('copies and views of the project', () => {
  function project(): string {
    const dir = temp('src');
    mkdirSync(join(dir, 'siteorigin'), { recursive: true });
    writeFileSync(join(dir, 'siteorigin.project.json'), '{}');
    writeFileSync(join(dir, 'siteorigin/site.json'), '{}');
    writeFileSync(join(dir, TASKS_FILE), JSON.stringify(listed().tasks));
    return dir;
  }

  it('leave the list and an editor’s copies of it out of an export, and keep it in Duplicate project', async () => {
    const src = project();
    writeFileSync(join(src, 'siteorigin', 'tasks.json~'), SECRET);
    writeFileSync(join(src, 'siteorigin', 'tasks (1).json'), SECRET);
    // As a file manager names its copies, on macOS and Windows.
    writeFileSync(join(src, 'siteorigin', 'Copy of tasks.json'), SECRET);
    writeFileSync(join(src, 'siteorigin', 'tasks - Copy.json'), SECRET);
    mkdirSync(join(src, 'siteorigin', 'pages'), { recursive: true });
    writeFileSync(join(src, 'siteorigin', 'pages', 'tasks.json'), '{}');
    // A folder named like one is neither the list nor a copy of it.
    mkdirSync(join(src, 'siteorigin', 'client-tasks.json.d'), { recursive: true });
    writeFileSync(join(src, 'siteorigin', 'client-tasks.json.d', 'helper.js'), 'export default 1;');
    const exported = join(temp('export'), 'site');
    await copyProjectSource(src, exported);
    expect(existsSync(join(exported, 'siteorigin/site.json'))).toBe(true);
    expect(existsSync(join(exported, TASKS_FILE))).toBe(false);
    expect(existsSync(join(exported, 'siteorigin', 'tasks.json~'))).toBe(false);
    expect(existsSync(join(exported, 'siteorigin', 'tasks (1).json'))).toBe(false);
    expect(existsSync(join(exported, 'siteorigin', 'Copy of tasks.json'))).toBe(false);
    expect(existsSync(join(exported, 'siteorigin', 'tasks - Copy.json'))).toBe(false);
    // A page that happens to be called tasks is the site's own.
    expect(existsSync(join(exported, 'siteorigin', 'pages', 'tasks.json'))).toBe(true);
    expect(existsSync(join(exported, 'siteorigin', 'client-tasks.json.d', 'helper.js'))).toBe(true);
    const duplicate = join(temp('dup'), 'site');
    await copyProjectSource(src, duplicate, { keepPrivate: true });
    expect(readFileSync(join(duplicate, TASKS_FILE), 'utf8')).toBe(readFileSync(join(src, TASKS_FILE), 'utf8'));
  });

  it('know the list, and copies left beside it, by its path whatever its case, and nothing else by it', () => {
    for (const name of [
      'tasks.json',
      'tasks.json~',
      '.tasks.json.swp',
      '#tasks.json#',
      '.#tasks.json',
      'tasks.json.bak',
      'Tasks.JSON',
      'tasks (2).json',
      'tasks copy.json',
      'tasks - Copy.json',
      'Copy of tasks.json',
      'old-tasks.json'
    ])
      expect(isProjectTasks('/p', join('/p', 'siteorigin', name)), name).toBe(true);
    expect(isProjectTasks('/p', join('/p', 'SiteOrigin', 'TASKS.json'))).toBe(true);
    // Only at the top of siteorigin/: a page or a public file named for tasks is the site's own.
    // A folder there named for tasks is no copy of the list, and goes with an export.
    for (const p of [
      ['tasks.json'],
      ['siteorigin', 'pages', 'tasks.json'],
      ['static', 'siteorigin', 'tasks.json'],
      ['siteorigin', 'site.json'],
      ['siteorigin', 'build-tasks']
    ])
      expect(isProjectTasks('/p', join('/p', ...p)), p.join('/')).toBe(false);
    expect(isPrivateProjectFile('/p', join('/p', 'siteorigin', 'brief.json'))).toBe(true);
    expect(isPrivateProjectFile('/p', join('/p', 'siteorigin', 'Copy of tasks.json'))).toBe(true);
    expect(isPrivateProjectFile('/p', join('/p', 'siteorigin', 'site.json'))).toBe(false);
  });

  it('keep the list out of the preview’s copy and of what the preview server serves', async () => {
    const src = project();
    mkdirSync(join(src, 'node_modules', 'pkg'), { recursive: true });
    writeFileSync(join(src, 'node_modules', 'pkg', 'index.js'), '');
    const stage = await createPreviewStage(src, temp('stages'));
    try {
      expect(existsSync(join(stage, 'siteorigin', 'site.json'))).toBe(true);
      expect(existsSync(join(stage, TASKS_FILE))).toBe(false);
      writeFileSync(join(src, TASKS_FILE), SECRET);
      mkdirSync(join(src, 'siteorigin', 'build-tasks.json.d'), { recursive: true });
      writeFileSync(join(src, 'siteorigin', 'build-tasks.json.d', 'helper.js'), 'export default 1;');
      writeFileSync(join(src, 'siteorigin', '.tasks.json.swp'), SECRET);
      writeFileSync(join(src, 'siteorigin', 'site.json'), '{"changed":true}');
      await syncPreviewStage(src, stage);
      expect(readFileSync(join(stage, 'siteorigin', 'site.json'), 'utf8')).toBe('{"changed":true}');
      expect(existsSync(join(stage, TASKS_FILE))).toBe(false);
      expect(existsSync(join(stage, 'siteorigin', '.tasks.json.swp'))).toBe(false);
      expect(existsSync(join(stage, 'siteorigin', 'build-tasks.json.d', 'helper.js'))).toBe(true);
    } finally {
      await removePreviewStage(stage);
    }
    // The preview server refuses the list and any copy of it (Vite matches these without case, dotfiles included).
    expect(previewFsPolicy('/p').deny).toEqual(expect.arrayContaining(['**/siteorigin/*tasks*.json*']));
  });

  it('never reach the website, a publication or a live session’s guests', () => {
    const plain = fresh();
    const withTasks = listed(plain);
    const site = generateProject(withTasks);
    expect([...site]).toEqual([...generateProject(plain)]);
    expect([...site.values()].some((text) => String(text).includes(SECRET))).toBe(false);
    expect(publicationState(withTasks)).not.toHaveProperty('tasks');
    const shared = liveSnapshot(
      {
        state: withTasks,
        revision: 1,
        readOnly: false,
        aiBusy: false,
        runtime: 'starting',
        copyEditable: {},
        shipped: {},
        diagnostics: []
      },
      []
    );
    expect(shared.state).not.toHaveProperty('tasks');
    expect(JSON.stringify(shared)).not.toContain(SECRET);
    for (const role of ['collaborator', 'copy-editor', 'viewer'] as const) {
      for (const op of ['task.add', 'task.update', 'task.setDone', 'task.move', 'task.remove', 'task.clearCompleted'])
        expect(canEditOperation(role, op)).toBe(false);
      expect(checkEditBatch(role, { operations: [add(A, 'From a guest')] }).ok).toBe(false);
    }
  });
});

describe('typing in a task while the AI works', () => {
  it('is held as an edit of the task’s own title or note, and a new link is a gesture that waits', () => {
    const s = listed();
    const op: EditOperation = { type: 'task.update', taskId: A, title: 'Replace the quotes on Home' };
    const reads = readFields(s, [op]);
    expect(reads).toEqual([{ found: true, value: { title: 'Replace the placeholder quotes' } }]);
    expect(typedText(op)).toBe('Replace the quotes on Home');
    expect(shownField(op, { title: 'Earlier title' })).toBe('Earlier title');
    expect(placeOf(s, op)).toBe('Project tasks');
    const base = reads!.map((r) => (r.found ? r.value : undefined));
    expect(checkHeld(apply(s, [{ type: 'task.setDone', taskId: A, done: true }]), [op], base)).toEqual({ kind: 'apply' });
    expect(checkHeld(apply(s, [{ type: 'task.update', taskId: A, title: 'Changed elsewhere' }]), [op], base).kind).toBe('changed');
    expect(checkHeld(apply(s, [{ type: 'task.remove', taskId: A }]), [op], base)).toEqual({ kind: 'gone', what: 'task' });
    // A note is its own field, read as the panel shows it: "" for a task with none.
    const note: EditOperation = { type: 'task.update', taskId: B, note: 'Call before Friday' };
    expect(readFields(s, [note])).toEqual([{ found: true, value: { note: 'She said Friday.' } }]);
    expect(readFields(s, [{ type: 'task.update', taskId: A, note: 'x' }])).toEqual([{ found: true, value: { note: '' } }]);
    expect(
      checkHeld(apply(s, [{ type: 'task.update', taskId: B, note: 'Changed elsewhere' }]), [note], [{ note: 'She said Friday.' }]).kind
    ).toBe('changed');
    expect(readFields(s, [{ type: 'task.update', taskId: A, target: null }])).toBeNull();
    expect(readFields(s, [{ type: 'task.setDone', taskId: A, done: true }])).toBeNull();
  });

  it('tells the AI which of a task’s fields changed, never what they say', () => {
    const s = listed();
    const summary = heldSummary(
      s,
      [{ type: 'task.update', taskId: B, title: `${SECRET} by Friday`, note: 'Call first' }],
      'Edit project task'
    );
    expect(summary).toBe('Edit project task in Project tasks (task.update: title, note)');
    expect(summary).not.toContain(SECRET);
    expect(summary).not.toContain('Call first');
  });
});

describe('a task made from a long note (#5781)', () => {
  const long =
    'The architect signed off the new materials and the photos, but the credits are still pending. Before we publish the case study, check with the photographer about print and web usage, put the attribution on each image and keep the page private until we have written approval.';

  it('takes a note that fits as its title, with no note of its own', () => {
    expect(noteTaskParts('Swap this hero photo')).toEqual({ title: 'Swap this hero photo' });
  });

  it('takes the first sentence as the title and the rest as the note, saying nothing twice', () => {
    const parts = noteTaskParts(long);
    expect(parts.title).toBe('The architect signed off the new materials and the photos, but the credits are still pending.');
    expect(parts.note).toBe(
      'Before we publish the case study, check with the photographer about print and web usage, put the attribution on each image and keep the page private until we have written approval.'
    );
    expect(`${parts.title} ${parts.note}`).toBe(long);
  });

  it('skips a first sentence too short to name the work', () => {
    const text = `Quick one. ${long}`;
    expect(noteTaskParts(text).title).toBe(
      'Quick one. The architect signed off the new materials and the photos, but the credits are still pending.'
    );
  });

  it('cuts a first sentence too long for a title between words, the note picking up where it stops', () => {
    const text = `${'word '.repeat(60)}end.`;
    const { title, note } = noteTaskParts(text);
    expect(title.length).toBeLessThanOrEqual(TEXT_LIMITS.taskTitle);
    expect(title.endsWith('word…')).toBe(true);
    expect(note?.startsWith('…word')).toBe(true);
    expect(`${title.slice(0, -1)} ${note!.slice(1)}`).toBe(text);
  });
});
