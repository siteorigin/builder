/**
 * Conversation branches' design states (#5168, src/main/project/session-branches.ts): content-addressed manifests of
 * the site's documents in History's blob store, a head per branch that the saves of its conversation move, the state
 * each recent chat turn left, and what sweeps and Free up space keep for them. Never a Saved version.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HISTORY_LIMIT } from '@shared/api';
import { changeCount } from '@shared/design-diff';
import { BRIEF_FILE } from '@shared/brief';
import { HANDOVER_FILE } from '@shared/handover-note';
import { PUBLISHED_FILE } from '@shared/published';
import { TASKS_FILE } from '@shared/tasks';
import { SCHEMA_VERSION, type AssetRecord } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import type { EditOperation } from '@shared/ops';
import { readFields } from '@shared/held';
import { ProjectSession } from '../../src/main/project/session';
import { sha } from '../../src/main/project/fsutil';
import { manifestText, readManifest, withTheme } from '../../src/main/project/design-state';
import { getTheme } from '@catalogue/index';
import { BRANCH_STATE_DAMAGED, BRANCH_STATE_GONE } from '../../src/main/project/session-branches';
import { asRequest } from '../../src/main/project/asked-branch';
import { RESTORE_OWNER_MOVED, VERSION_DESIGN_MOVED } from '../../src/main/project/session-saved-versions';
import { MOVED_WHILE_WAITING } from '../../src/main/project/session-branches';
import { reviewPlan } from '../../src/renderer/src/lib/turn-review';
import { stateToDocs } from '../../src/main/project/documents';
import { keepViewValid } from '@shared/model';

const dirs: string[] = [];
const open: ProjectSession[] = [];
afterEach(async () => {
  for (const s of open.splice(0)) await s.close().catch(() => undefined);
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

async function make() {
  const dir = mkdtempSync(join(tmpdir(), 'so-branches-'));
  dirs.push(dir);
  const s = await ProjectSession.create(dir, createStarterState('business', 'Branches', false));
  open.push(s);
  return { dir, s };
}
async function reopen(dir: string) {
  const s = await ProjectSession.open(dir, 'test');
  open.push(s);
  return s;
}

const SITE = 'siteorigin/site.json';
const blob = (dir: string, h: string) => join(dir, '.siteorigin', 'history', 'blobs', `${h}.json`);
const history = (dir: string) =>
  JSON.parse(readFileSync(join(dir, '.siteorigin', 'history', 'history.json'), 'utf8')) as {
    branches?: Record<string, { base: string | null; head: string | null }>;
    turnStates?: Array<{ runId: string; ref: string }>;
    entries: Array<{ id: string; runId?: string }>;
  };
/** The documents of stored design state `ref`, read back from the blob store. */
const manifest = (dir: string, ref: string) => {
  const text = readFileSync(blob(dir, ref), 'utf8');
  expect(sha(text)).toBe(ref);
  return readManifest(text)!;
};
/** The text design state `ref` holds for `path`. */
const docIn = (dir: string, ref: string, path: string) => readFileSync(blob(dir, manifest(dir, ref).get(path)!), 'utf8');
const siteName = (dir: string, ref: string) => (JSON.parse(docIn(dir, ref, SITE)) as { name: string }).name;

/** An imported image and its web-sized copy, written into the project's assets. */
function photo(dir: string): { asset: AssetRecord; files: string[] } {
  mkdirSync(join(dir, 'static/assets'), { recursive: true });
  const files = ['photo-1a2b3c4d.png', 'photo-1a2b3c4d-480w.png'];
  for (const f of files) writeFileSync(join(dir, 'static/assets', f), Buffer.alloc(1000, 1));
  return {
    files,
    asset: {
      id: 'a_photo',
      name: 'photo',
      file: `static/assets/${files[0]}`,
      mime: 'image/png',
      bytes: 1000,
      hash: '1a2b3c4d',
      kind: 'image',
      createdAt: new Date().toISOString(),
      variants: [{ width: 480, file: `static/assets/${files[1]}` }]
    }
  };
}
async function ok(p: Promise<{ ok: boolean; error?: { message: string } }>) {
  const r = await p;
  expect(r.error?.message).toBeUndefined();
  expect(r.ok).toBe(true);
}
const rename = (
  s: ProjectSession,
  name: string,
  opts: { history?: boolean; runId?: string; source?: 'ai'; label?: string; coalesceKey?: string } = {}
) => ok(s.apply({ operations: [{ type: 'site.update', name }] }, { label: 'Rename site', ...opts }));
/** A chat file for conversation `id`, as the store saves one, so reopening keeps its branch. */
const chatFile = (dir: string, id: string) => {
  mkdirSync(join(dir, '.siteorigin', 'sessions', 'chat'), { recursive: true });
  writeFileSync(join(dir, '.siteorigin', 'sessions', 'chat', `${id}.json`), JSON.stringify({ id, title: id, createdAt: '', messages: [] }));
};
/** Fork `child` of `parent` at the project as it stands. */
async function fork(s: ProjectSession, parent: string, child: string, turn: { runId?: string } | null = null) {
  const start = await s.forkStart(parent);
  return s.forkRecord(start, parent, child, turn, null);
}

describe('design states (#5168)', () => {
  it('is a manifest of every document, stored with each text, the same ref for the same documents', async () => {
    const { dir, s } = await make();
    const a = await s.forkStart('c_a');
    const b = await s.forkStart('c_b');
    expect(b.ref).toBe(a.ref);
    const docs = manifest(dir, a.ref);
    // Every document, the starter's never-edited ones included, as its text is on disk now.
    const paths = [...docs.keys()];
    expect(paths).toContain('siteorigin.project.json');
    expect(paths).toContain(SITE);
    expect(paths.sort()).toEqual([...stateToDocs(s.state).keys()].sort());
    for (const [path, hash] of docs) {
      expect(readFileSync(join(dir, path), 'utf8')).toBe(readFileSync(blob(dir, hash), 'utf8'));
      expect(sha(readFileSync(blob(dir, hash), 'utf8'))).toBe(hash);
    }
    // Written in path order whatever order the documents came in.
    expect(manifestText(withTheme(new Map([...docs].reverse()), docs.theme ?? null))).toBe(readFileSync(blob(dir, a.ref), 'utf8'));
    // With the theme's own tokens as the installed release gives them (#5171), stored once.
    expect(JSON.parse(readFileSync(blob(dir, docs.theme!), 'utf8'))).toEqual(getTheme(s.state.site.themeId).tokens);
    await s.forkAbandon(a, 'c_a', null);
    await s.forkAbandon(b, 'c_a', null);
  });

  it('records a fork from the latest turn at the project as it stands, and its parent open in the editor with it', async () => {
    const { dir, s } = await make();
    await s.ownBranch('c_a');
    const design = await fork(s, 'c_a', 'c_b');
    expect(design.baseStateRef).toMatch(/^[a-f0-9]{64}$/);
    expect(design).toEqual({ baseStateRef: design.baseStateRef, headStateRef: design.baseStateRef });
    // The parent was forked from nothing: it has a head and no base.
    expect(history(dir).branches).toEqual({
      c_a: { base: null, head: design.baseStateRef },
      c_b: { base: design.baseStateRef, head: design.baseStateRef, parent: 'c_a' }
    });
    expect(siteName(dir, design.baseStateRef!)).toBe('Branches');
  });

  it('moves the head of the open conversation’s branch with each save of the author’s, and no other branch', async () => {
    const { dir, s } = await make();
    await s.ownBranch('c_a');
    const forked = (await fork(s, 'c_a', 'c_b')).baseStateRef!;

    await rename(s, 'Edited in A');
    let b = history(dir).branches!;
    expect(siteName(dir, b.c_a.head!)).toBe('Edited in A');
    expect(b.c_a.base).toBeNull();
    expect(b.c_b).toEqual({ base: forked, head: forked, parent: 'c_a' });

    // Opened in B, the next save is B's: A's head stays where A's last save left it.
    await s.ownBranch('c_b');
    await rename(s, 'Edited in B');
    b = history(dir).branches!;
    expect(siteName(dir, b.c_a.head!)).toBe('Edited in A');
    expect(siteName(dir, b.c_b.head!)).toBe('Edited in B');
    expect(b.c_b.base).toBe(forked);

    // Undo and Redo are saves of the author's as well.
    await ok(s.undo());
    expect(siteName(dir, history(dir).branches!.c_b.head!)).toBe('Edited in A');
    expect(siteName(dir, history(dir).branches!.c_a.head!)).toBe('Edited in A');
    await ok(s.redo());
    expect(siteName(dir, history(dir).branches!.c_b.head!)).toBe('Edited in B');

    // A save without a History step (History: false) moves it too, in the same journal as the documents.
    await rename(s, 'No step', { history: false });
    expect(siteName(dir, history(dir).branches!.c_b.head!)).toBe('No step');

    // A save that changes nothing moves nothing, even with the canvas elsewhere than the head: A's on B's canvas.
    await s.ownBranch('c_a');
    const before = history(dir).branches;
    await ok(s.apply({ operations: [{ type: 'site.update', name: 'No step' }] }, { label: 'Rename site' }));
    expect(history(dir).branches).toEqual(before);

    // A chat never saved (nothing sent in it yet) is no branch.
    await s.ownBranch('c_empty');
    await rename(s, 'In an empty chat');
    expect(history(dir).branches!.c_empty).toBeUndefined();
    // A conversation that was never forked becomes a branch with its first change, with no base.
    chatFile(dir, 'c_plain');
    await s.ownBranch('c_plain');
    await rename(s, 'Elsewhere');
    expect(history(dir).branches!.c_plain).toEqual({ base: null, head: expect.any(String) });
    expect(siteName(dir, history(dir).branches!.c_plain.head!)).toBe('Elsewhere');
    expect(history(dir).branches!.c_b).toEqual(b.c_b.base ? { base: forked, head: history(dir).branches!.c_b.head, parent: 'c_a' } : {});
    expect(siteName(dir, history(dir).branches!.c_b.head!)).toBe('No step');
  });

  it('saves a command made in one conversation into its branch when another was opened before it saved', async () => {
    const { dir, s } = await make();
    await s.ownBranch('c_a');
    await fork(s, 'c_a', 'c_b');
    // Asked in A; B opened while it was being prepared.
    const asked = s.branchNow();
    await s.ownBranch('c_b');
    await ok(s.apply({ operations: [{ type: 'site.update', name: 'Asked in A' }] }, { label: 'Rename site', branch: asked }));
    const b = history(dir).branches!;
    expect(siteName(dir, b.c_a.head!)).toBe('Asked in A');
    expect(siteName(dir, b.c_b.head!)).toBe('Branches');
  });

  it('saves a request into the conversation it was made in, however long it waits first, and none of the work it outlives', async () => {
    const { dir, s } = await make();
    await s.ownBranch('c_a');
    await fork(s, 'c_a', 'c_b');
    let release!: () => void;
    const slow = new Promise<void>((r) => (release = r));
    let outlived!: Promise<unknown>;
    // As the IPC boundary admits a request: made with A open, an image edit, say, that takes a while before it saves.
    const answered = asRequest(s, s.branchNow(), async () => {
      await slow;
      await rename(s, 'Asked in A');
      // Work it sets going and does not wait for.
      outlived = new Promise((r) => setTimeout(r, 20)).then(() => rename(s, 'After the answer'));
    });
    await s.ownBranch('c_b');
    release();
    await answered;
    let b = history(dir).branches!;
    expect(siteName(dir, b.c_a.head!)).toBe('Asked in A');
    expect(siteName(dir, b.c_b.head!)).toBe('Branches');
    await outlived;
    b = history(dir).branches!;
    expect(siteName(dir, b.c_b.head!)).toBe('After the answer');
    expect(siteName(dir, b.c_a.head!)).toBe('Asked in A');
    // A request made to another session is none of this one's.
    await asRequest({}, 'c_a', () => rename(s, 'Elsewhere'));
    expect(siteName(dir, history(dir).branches!.c_b.head!)).toBe('Elsewhere');
    // One made with no conversation open moves none, whichever is open when it saves.
    await asRequest(s, null, () => rename(s, 'Asked in none'));
    b = history(dir).branches!;
    expect(siteName(dir, b.c_b.head!)).toBe('Elsewhere');
    // Nor does a change the app makes on its own, or a live guest's.
    await ok(s.apply({ operations: [{ type: 'site.update', name: 'By the app' }] }, { label: 'Rename site', source: 'system' }));
    await ok(s.apply({ operations: [{ type: 'site.update', name: 'By a guest' }] }, { label: 'Rename site', guestName: 'Sam' }));
    expect(history(dir).branches).toEqual(b);
  });

  it('moves the head of the conversation an AI request was made in once its changes are kept, and records the state its turn left', async () => {
    const { dir, s } = await make();
    await s.ownBranch('c_a');
    await fork(s, 'c_a', 'c_b');
    const forked = history(dir).branches!.c_b.head;
    // The request runs in A; B is opened (to be read) while it does.
    expect(await s.beginRun('run_1', 'c_a')).toBeNull();
    await s.ownBranch('c_b');
    await rename(s, 'By the AI', { runId: 'run_1', source: 'ai', history: false });
    // Its provisional work is no branch's.
    expect(siteName(dir, history(dir).branches!.c_a.head!)).toBe('Branches');
    expect(await s.completeRun('AI: rename')).toBe(true);
    const h = history(dir);
    expect(siteName(dir, h.branches!.c_a.head!)).toBe('By the AI');
    expect(h.branches!.c_b.head).toBe(forked);
    expect(h.turnStates).toEqual([{ runId: 'run_1', ref: h.branches!.c_a.head }]);
    expect(await s.turnDesignState('run_1')).toEqual({ ref: h.branches!.c_a.head });

    // A request asked in no saved conversation moves no branch, the open one's included.
    expect(await s.beginRun('run_none', null)).toBeNull();
    await rename(s, 'By no conversation', { runId: 'run_none', source: 'ai', history: false });
    expect(await s.completeRun('AI: none')).toBe(true);
    expect(history(dir).branches!.c_b.head).toBe(forked);

    // A request in a conversation that is no branch yet makes it one, its first among them: its transcript is saved
    // only as the request ends. It is sent once the site is its own (#5170), as a new conversation's first request is.
    expect(await s.beginRun('run_2', 'c_new')).toContain('design changed');
    await s.ownBranch('c_new');
    expect(await s.beginRun('run_2', 'c_new')).toBeNull();
    await rename(s, 'Second', { runId: 'run_2', source: 'ai', history: false });
    expect(await s.completeRun('AI: second')).toBe(true);
    expect(history(dir).branches!.c_new).toEqual({ base: null, head: history(dir).turnStates!.at(-1)!.ref });
    expect(siteName(dir, history(dir).branches!.c_new.head!)).toBe('Second');

    // So does an undo a request takes for the author, in a conversation as new: the step it takes back is the
    // conversation's whose design the new one took as it was, whose branch goes back with it (#5170).
    await rename(s, 'Third');
    await s.ownBranch('c_fresh');
    expect(await s.beginRun('run_3', 'c_fresh')).toBeNull();
    expect((await s.stepHistoryForRun('run_3', 'undo', 1)).ok).toBe(true);
    expect(history(dir).branches!.c_fresh.base).toBeNull();
    expect(siteName(dir, history(dir).branches!.c_fresh.head!)).toBe('Second');
    expect(siteName(dir, history(dir).branches!.c_new.head!)).toBe('Second');
  });

  it('moves no branch when an AI request is rolled back, even when the canvas is not the branch’s head', async () => {
    const { dir, s } = await make();
    await s.ownBranch('c_a');
    await fork(s, 'c_a', 'c_b');
    await rename(s, 'Green in A');
    const bHead = history(dir).branches!.c_b.head;
    // B opened on A's canvas: a request in B changes the site, then is stopped.
    await s.ownBranch('c_b');
    expect(await s.beginRun('run_2', 'c_b')).toBeNull();
    await rename(s, 'Red by the AI', { runId: 'run_2', source: 'ai', history: false });
    expect((await s.abortRun()).restored).toBe(true);
    expect(s.state.site.name).toBe('Green in A');
    expect(history(dir).branches!.c_b.head).toBe(bHead);
  });

  it('moves the open branch to an edit saved into a waiting request, never to the request’s own work', async () => {
    const { dir, s } = await make();
    await s.ownBranch('c_a');
    await fork(s, 'c_a', 'c_b');
    expect(await s.beginRun('run_3', 'c_a')).toBeNull();
    await ok(
      s.apply(
        { operations: [{ type: 'site.update', description: 'By the AI' }] },
        { label: 'AI', runId: 'run_3', source: 'ai', history: false }
      )
    );
    // The author's edit, saved while the request waits for an answer: its checkpoint takes it.
    const edit: EditOperation[] = [{ type: 'site.update', name: 'Saved while asking' }];
    const base = readFields(s.state, edit)!.map((r) => (r.found ? r.value : undefined));
    await ok(s.apply({ operations: edit }, { label: 'Rename site', asking: { runId: 'run_3', base } }));
    expect(s.state.site.description).toBe('By the AI');
    const head = history(dir).branches!.c_a.head!;
    expect(siteName(dir, head)).toBe('Saved while asking');
    expect((JSON.parse(docIn(dir, head, SITE)) as { description?: string }).description).not.toBe('By the AI');
  });

  it('records the state each turn left, so a fork from an earlier turn starts there whatever was saved since', async () => {
    const { dir, s } = await make();
    await s.ownBranch('c_a');
    expect(await s.beginRun('run_1', 'c_a')).toBeNull();
    await rename(s, 'Turn one', { runId: 'run_1', source: 'ai', history: false });
    expect(await s.completeRun('AI: one')).toBe(true);
    // A rename saved with no History step, which walking History back from the latest state would never see.
    await rename(s, 'Renamed since', { history: false });
    // A turn that changed nothing records the project as it stood when it ended.
    await s.noteTurnState('run_ask');
    // Its commit recorded it: settling the turn again changes nothing.
    await s.noteTurnState('run_1');
    expect(history(dir).turnStates!.map((t) => t.runId)).toEqual(['run_1', 'run_ask']);

    const one = await fork(s, 'c_a', 'c_one', { runId: 'run_1' });
    expect(siteName(dir, one.baseStateRef!)).toBe('Turn one');
    expect(one.headStateRef).toBe(one.baseStateRef);
    const ask = await fork(s, 'c_a', 'c_ask', { runId: 'run_ask' });
    expect(siteName(dir, ask.baseStateRef!)).toBe('Renamed since');
  });

  it('makes a parent that never changed anything a branch at the state its latest reply left, when the fork records it', async () => {
    const { dir, s } = await make();
    // X's latest reply was a question; the site was renamed in another conversation since.
    await s.noteTurnState('run_x');
    await s.ownBranch('c_other');
    await rename(s, 'Renamed elsewhere');
    const start = await s.forkStart('c_x');
    expect(start.enrolled).toBeNull();
    const design = await s.forkRecord(start, 'c_x', 'c_child', null, 'run_x');
    const x = history(dir).branches!.c_x;
    expect(x.base).toBeNull();
    expect(siteName(dir, x.head!)).toBe('Branches');
    // The fork itself starts from that design too, X's own, never the other conversation's on the site (#5173).
    expect(siteName(dir, design.baseStateRef!)).toBe('Branches');
    // Given up after it recorded the parent, it lets go of both.
    await s.forkAbandon(start, 'c_x', 'c_child');
    expect(history(dir).branches).toBeUndefined();
  });

  it('keeps a parent’s branch a fork made, when the parent saved a change of its own before the fork was given up', async () => {
    const { dir, s } = await make();
    await s.ownBranch('c_a');
    const start = await s.forkStart('c_a');
    expect(start.enrolled).toBe(start.ref);
    await rename(s, 'Saved in A meanwhile');
    await s.forkAbandon(start, 'c_a', null);
    expect(siteName(dir, history(dir).branches!.c_a.head!)).toBe('Saved in A meanwhile');
  });

  it('reports a turn whose state has aged out of History, and records its fork with no state', async () => {
    const { dir, s } = await make();
    for (let i = 0; i <= HISTORY_LIMIT; i++) await s.noteTurnState(`run_${i}`);
    const turns = history(dir).turnStates!;
    expect(turns).toHaveLength(HISTORY_LIMIT);
    expect(turns[0].runId).toBe('run_1');
    // The same project each time: one state, stored once.
    expect(new Set(turns.map((t) => t.ref)).size).toBe(1);
    expect(await s.turnDesignState('run_0')).toEqual({ unavailable: 'history-pruned' });
    expect(await s.turnDesignState('run_1')).toEqual({ ref: turns[0].ref });

    const pruned = await fork(s, 'c_a', 'c_old', { runId: 'run_0' });
    expect(pruned).toEqual({ baseStateRef: null, headStateRef: null, unavailable: 'history-pruned' });
    // A reply with no run is the same.
    expect(await fork(s, 'c_a', 'c_norun', {})).toEqual({ baseStateRef: null, headStateRef: null, unavailable: 'history-pruned' });
    expect(history(dir).branches!.c_old).toEqual({ base: null, head: null });
    // Its own saves give it a head.
    await s.ownBranch('c_old');
    await rename(s, 'Its own');
    expect(history(dir).branches!.c_old.base).toBeNull();
    expect(siteName(dir, history(dir).branches!.c_old.head!)).toBe('Its own');

    // A state whose manifest can't be read says so.
    await s.close();
    rmSync(blob(dir, turns[0].ref));
    const again = await reopen(dir);
    expect(await again.turnDesignState('run_1')).toEqual({ unavailable: 'state-unreadable' });
  });

  it('refuses a fork asked for with its design when its turn’s state is gone, recording nothing, and says which turns are kept (#5173)', async () => {
    const { dir, s } = await make();
    for (let i = 0; i <= HISTORY_LIMIT; i++) await s.noteTurnState(`run_${i}`);
    expect(await s.keptTurnDesigns(['run_0', 'run_1', `run_${HISTORY_LIMIT}`, 'run_never'])).toEqual(
      new Set(['run_1', `run_${HISTORY_LIMIT}`])
    );
    const before = history(dir).branches;
    const start = await s.forkStart('c_a');
    await expect(s.forkRecord(start, 'c_a', 'c_old', { runId: 'run_0' }, null, true)).rejects.toThrow(/no longer kept/);
    await s.forkAbandon(start, 'c_a', 'c_old');
    expect(history(dir).branches?.c_old).toBeUndefined();
    expect(history(dir).branches).toEqual(before);
    // A reply with no run has no state either.
    const norun = await s.forkStart('c_a');
    await expect(s.forkRecord(norun, 'c_a', 'c_norun', {}, null, true)).rejects.toThrow(/no longer kept/);
    await s.forkAbandon(norun, 'c_a', 'c_norun');
    // One still kept, and the latest reply, record as before.
    const kept = await fork(s, 'c_a', 'c_kept', { runId: 'run_1' });
    expect(kept.baseStateRef).toBe(history(dir).turnStates![0].ref);
  });

  it('refuses a fork asked for with its design when that design’s stored documents are gone, though its manifest reads (#5173)', async () => {
    const { dir, s } = await make();
    await s.ownBranch('c_a');
    expect(await s.beginRun('run_1', 'c_a')).toBeNull();
    await rename(s, 'Blue', { runId: 'run_1', source: 'ai', history: false });
    expect(await s.completeRun('AI: blue')).toBe(true);
    await rename(s, 'Red');
    const ref = history(dir).turnStates!.find((t) => t.runId === 'run_1')!.ref;
    // Only Blue's site document is lost; the turn's record and its manifest stay.
    await s.close();
    rmSync(blob(dir, manifest(dir, ref).get(SITE)!));
    const again = await reopen(dir);
    const start = await again.forkStart('c_a');
    await expect(again.forkRecord(start, 'c_a', 'c_blue', { runId: 'run_1' }, null, true)).rejects.toThrow(/couldn’t be read/);
    // Refused before anything was recorded.
    expect(history(dir).branches?.c_blue).toBeUndefined();
    await again.forkAbandon(start, 'c_a', 'c_blue');
    expect(history(dir).branches?.c_blue).toBeUndefined();
  });

  it('tells the editor when a turn’s design is recorded after its run, and History says which turns it keeps (#5173)', async () => {
    const { s } = await make();
    const heard: string[] = [];
    s.on('history', () => heard.push('history'));
    expect(s.historyInfo().turnStates).toBeUndefined();
    await s.noteTurnState('run_ask');
    expect(heard).toEqual(['history']);
    expect(s.historyInfo().turnStates).toBe('1:run_ask:run_ask');
    // Recorded already: nothing new to tell.
    await s.noteTurnState('run_ask');
    expect(heard).toEqual(['history']);
    for (let i = 0; i <= HISTORY_LIMIT; i++) await s.noteTurnState(`run_${i}`);
    // The oldest aged out: the stamp says so.
    expect(s.historyInfo().turnStates).toBe(`${HISTORY_LIMIT}:run_1:run_${HISTORY_LIMIT}`);
  });

  it('keeps a branch’s states from a sweep until the branch goes, and then lets go of what only it kept', async () => {
    const { dir, s } = await make();
    await s.ownBranch('c_a');
    const forked = (await fork(s, 'c_a', 'c_b')).baseStateRef!;
    await fork(s, 'c_a', 'c_c');
    await rename(s, 'After the fork');
    const head = history(dir).branches!.c_a.head!;
    await s.collectGarbage();
    // The fork's state, and every document it names, even one the project no longer has as it was, and its theme's tokens.
    expect(existsSync(blob(dir, forked))).toBe(true);
    expect(existsSync(blob(dir, manifest(dir, forked).theme!))).toBe(true);
    for (const h of manifest(dir, forked).values()) expect(existsSync(blob(dir, h))).toBe(true);
    expect(existsSync(blob(dir, head))).toBe(true);

    // A's head moves on: the state it left is no longer kept by anything.
    await rename(s, 'Moved on');
    await s.collectGarbage();
    expect(existsSync(blob(dir, head))).toBe(false);
    expect(existsSync(blob(dir, forked))).toBe(true);

    await s.dropBranches(['c_b']);
    expect(Object.keys(history(dir).branches!).sort()).toEqual(['c_a', 'c_c']);
    // Still C's base and head.
    await s.collectGarbage();
    expect(existsSync(blob(dir, forked))).toBe(true);
    await s.dropBranches(null);
    expect(history(dir).branches).toBeUndefined();
    await s.collectGarbage();
    expect(existsSync(blob(dir, forked))).toBe(false);

    // A state stored again after a sweep took it is whole.
    await s.ownBranch('c_e');
    const again = (await fork(s, 'c_e', 'c_d')).baseStateRef!;
    for (const h of manifest(dir, again).values()) expect(existsSync(blob(dir, h))).toBe(true);
  });

  it('holds a fork’s state from a sweep until the fork is recorded or given up', async () => {
    const { dir, s } = await make();
    const start = await s.forkStart('c_a');
    await s.collectGarbage();
    expect(existsSync(blob(dir, start.ref))).toBe(true);
    await s.forkAbandon(start, 'c_a', null);
    await s.collectGarbage();
    expect(existsSync(blob(dir, start.ref))).toBe(false);

    // Recorded, the branches hold it instead: once they go, nothing does. Another fork still being made keeps its own.
    const recorded = await s.forkStart('c_a');
    await rename(s, 'Meanwhile');
    const pending = await s.forkStart('c_a');
    await s.forkRecord(recorded, 'c_a', 'c_b', null, null);
    await s.dropBranches(null);
    await s.collectGarbage();
    expect(existsSync(blob(dir, recorded.ref))).toBe(false);
    for (const h of [pending.ref, ...manifest(dir, pending.ref).values()]) expect(existsSync(blob(dir, h))).toBe(true);
  });

  it('stores again a document Free up space took, when a later state names it', async () => {
    const { dir, s } = await make();
    // The site's document as renamed is stored once, for the step.
    await rename(s, 'Renamed');
    const start = await s.forkStart('c_a');
    await s.forkAbandon(start, 'c_a', null);
    const { asset, files } = photo(dir);
    await ok(s.apply({ operations: [{ type: 'asset.add', asset }] }, { label: 'Import image' }));
    await ok(s.apply({ operations: [{ type: 'asset.remove', assetId: asset.id }] }, { label: 'Remove image' }));
    // Freeing the image drops every step, the rename's among them, and the versions only they kept.
    const plan = (await s.storageInfo()).reclaim!;
    expect(plan.undo).toEqual(['Rename site', 'Import image', 'Remove image']);
    expect((await s.reclaimStorage(plan.key)).ok).toBe(true);
    for (const f of files) expect(existsSync(join(dir, 'static/assets', f))).toBe(false);
    const again = await s.forkStart('c_b');
    for (const h of manifest(dir, again.ref).values()) expect(existsSync(blob(dir, h))).toBe(true);
    expect(siteName(dir, again.ref)).toBe('Renamed');
  });

  it('keeps the media a branch’s state names from Free up space and sweeps until the branch goes', async () => {
    const { dir, s } = await make();
    const { asset, files } = photo(dir);
    await ok(s.apply({ operations: [{ type: 'asset.add', asset }] }, { label: 'Import image' }));
    await s.ownBranch('c_a');
    await fork(s, 'c_a', 'c_b');
    await s.ownBranch('c_plain');
    await ok(s.apply({ operations: [{ type: 'asset.remove', assetId: 'a_photo' }] }, { label: 'Remove image' }));
    let info = await s.storageInfo();
    expect(info.kept.files).toBe(2);
    // Kept for the branches, so nothing frees it.
    expect(info.reclaim).toBeNull();
    await s.ownBranch(null);

    // Nor does a sweep, once History has let go of every step naming them.
    await rename(s, 'Later');
    const old = new Date(Date.now() - 60 * 60_000);
    for (const f of files) utimesSync(join(dir, 'static/assets', f), old, old);
    s.historyByteLimit = 1;
    await s.collectGarbage();
    expect(s.historyInfo().entries.map((e) => e.label)).toEqual(['Rename site']);
    for (const f of files) expect(existsSync(join(dir, 'static/assets', f))).toBe(true);

    await s.dropBranches(null);
    await s.collectGarbage();
    for (const f of files) expect(existsSync(join(dir, 'static/assets', f))).toBe(false);
  });

  it('keeps the media a recent turn’s state names from a sweep, and lets the turn go when Free up space takes them', async () => {
    const { dir, s } = await make();
    const { asset, files } = photo(dir);
    await s.noteTurnState('run_before');
    // Imported and removed with no History step: only the turn between them names the image.
    await ok(s.apply({ operations: [{ type: 'asset.add', asset }] }, { label: 'Import image', history: false }));
    await s.noteTurnState('run_img');
    await ok(s.apply({ operations: [{ type: 'asset.remove', assetId: asset.id }] }, { label: 'Remove image', history: false }));
    const old = new Date(Date.now() - 60 * 60_000);
    for (const f of files) utimesSync(join(dir, 'static/assets', f), old, old);
    await s.collectGarbage();
    for (const f of files) expect(existsSync(join(dir, 'static/assets', f))).toBe(true);

    // Free up space offers them, with no step of History, and takes the turn with them, its state included; the turn
    // before them stays.
    const imgRef = history(dir).turnStates!.find((t) => t.runId === 'run_img')!.ref;
    const beforeRef = history(dir).turnStates!.find((t) => t.runId === 'run_before')!.ref;
    // The version of the asset library with the image in it, which only the turn kept.
    const only = [...manifest(dir, imgRef)].filter(([p, h]) => manifest(dir, beforeRef).get(p) !== h).map(([, h]) => h);
    expect(only).toHaveLength(1);
    const info = await s.storageInfo();
    expect(info.kept.files).toBe(2);
    const plan = info.reclaim!;
    expect(plan).toMatchObject({ files: { files: 2, bytes: 2000 }, undo: [], redo: [] });
    expect((await s.reclaimStorage(plan.key)).ok).toBe(true);
    for (const f of files) expect(existsSync(join(dir, 'static/assets', f))).toBe(false);
    expect(existsSync(blob(dir, imgRef))).toBe(false);
    expect(existsSync(blob(dir, only[0]))).toBe(false);
    expect(await s.turnDesignState('run_img')).toEqual({ unavailable: 'history-pruned' });
    expect(await s.turnDesignState('run_before')).toMatchObject({ ref: expect.any(String) });
    expect(history(dir).turnStates!.map((t) => t.runId)).toEqual(['run_before']);
  });

  it('counts recent turns’ states toward History’s size once its steps are trimmed, letting the oldest go, never a branch’s', async () => {
    const { dir, s } = await make();
    chatFile(dir, 'c_a');
    await s.ownBranch('c_a');
    await rename(s, 'In A');
    const head = history(dir).branches!.c_a.head!;
    for (const name of ['One', 'Two', 'Three']) {
      await s.ownBranch(null);
      await rename(s, name);
      await s.noteTurnState(`run_${name}`);
    }
    const refs = history(dir).turnStates!.map((t) => t.ref);
    expect(new Set(refs).size).toBe(3);
    s.historyByteLimit = 1;
    await s.collectGarbage();
    expect(history(dir).turnStates).toBeUndefined();
    expect(await s.turnDesignState('run_One')).toEqual({ unavailable: 'history-pruned' });
    for (const r of refs) expect(existsSync(blob(dir, r))).toBe(false);
    // The branch's head stays, whatever its size.
    expect(history(dir).branches!.c_a.head).toBe(head);
    for (const h of [head, ...manifest(dir, head).values()]) expect(existsSync(blob(dir, h))).toBe(true);
  });

  it('lets go, on reopening, of a branch whose conversation has no file, keeping the project’s revision', async () => {
    const { dir, s } = await make();
    await s.ownBranch('c_a');
    await fork(s, 'c_a', 'c_b');
    for (const name of ['One', 'Two', 'Three']) await rename(s, name);
    const revision = s.revision;
    chatFile(dir, 'c_a');
    await s.close();
    const again = await reopen(dir);
    expect(Object.keys(history(dir).branches!)).toEqual(['c_a']);
    expect(again.revision).toBe(revision);
    await again.close();
    expect((await reopen(dir)).revision).toBe(revision);
  });

  it('never saves a version of the site', async () => {
    const { dir, s } = await make();
    const versions = s.versionsInfo().list.map((v) => v.id);
    const git = existsSync(join(dir, '.siteorigin', 'versions.git'));
    await s.ownBranch('c_a');
    await fork(s, 'c_a', 'c_b');
    await rename(s, 'Edited');
    expect(await s.beginRun('run_1', 'c_a')).toBeNull();
    await rename(s, 'By the AI', { runId: 'run_1', source: 'ai', history: false });
    await s.completeRun('AI: rename');
    await s.noteTurnState('run_ask');
    await s.dropBranches(null);
    await s.collectGarbage();
    expect(s.versionsInfo().list.map((v) => v.id)).toEqual(versions);
    expect(existsSync(join(dir, '.siteorigin', 'versions.git'))).toBe(git);
  });
});

describe('structural design diffs between states (#5171)', () => {
  const brand = (value: string) => ({ type: 'token.set' as const, tokenId: 'color.brand', value });

  it('compares a branch’s base with its head from the blob store, and keeps the comparison by the pair', async () => {
    const { dir, s } = await make();
    await s.ownBranch('c_a');
    const base = (await fork(s, 'c_a', 'c_b')).baseStateRef!;
    await s.ownBranch('c_b');
    await ok(
      s.apply(
        {
          operations: [
            brand('#ff3366'),
            { type: 'token.set', tokenId: 'font.display', value: "'Playfair Display', Georgia, serif" },
            { type: 'page.create', title: 'Pricing', route: '/pricing' }
          ]
        },
        { label: 'Branch' }
      )
    );
    const head = history(dir).branches!.c_b.head!;
    const r = await s.compareDesignStates(base, head);
    if (!r.ok) throw new Error(r.unavailable);
    expect(r.diff.tokens.color).toEqual([expect.objectContaining({ id: 'color.brand', before: '#1f5a4c', after: '#ff3366' })]);
    // The family as the font stack the edit stored names it first.
    const family = r.diff.tokens.typography.find((t) => t.id === 'font.display')?.family;
    expect(family).toEqual({ before: 'Fraunces Variable', after: expect.stringMatching(/^Playfair Display/) });
    expect(r.diff.pages).toEqual([expect.objectContaining({ change: 'added', title: 'Pricing', route: '/pricing/' })]);
    expect(r.swatches.colors[0]).toEqual({ id: 'color.brand', value: '#ff3366', changed: true });
    expect(r.swatches.fonts).toEqual([family!.after]);
    expect(await s.branchDesignSwatches('c_b')).toEqual(r.swatches);
    // A was never forked from anything: no base to compare its head with.
    expect(await s.branchDesignSwatches('c_a')).toBeNull();
    expect(await s.branchDesignSwatches('c_none')).toBeNull();

    // Asked again, from the list or a prompt, the pair is answered as it was, with nothing read.
    const reads = vi.spyOn(s as unknown as { getBlob: (h: string) => Promise<string> }, 'getBlob');
    expect(await s.compareDesignStates(base, head)).toBe(r);
    // The other way round is another comparison, the same two states read already: still nothing read.
    const [back, backAgain] = await Promise.all([s.compareDesignStates(head, base), s.compareDesignStates(head, base)]);
    expect(backAgain).toBe(back);
    if (!back.ok) throw new Error(back.unavailable);
    expect(back.diff.tokens.color).toEqual([expect.objectContaining({ before: '#ff3366', after: '#1f5a4c' })]);
    expect(back.diff.pages).toEqual([expect.objectContaining({ change: 'removed', title: 'Pricing' })]);
    // The same state twice changes nothing.
    const same = await s.compareDesignStates(head, head);
    expect(same.ok && changeCount(same.diff.counts)).toBe(0);
    expect(reads).not.toHaveBeenCalled();

    // A head that moves on is a new pair: only the document that changed is read.
    await ok(s.apply({ operations: [brand('#00aa55')] }, { label: 'Brand again' }));
    const moved = history(dir).branches!.c_b.head!;
    const next = await s.compareDesignStates(base, moved);
    expect(next.ok && next.diff.tokens.color[0].after).toBe('#00aa55');
    expect(reads.mock.calls.map(([h]) => h)).toEqual([manifest(dir, moved).get('siteorigin/tokens.json')]);
    reads.mockRestore();
  });

  it('says a state is gone or can’t be read, keeps neither, and lets a comparison go when a sweep takes its state', async () => {
    const { dir, s } = await make();
    await s.ownBranch('c_a');
    const base = (await fork(s, 'c_a', 'c_b')).baseStateRef!;
    await s.ownBranch('c_b');
    await rename(s, 'One');
    const first = history(dir).branches!.c_b.head!;
    expect((await s.compareDesignStates(base, first)).ok).toBe(true);

    // B's head moves on, and a sweep takes the state it left: kept or not before, that comparison is gone now.
    await rename(s, 'Two');
    await s.collectGarbage();
    expect(existsSync(blob(dir, first))).toBe(false);
    expect(await s.compareDesignStates(base, first)).toEqual({ ok: false, unavailable: 'state-missing' });
    expect(await s.compareDesignStates('not-a-ref', base)).toEqual({ ok: false, unavailable: 'state-missing' });

    // A document of the head damaged on disk: unreadable, and tried afresh once it is whole again.
    const head = history(dir).branches!.c_b.head!;
    const site = blob(dir, manifest(dir, head).get(SITE)!);
    const text = readFileSync(site, 'utf8');
    writeFileSync(site, '{"damaged": true}');
    expect(await s.compareDesignStates(base, head)).toEqual({ ok: false, unavailable: 'state-unreadable' });
    writeFileSync(site, text);
    const r = await s.compareDesignStates(base, head);
    expect(r.ok).toBe(true);
  });
});

describe('a branch’s design read as a site, for a live preview of it (#5172)', () => {
  const name = (r: Awaited<ReturnType<ProjectSession['branchSite']>>) => (r.ok ? r.state.site.name : r.message);

  it('reads a branch at its head or base, or a state ref a branch holds, as its documents have it and not as the project does', async () => {
    const { dir, s } = await make();
    chatFile(dir, 'c_a');
    await s.ownBranch('c_a');
    await rename(s, 'Branch A');
    await fork(s, 'c_a', 'c_b');
    await s.ownBranch('c_b');
    await rename(s, 'Branch B');
    await ok(s.apply({ operations: [{ type: 'token.set', tokenId: 'color.background', value: '#b20002' }] }, { label: 'B palette' }));
    await s.ownBranch(null);
    await rename(s, 'The project now');
    await ok(s.apply({ operations: [{ type: 'token.set', tokenId: 'color.background', value: '#000003' }] }, { label: 'Palette' }));
    const versions = s.versionsInfo().list.map((v) => v.id);
    expect(name(await s.branchSite({ conversationId: 'c_a', at: 'head' }))).toBe('Branch A');
    expect(name(await s.branchSite({ conversationId: 'c_b', at: 'head' }))).toBe('Branch B');
    expect(name(await s.branchSite({ conversationId: 'c_b', at: 'base' }))).toBe('Branch A');
    const head = history(dir).branches!.c_b.head!;
    const read = await s.branchSite({ stateRef: head });
    expect(read).toMatchObject({ ok: true, ref: head });
    // Every page and component the state holds, read from it alone.
    if (!read.ok) throw new Error(read.message);
    expect(Object.keys(read.state.pages).sort()).toEqual(Object.keys(s.state.pages).sort());
    expect(read.state.site.name).toBe('Branch B');
    expect(JSON.stringify(read.state.tokens)).toContain('#b20002');
    expect(JSON.stringify(read.state.tokens)).not.toContain('#000003');
    // The project is as it was, and no version of it was saved.
    expect(s.state.site.name).toBe('The project now');
    expect(JSON.stringify(s.state.tokens)).toContain('#000003');
    expect(s.versionsInfo().list.map((v) => v.id)).toEqual(versions);
    // A branch's base is read by its ref while that branch starts there, after every head has moved on from it.
    const base = history(dir).branches!.c_b.base!;
    await s.ownBranch('c_a');
    await rename(s, 'Branch A later');
    expect(Object.values(history(dir).branches!).some((b) => b.head === base)).toBe(false);
    expect(name(await s.branchSite({ stateRef: base }))).toBe('Branch A');
  });

  it('reads no state that no branch holds now: never a turn’s, a fork’s being made, or any other blob', async () => {
    const { dir, s } = await make();
    chatFile(dir, 'c_a');
    await s.ownBranch('c_a');
    await rename(s, 'Branch A');
    const gone = { ok: false, message: BRANCH_STATE_GONE };
    // A branch that was never forked has no base.
    expect(await s.branchSite({ conversationId: 'c_a', at: 'base' })).toEqual(gone);
    expect(await s.branchSite({ conversationId: 'c_nope', at: 'head' })).toEqual(gone);
    const start = await s.forkStart('c_a');
    await rename(s, 'Moved on');
    expect(await s.branchSite({ stateRef: start.ref })).toEqual(gone);
    await s.forkAbandon(start, 'c_a', null);
    // A turn that left the site in a state no branch is at.
    await s.ownBranch(null);
    await rename(s, 'In no branch');
    await s.noteTurnState('run_ask');
    expect(await s.branchSite({ stateRef: history(dir).turnStates!.at(-1)!.ref })).toEqual(gone);
    // A document's blob is in the store too, and is no state.
    const doc = manifest(dir, history(dir).branches!.c_a.head!).get(SITE)!;
    expect(await s.branchSite({ stateRef: doc })).toEqual(gone);
    for (const stateRef of ['', 'A'.repeat(64), '../history', sha('nothing stored')])
      expect(await s.branchSite({ stateRef })).toEqual(gone);
    // Once the branch goes, so does its head.
    const head = history(dir).branches!.c_a.head!;
    await s.dropBranches(['c_a']);
    expect(await s.branchSite({ stateRef: head })).toEqual(gone);
  });

  it('says a state whose stored documents are damaged or missing can’t be shown', async () => {
    const { dir, s } = await make();
    chatFile(dir, 'c_a');
    await s.ownBranch('c_a');
    await rename(s, 'Only in this state');
    const head = history(dir).branches!.c_a.head!;
    writeFileSync(blob(dir, manifest(dir, head).get(SITE)!), '{"damaged": true}');
    expect(await s.branchSite({ conversationId: 'c_a', at: 'head' })).toEqual({ ok: false, message: BRANCH_STATE_DAMAGED });
    rmSync(blob(dir, manifest(dir, head).get(SITE)!));
    expect(await s.branchSite({ conversationId: 'c_a', at: 'head' })).toEqual({ ok: false, message: BRANCH_STATE_DAMAGED });
  });

  it('holds the state it read, with the media it names, from sweeps and Free up space until the preview lets go of it', async () => {
    const { dir, s } = await make();
    const { asset, files } = photo(dir);
    await ok(s.apply({ operations: [{ type: 'asset.add', asset }] }, { label: 'Import image' }));
    chatFile(dir, 'c_a');
    await s.ownBranch('c_a');
    await rename(s, 'Shown with the photo');
    const read = await s.branchSite({ conversationId: 'c_a', at: 'head' });
    if (!read.ok) throw new Error(read.message);
    // The branch moves on without the photo, while a preview still shows the state before.
    await ok(s.apply({ operations: [{ type: 'asset.remove', assetId: asset.id }] }, { label: 'Remove image' }));
    expect(history(dir).branches!.c_a.head).not.toBe(read.ref);
    await s.ownBranch(null);
    await s.collectGarbage();
    expect(existsSync(blob(dir, read.ref))).toBe(true);
    for (const h of manifest(dir, read.ref).values()) expect(existsSync(blob(dir, h))).toBe(true);
    // Nothing frees the photo the preview shows.
    expect((await s.storageInfo()).reclaim).toBeNull();
    for (const f of files) expect(existsSync(join(dir, 'static/assets', f))).toBe(true);

    s.unpinDesign(read.pin);
    const plan = (await s.storageInfo()).reclaim!;
    expect(plan).not.toBeNull();
    expect((await s.reclaimStorage(plan.key)).ok).toBe(true);
    for (const f of files) expect(existsSync(join(dir, 'static/assets', f))).toBe(false);
    await s.collectGarbage();
    expect(existsSync(blob(dir, read.ref))).toBe(false);
  });

  /** Branch `id` made to end at a state holding `docs` (each a text, or the hash of a blob), as no save would leave it. */
  async function crafted(dir: string, s: ProjectSession, id: string, docs: Map<string, string | { hash: string }>) {
    const m = new Map<string, string>();
    for (const [path, v] of docs)
      if (typeof v === 'string') {
        writeFileSync(blob(dir, sha(v)), v);
        m.set(path, sha(v));
      } else m.set(path, v.hash);
    const text = manifestText(m);
    const ref = sha(text);
    writeFileSync(blob(dir, ref), text);
    await s.close();
    open.splice(open.indexOf(s), 1);
    const file = join(dir, '.siteorigin', 'history', 'history.json');
    const h = JSON.parse(readFileSync(file, 'utf8')) as { branches: Record<string, { base: string | null; head: string | null }> };
    h.branches[id] = { base: null, head: ref };
    writeFileSync(file, JSON.stringify(h));
    return { ref, s: await reopen(dir) };
  }
  /** Every document of state `ref` as its text. */
  const texts = (dir: string, ref: string) =>
    new Map<string, string | { hash: string }>([...manifest(dir, ref).keys()].map((p) => [p, docIn(dir, ref, p)]));

  it('reads past a brief, a record of what was exported, a to-do list or a handover note that is gone, which no page shows', async () => {
    const { dir, s } = await make();
    chatFile(dir, 'c_a');
    await s.ownBranch('c_a');
    await rename(s, 'Without its notes');
    const docs = texts(dir, history(dir).branches!.c_a.head!);
    const lost = { hash: sha('a document no longer stored') };
    for (const note of [BRIEF_FILE, PUBLISHED_FILE, TASKS_FILE, HANDOVER_FILE]) docs.set(note, lost);
    const { ref, s: again } = await crafted(dir, s, 'c_a', docs);
    expect(await again.branchSite({ conversationId: 'c_a', at: 'head' })).toMatchObject({ ok: true, ref });
  });

  it('says a stored document that reads but holds what no check expects, or a fatal defect, can’t be shown', async () => {
    const { dir, s } = await make();
    chatFile(dir, 'c_a');
    await s.ownBranch('c_a');
    await rename(s, 'Damaged in a way no hash shows');
    const docs = texts(dir, history(dir).branches!.c_a.head!);
    const assets = [...docs.keys()].find((p) => p.endsWith('assets.json'))!;
    const odd = await crafted(dir, s, 'c_a', new Map([...docs, [assets, JSON.stringify({ schemaVersion: SCHEMA_VERSION })]]));
    expect(await odd.s.branchSite({ conversationId: 'c_a', at: 'head' })).toEqual({ ok: false, message: BRANCH_STATE_DAMAGED });

    // A page whose address is not one.
    const page = [...docs.keys()].find((p) => p.startsWith('siteorigin/pages/'))!;
    const doc = JSON.parse(docs.get(page) as string) as { route: string };
    const bad = await crafted(dir, odd.s, 'c_a', new Map([...docs, [page, JSON.stringify({ ...doc, route: 'no address at all' })]]));
    const r = await bad.s.branchSite({ conversationId: 'c_a', at: 'head' });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.message).toMatch(/^That design can’t be shown: /);
  });

  it('follows the owner’s branches in a project only looked at here', async () => {
    const { dir, s } = await make();
    chatFile(dir, 'c_a');
    await s.ownBranch('c_a');
    await rename(s, 'Seen as it opened');
    const first = history(dir).branches!.c_a.head!;
    const looked = await ProjectSession.openReadOnly(dir, { reason: 'Looked at', canUnlock: false });
    open.push(looked);
    expect(name(await looked.branchSite({ conversationId: 'c_a', at: 'head' }))).toBe('Seen as it opened');
    // The owner moves the head on: the head read here is the one it moved to, and the one before is no branch's.
    await rename(s, 'Moved on by its owner');
    const moved = history(dir).branches!.c_a.head!;
    expect(await looked.branchSite({ conversationId: 'c_a', at: 'head' })).toMatchObject({ ok: true, ref: moved });
    expect(name(await looked.branchSite({ stateRef: moved }))).toBe('Moved on by its owner');
    expect(await looked.branchSite({ stateRef: first })).toEqual({ ok: false, message: BRANCH_STATE_GONE });
    // Whatever is at History's path, it is never waited on: something other than a file there is no branches at all.
    if (process.platform === 'win32') return;
    const file = join(dir, '.siteorigin', 'history', 'history.json');
    rmSync(file);
    execFileSync('mkfifo', [file]);
    expect(await looked.branchSite({ conversationId: 'c_a', at: 'head' })).toEqual({ ok: false, message: BRANCH_STATE_GONE });
    rmSync(file);
  });

  it('sweeps soon once nothing holds a state a preview let go of', async () => {
    const { dir, s } = await make();
    chatFile(dir, 'c_a');
    await s.ownBranch('c_a');
    await rename(s, 'Shown');
    const read = async () => {
      const r = await s.branchSite({ conversationId: 'c_a', at: 'head' });
      if (!r.ok) throw new Error(r.message);
      return r;
    };
    const [one, two, three] = [await read(), await read(), await read()];
    const sweep = vi.spyOn(s as unknown as { sweepSoon: () => void }, 'sweepSoon');
    // The branch still ends there: nothing to sweep.
    s.unpinDesign(one.pin);
    expect(sweep).not.toHaveBeenCalled();
    await rename(s, 'Moved on');
    sweep.mockClear();
    // Another preview still shows it: nothing to sweep.
    s.unpinDesign(two.pin);
    expect(sweep).not.toHaveBeenCalled();
    // Let go of as every preview is (the preview stopping): the next sweep is soon enough.
    s.unpinDesign(three.pin, false);
    expect(sweep).not.toHaveBeenCalled();
    const four = await s.branchSite({ stateRef: history(dir).branches!.c_a.head! });
    if (!four.ok) throw new Error(four.message);
    await rename(s, 'Moved on again');
    sweep.mockClear();
    s.unpinDesign(four.pin);
    expect(sweep).toHaveBeenCalledTimes(1);
    // Let go of twice, nothing more happens.
    s.unpinDesign(four.pin);
    expect(sweep).toHaveBeenCalledTimes(1);
  });
});

describe('checking out a conversation’s design (#5170)', () => {
  /** Open conversation `id` as the conversation store does, with no request going. */
  const open = async (s: ProjectSession, id: string, more: Partial<Parameters<ProjectSession['checkoutBranch']>[1]> = {}) => {
    const r = await s.checkoutBranch(id, { title: id, running: null, ...more });
    if (!r) throw new Error('The open was overtaken.');
    return r;
  };
  /** Two conversations whose designs differ: A, renamed after B was forked from it, open in the editor. */
  async function diverged() {
    const { dir, s } = await make();
    for (const id of ['c_a', 'c_b']) chatFile(dir, id);
    await s.ownBranch('c_a');
    await fork(s, 'c_a', 'c_b');
    await rename(s, 'Edited in A');
    return { dir, s };
  }
  const diskName = (dir: string) => (JSON.parse(readFileSync(join(dir, SITE), 'utf8')) as { name: string }).name;

  it('puts the opened conversation’s design on the site, and brings back the one it left, edits made by hand included', async () => {
    const { dir, s } = await diverged();
    const heard: string[] = [];
    s.on('changed', (e: { label: string }) => heard.push(e.label));

    expect(await open(s, 'c_b', { title: 'Fork' })).toEqual({ status: 'applied', revision: s.revision });
    expect(s.state.site.name).toBe('Branches');
    expect(diskName(dir)).toBe('Branches');
    expect(heard).toEqual(['Switch to “Fork”']);
    expect(s.branchNow()).toBe('c_b');
    // What the author did by hand in A since its last turn is A's to come back to.
    expect(siteName(dir, history(dir).branches!.c_a.head!)).toBe('Edited in A');

    // Saves from now are B's.
    await rename(s, 'Edited in B');
    expect(siteName(dir, history(dir).branches!.c_b.head!)).toBe('Edited in B');
    expect(siteName(dir, history(dir).branches!.c_a.head!)).toBe('Edited in A');

    expect((await open(s, 'c_a')).status).toBe('applied');
    expect(s.state.site.name).toBe('Edited in A');
    expect(siteName(dir, history(dir).branches!.c_b.head!)).toBe('Edited in B');
    // Each switch is a step of its own in History, after the edits it switched between.
    expect(
      s
        .historyInfo()
        .entries.map((e) => e.label)
        .slice(-4)
    ).toEqual(['Rename site', 'Switch to “Fork”', 'Rename site', 'Switch to “c_a”']);
  });

  it('tells the editor whose design the site holds as a switch, its Undo and its Redo change it (#5406)', async () => {
    const { s } = await diverged();
    const told: Array<string | null> = [];
    s.on('design-owner', (id: string | null) => told.push(id));
    // The snapshot sent for a switch's documents names whose they are already, never the conversation before.
    const withDocs: Array<string | null> = [];
    // And counts it as a design put on the site from then, so a publish asked for on what it shows is told apart.
    const puts: number[] = [];
    s.on('changed', () => {
      withDocs.push(s.designOwner);
      puts.push(s.designPuts);
    });
    const settled = () => new Promise((r) => setTimeout(r, 0));
    expect(s.designOwner).toBe('c_a');
    const start = s.designPuts;
    expect((await open(s, 'c_b')).status).toBe('applied');
    await settled();
    expect(s.designOwner).toBe('c_b');
    await ok(s.undo());
    await settled();
    expect(s.designOwner).toBe('c_a');
    await ok(s.redo());
    await settled();
    expect(s.designOwner).toBe('c_b');
    // Once each, however many of its fields a step set, and nothing told between them.
    expect(told).toEqual(['c_b', 'c_a', 'c_b']);
    expect(withDocs).toEqual(['c_b', 'c_a', 'c_b']);
    expect(puts).toEqual([start + 1, start + 2, start + 3]);
    expect(s.designPuts).toBe(start + 3);
    // Opening the conversation whose design the site holds already tells nothing.
    expect(await open(s, 'c_b')).toEqual({ status: 'unchanged' });
    await settled();
    expect(told).toEqual(['c_b', 'c_a', 'c_b']);
  });

  it('saves no version of a design put on the site after Save was pressed on another (#5438)', async () => {
    const { s } = await diverged();
    expect((await open(s, 'c_b')).status).toBe('applied');
    const before = s.versionsInfo().list.length;
    // Save pressed while the canvas named B's design, with the switch's Undo already under way: the Undo lands first.
    const seen = s.designPuts;
    const undone = s.undo();
    const saved = await s.saveVersion('Branch B', seen);
    await ok(undone);
    expect(s.designOwner).toBe('c_a');
    expect(saved).toEqual({ ok: false, message: VERSION_DESIGN_MOVED });
    expect(s.versionsInfo().list.length).toBe(before);
    // Pressed again on the design there now, or asked with no design named, it is saved.
    expect((await s.saveVersion('Branch A', s.designPuts)).ok).toBe(true);
    expect((await s.saveVersion('Unattended')).ok).toBe(true);
    expect(s.versionsInfo().list.map((v) => v.name)).toEqual(expect.arrayContaining(['Branch A', 'Unattended']));
    expect(s.versionsInfo().list.length).toBe(before + 2);
  });

  it('restores nothing into a branch other than the one named, even one handed the same design (#5438)', async () => {
    const { dir, s } = await make();
    for (const id of ['c_a', 'c_b']) chatFile(dir, id);
    await s.ownBranch('c_a');
    const saved = await s.saveVersion('First');
    expect(saved.ok).toBe(true);
    await rename(s, 'Shared');
    await fork(s, 'c_a', 'c_b');
    const reviewed = await s.reviewVersion(saved.id!);
    const review = reviewed.review!;
    const files = { files: review.files, replaced: review.replaced, others: review.others };
    expect(s.designOwner).toBe('c_a');
    // B was forked at the site as it is: opening it hands it the site with no change to the revision.
    const revision = s.revision;
    expect(await open(s, 'c_b')).toEqual({ status: 'unchanged' });
    await new Promise((r) => setTimeout(r, 0));
    expect(s.designOwner).toBe('c_b');
    expect(s.revision).toBe(revision);
    // Restore pressed while the review named A: refused as stale, whole or one item at a time, and nothing written.
    expect(await s.restoreVersion(saved.id!, review.revision, { ...files, designOwner: 'c_a' })).toEqual({
      ok: false,
      stale: true,
      message: RESTORE_OWNER_MOVED
    });
    expect(
      await s.restoreVersionItem(saved.id!, review.revision, { path: 'siteorigin/pages/pg_home.json', current: null, designOwner: 'c_a' })
    ).toEqual({ ok: false, stale: true, message: RESTORE_OWNER_MOVED });
    expect(s.state.site.name).toBe('Shared');
    expect(s.revision).toBe(revision);
    // Named as the branch holding the site now, it restores into that one.
    await ok(s.restoreVersion(saved.id!, review.revision, { ...files, designOwner: 'c_b' }));
    expect(s.state.site.name).toBe('Branches');
    expect(siteName(dir, history(dir).branches!.c_b.head!)).toBe('Branches');
  });

  it('tells a design no conversation was known to have as such when a switch from it is taken back (#5406)', async () => {
    const { dir, s } = await diverged();
    const settled = () => new Promise((r) => setTimeout(r, 0));
    expect((await open(s, 'c_b')).status).toBe('applied');
    // A's design can't be read: opened, it takes B's design as it is, none known to be its own.
    const head = history(dir).branches!.c_a.head!;
    const leaf = manifest(dir, head).get(SITE)!;
    renameSync(blob(dir, leaf), `${blob(dir, leaf)}.away`);
    expect((await open(s, 'c_a')).status).toBe('unchanged');
    await settled();
    expect(s.designUnknown).toBe(true);
    // Read again, A's own design is put there: known.
    renameSync(`${blob(dir, leaf)}.away`, blob(dir, leaf));
    expect((await open(s, 'c_a')).status).toBe('applied');
    expect(s.designUnknown).toBe(false);
    // Taken back, B's design is on the site with no conversation known to have it: never told as the main design.
    await ok(s.undo());
    await settled();
    expect(s.state.site.name).toBe('Branches');
    expect(s.designOwner).toBeNull();
    expect(s.designUnknown).toBe(true);
  });

  it('tells a deleted conversation’s design put back by Redo as one no conversation is known to have (#5406)', async () => {
    const { dir, s } = await diverged();
    const settled = () => new Promise((r) => setTimeout(r, 0));
    expect((await open(s, 'c_b')).status).toBe('applied');
    await ok(s.undo());
    await settled();
    expect(s.designOwner).toBe('c_a');
    // B deleted, its switch still in History: put back, its design is on the site with no conversation known to have it.
    rmSync(join(dir, '.siteorigin', 'sessions', 'chat', 'c_b.json'), { force: true });
    await s.dropBranches(['c_b']);
    const told: Array<[string | null, boolean]> = [];
    s.on('changed', () => told.push([s.designOwner, s.designUnknown]));
    await ok(s.redo());
    await settled();
    expect(s.state.site.name).toBe('Branches');
    expect(s.designOwner).toBeNull();
    expect(s.designUnknown).toBe(true);
    // Told so with its documents, never as A's design or the main one.
    expect(told[0]).toEqual([null, true]);
    // Nor by a reopened project: History no longer says A holds the site.
    await s.close();
    const again = await reopen(dir);
    expect(again.designOwner).toBeNull();
    await again.close();
  });

  it('tells a deleted conversation’s design put back as unknown in a reopened project not settled yet (#5406)', async () => {
    const { dir, s } = await diverged();
    expect((await open(s, 'c_b')).status).toBe('applied');
    await ok(s.undo());
    rmSync(join(dir, '.siteorigin', 'sessions', 'chat', 'c_b.json'), { force: true });
    await s.dropBranches(['c_b']);
    await s.close();
    const again = await reopen(dir);
    await ok(again.redo());
    expect([again.state.site.name, again.designOwner, again.designUnknown]).toEqual(['Branches', null, true]);
    await again.close();
  });

  it('keeps a design handed to no conversation as unknown when its Redo fails after landing (#5406)', async () => {
    const { dir, s } = await diverged();
    expect((await open(s, 'c_b')).status).toBe('applied');
    await ok(s.undo());
    // B deleted while read elsewhere: the site's saves are no conversation's before the Redo that puts B's design back.
    rmSync(join(dir, '.siteorigin', 'sessions', 'chat', 'c_b.json'), { force: true });
    await s.dropBranches(['c_b']);
    await s.ownBranch(null);
    s.once('changed', () => {
      throw new Error('A listener failed');
    });
    await expect(s.redo()).rejects.toThrow('A listener failed');
    expect([s.state.site.name, s.designOwner, s.designUnknown]).toEqual(['Branches', null, true]);
  });

  it('names the conversation that held the site when the project was last saved, until a reopened project settles it (#5406)', async () => {
    const { dir, s } = await diverged();
    expect((await open(s, 'c_b')).status).toBe('applied');
    await s.close();
    const again = await reopen(dir);
    // Before the chat's restore decides it: what History says held the site, never nobody's.
    expect(again.designOwner).toBe('c_b');
    await again.settleBranch('c_a');
    // Settled: the site is B's design, so B's, whichever conversation the chat restored.
    expect(again.designOwner).toBe('c_b');
    await again.close();

    // B deleted while the project was closed: History's holder names a conversation it keeps no branch for, so none.
    const third = await reopen(dir);
    await third.dropBranches(['c_b']);
    await third.close();
    const fourth = await reopen(dir);
    expect(fourth.designOwner).toBeNull();
    await fourth.close();
  });

  it('keeps Undo and Redo, and where each turn stands, whole across a switch', async () => {
    const { dir, s } = await diverged();
    // An AI turn in A, then a switch to B.
    expect(await s.beginRun('run_1', 'c_a')).toBeNull();
    await rename(s, 'By the AI', { runId: 'run_1', source: 'ai', history: false });
    expect(await s.completeRun('AI: rename')).toBe(true);
    const standing = () => s.historyInfo().entries.find((e) => e.runId === 'run_1')?.applied;
    expect(standing()).toBe(true);
    expect((await open(s, 'c_b')).status).toBe('applied');
    expect(s.state.site.name).toBe('Branches');
    // The turn's step is A's and still in History as it was: B never had it, and nothing took it back.
    expect(standing()).toBe(true);

    // Undo takes the switch back: the site as A left it, and A's again, each branch's design kept.
    const marked = s.checkouts;
    // The editor's chat is told whose design each step across the switch puts on the site (#5397), and no other's.
    const told: Array<string | null> = [];
    s.on('site-conversation', (id: string | null) => told.push(id));
    await ok(s.undo());
    expect(told).toEqual(['c_a']);
    expect(s.state.site.name).toBe('By the AI');
    expect(diskName(dir)).toBe('By the AI');
    expect(s.branchNow()).toBe('c_a');
    expect(s.checkouts).toBe(marked + 1);
    expect(siteName(dir, history(dir).branches!.c_b.head!)).toBe('Branches');
    expect(siteName(dir, history(dir).branches!.c_a.head!)).toBe('By the AI');
    // Redo puts B's back, and B's saves with it.
    await ok(s.redo());
    expect(told).toEqual(['c_a', 'c_b']);
    expect(s.state.site.name).toBe('Branches');
    expect(s.branchNow()).toBe('c_b');
    expect(siteName(dir, history(dir).branches!.c_b.head!)).toBe('Branches');
    expect(siteName(dir, history(dir).branches!.c_a.head!)).toBe('By the AI');
    expect(standing()).toBe(true);
    // And further back, through the switch to A's own steps, which move A's head as A's Undo does.
    await ok(s.undo());
    await ok(s.undo());
    expect(s.state.site.name).toBe('Edited in A');
    expect(told).toEqual(['c_a', 'c_b', 'c_a']);
    expect(standing()).toBe(false);
    expect(siteName(dir, history(dir).branches!.c_a.head!)).toBe('Edited in A');
    expect(siteName(dir, history(dir).branches!.c_b.head!)).toBe('Branches');
    // Opening A, whose design the site holds, adds no step: both are there to redo, the turn as it stood.
    const entries = s.historyInfo().entries.length;
    expect(await open(s, 'c_a')).toEqual({ status: 'unchanged' });
    expect(s.historyInfo().entries).toHaveLength(entries);
    await ok(s.redo());
    expect(standing()).toBe(true);
    expect(told).toEqual(['c_a', 'c_b', 'c_a']);
    await ok(s.redo());
    expect(s.state.site.name).toBe('Branches');
    expect(s.branchNow()).toBe('c_b');
    expect(told).toEqual(['c_a', 'c_b', 'c_a', 'c_b']);
  });

  it('writes nothing when the site holds the conversation’s design already, or it has none of its own', async () => {
    const { dir, s } = await make();
    for (const id of ['c_a', 'c_b', 'c_plain']) chatFile(dir, id);
    await s.ownBranch('c_a');
    await rename(s, 'Shared');
    await fork(s, 'c_a', 'c_b');
    const file = join(dir, '.siteorigin', 'history', 'history.json');
    const before = { text: readFileSync(file, 'utf8'), revision: s.revision, entries: s.historyInfo().entries.length };
    const heard: unknown[] = [];
    s.on('changed', (e) => heard.push(e));

    // B was forked at the site as it is: the same design.
    expect(await open(s, 'c_b')).toEqual({ status: 'unchanged' });
    expect(s.branchNow()).toBe('c_b');
    // A saved conversation that never changed anything carries on from the site as it is.
    expect(await open(s, 'c_plain')).toEqual({ status: 'unchanged' });
    expect(s.branchNow()).toBe('c_plain');
    expect(await open(s, 'c_a')).toEqual({ status: 'unchanged' });
    expect(readFileSync(file, 'utf8')).toBe(before.text);
    expect(s.revision).toBe(before.revision);
    expect(s.historyInfo().entries).toHaveLength(before.entries);
    expect(heard).toEqual([]);
    expect(history(dir).branches!.c_plain).toBeUndefined();

    // What the site keeps as it is, whichever design it holds, makes no design another: the record of what was
    // exported, Content mode (where no design may be put on the site).
    expect(await s.recordPublished(s.state)).toBeNull();
    await ok(s.setEditingMode('content'));
    const kept = { text: readFileSync(file, 'utf8'), revision: s.revision };
    heard.length = 0;
    expect(await open(s, 'c_b')).toEqual({ status: 'unchanged' });
    expect(await open(s, 'c_a')).toEqual({ status: 'unchanged' });
    expect(readFileSync(file, 'utf8')).toBe(kept.text);
    expect(s.revision).toBe(kept.revision);
    expect(heard).toEqual([]);
  });

  it('leaves the site to a request at work, opening the other conversation to be read, and loads it once the request ends', async () => {
    const { dir, s } = await diverged();
    expect(await s.beginRun('run_1', 'c_a')).toBeNull();
    await rename(s, 'Mid-run', { runId: 'run_1', source: 'ai', history: false });
    const revision = s.revision;

    const r = await open(s, 'c_b', { running: { id: 'c_a', title: 'Launch' } });
    expect(r).toEqual({ status: 'blocked', message: expect.stringContaining('working in “Launch”') });
    // Nothing of the request's work was touched, and A's saves stay A's.
    expect(s.state.site.name).toBe('Mid-run');
    expect(diskName(dir)).toBe('Mid-run');
    expect(s.revision).toBe(revision);
    expect(s.branchNow()).toBe('c_a');
    // So with no request named, while one holds the project.
    expect((await open(s, 'c_b')).status).toBe('blocked');
    // The request's own conversation shows the site as the request has it.
    expect(await open(s, 'c_a', { running: { id: 'c_a', title: 'Launch' } })).toEqual({ status: 'unchanged' });
    // So is one whose design the request started from, or one with none of its own: the site, and its saves, are the
    // request's until it ends.
    chatFile(dir, 'c_plain');
    await fork(s, 'c_a', 'c_twin');
    for (const id of ['c_twin', 'c_plain']) expect((await open(s, id)).status).toBe('blocked');
    expect(s.branchNow()).toBe('c_a');
    // A question asked meanwhile in one with none of its own is about the site as it is, which stays the request's.
    expect(await open(s, 'c_plain', { reading: true })).toEqual({ status: 'unchanged' });
    expect((await open(s, 'c_twin', { reading: true })).status).toBe('blocked');
    expect(s.branchNow()).toBe('c_a');
    expect(s.revision).toBe(revision);

    expect(await s.completeRun('AI: rename')).toBe(true);
    expect((await open(s, 'c_b')).status).toBe('applied');
    expect(s.state.site.name).toBe('Branches');
    expect(siteName(dir, history(dir).branches!.c_a.head!)).toBe('Mid-run');
  });

  it('forks a conversation read beside another’s request from its own design, never the one on the site (#5173)', async () => {
    const { dir, s } = await diverged();
    expect(await s.beginRun('run_1', 'c_a')).toBeNull();
    await rename(s, 'Mid-run', { runId: 'run_1', source: 'ai', history: false });
    expect((await open(s, 'c_b', { running: { id: 'c_a', title: 'Launch' } })).status).toBe('blocked');
    // B is open to read while A's request holds the site: a fork of B starts from B's own head.
    const child = await fork(s, 'c_b', 'c_b_child');
    expect(siteName(dir, child.baseStateRef!)).toBe('Branches');
    // A fork of the request's own conversation starts from what it has kept, never its work in progress.
    const twin = await fork(s, 'c_a', 'c_a_child');
    expect(siteName(dir, twin.baseStateRef!)).toBe('Edited in A');
    expect(await s.completeRun('AI: rename')).toBe(true);
  });

  it('forks a conversation that never changed the site, read beside another’s design, from the design its latest reply left (#5173)', async () => {
    const { dir, s } = await make();
    await s.ownBranch('c_a');
    await rename(s, 'Blue');
    // Q asked a question and changed nothing while Blue was on the site; A then went on to Red.
    await s.noteTurnState('run_q');
    await rename(s, 'Red');
    const start = await s.forkStart('c_q');
    const child = await s.forkRecord(start, 'c_q', 'c_q_child', null, 'run_q', true);
    expect(siteName(dir, child.baseStateRef!)).toBe('Blue');
    // Q becomes a branch at that design too, and A's stays where it is.
    expect(siteName(dir, history(dir).branches!.c_q.head!)).toBe('Blue');
    expect(s.state.site.name).toBe('Red');
  });

  it('refuses a fork asked for with its design of a conversation that never changed the site once its reply’s design is gone (#5173)', async () => {
    const { dir, s } = await make();
    await s.ownBranch('c_a');
    await rename(s, 'Red');
    // Q's latest reply left no design that is kept: asked for with its design, it is never given A's.
    const start = await s.forkStart('c_q');
    await expect(s.forkRecord(start, 'c_q', 'c_q_child', null, 'run_gone', true)).rejects.toThrow(/no longer kept/);
    expect(history(dir).branches?.c_q_child).toBeUndefined();
    expect(history(dir).branches?.c_q).toBeUndefined();
    await s.forkAbandon(start, 'c_q', 'c_q_child');
    // Not asked for with it, it starts from the project as it is, as before.
    const again = await s.forkStart('c_q');
    const loose = await s.forkRecord(again, 'c_q', 'c_q_loose', null, 'run_gone');
    expect(siteName(dir, loose.baseStateRef!)).toBe('Red');
  });

  it('opens a conversation to be read when its design can’t be put on the site, and says why', async () => {
    const { dir, s } = await diverged();
    await ok(s.setEditingMode('content'));
    const r = await open(s, 'c_b');
    expect(r).toEqual({ status: 'blocked', message: expect.stringContaining('unlock design editing') });
    expect(s.state.site.name).toBe('Edited in A');
    expect(s.branchNow()).toBe('c_a');
    await ok(s.setEditingMode('full'));

    // A change made outside the app and not loaded yet would vanish under it.
    writeFileSync(join(dir, SITE), readFileSync(join(dir, SITE), 'utf8').replace('Edited in A', 'Edited outside'));
    const waits = await open(s, 'c_b');
    expect(waits).toEqual({ status: 'blocked', message: expect.stringContaining('changed outside the app') });
    expect(diskName(dir)).toBe('Edited outside');
  });

  it('tells the editor whose design the site holds as it changes hands, and nothing for an open that leaves it (#5398)', async () => {
    const { s } = await diverged();
    const told: Array<ReturnType<ProjectSession['canvasBranch']>> = [];
    s.on('canvas', () => told.push(s.canvasBranch()));
    const settled = () => new Promise<void>((r) => setImmediate(r));
    const held = (conversationId: string, known = true) => ({ conversationId, known });
    expect(s.canvasBranch()).toEqual(held('c_a'));

    // Opened again where it holds the site already, or opened to be read: the site, and what the editor is told of
    // it, stay A's.
    expect(await open(s, 'c_a')).toEqual({ status: 'unchanged' });
    await ok(s.setEditingMode('content'));
    expect((await open(s, 'c_b')).status).toBe('blocked');
    await ok(s.setEditingMode('full'));
    expect(await s.beginRun('run_1', 'c_a')).toBeNull();
    expect((await open(s, 'c_b', { running: { id: 'c_a', title: 'Launch' } })).status).toBe('blocked');
    await s.abortRun();
    await settled();
    expect(s.canvasBranch()).toEqual(held('c_a'));
    expect(told).toEqual([]);

    // Put there, once; and given back by Undo of the switch, with the chat still on B.
    expect((await open(s, 'c_b')).status).toBe('applied');
    await settled();
    expect(told).toEqual([held('c_b')]);
    await ok(s.undo());
    await settled();
    expect(told).toEqual([held('c_b'), held('c_a')]);

    // The site's saves are the conversation opened from the moment its turn comes, not as it is asked for.
    const moving = s.ownBranch('c_b');
    expect(s.canvasBranch()).toEqual(held('c_a'));
    await moving;
    await settled();
    expect(told.at(-1)).toEqual(held('c_b'));
    // Whether the site is its design is told too.
    (s as unknown as { ownerUnknown: boolean }).ownerUnknown = true;
    await settled();
    expect(told.at(-1)).toEqual(held('c_b', false));
    (s as unknown as { ownerUnknown: boolean }).ownerUnknown = false;
    await settled();
    expect(told.at(-1)).toEqual(held('c_b'));
    expect(told).toHaveLength(5);
  });

  it('keeps Content mode, the brief and the record of what was exported as they are now', async () => {
    const { dir, s } = await diverged();
    await ok(s.setEditingMode('content'));
    await ok(s.setEditingMode('full'));
    const manifestNow = readFileSync(join(dir, 'siteorigin.project.json'), 'utf8');
    expect((await open(s, 'c_b')).status).toBe('applied');
    // The manifest's own fields saved outside History are the project's, whichever design it holds.
    expect(JSON.parse(readFileSync(join(dir, 'siteorigin.project.json'), 'utf8')).editingMode).toBe(JSON.parse(manifestNow).editingMode);
  });

  it('moves the branch the site belongs to before another’s design replaces it: a change loaded from disk, or a conversation that is no branch yet', async () => {
    const { dir, s } = await diverged();
    // A change the app makes on its own moves no branch while it is made.
    await ok(s.apply({ operations: [{ type: 'site.update', name: 'Loaded from disk' }] }, { label: 'Reload', source: 'system' }));
    expect(siteName(dir, history(dir).branches!.c_a.head!)).toBe('Edited in A');
    expect((await open(s, 'c_b')).status).toBe('applied');
    expect(siteName(dir, history(dir).branches!.c_a.head!)).toBe('Loaded from disk');

    // A saved conversation with no branch, whose design the site holds, becomes one as another's replaces it.
    chatFile(dir, 'c_plain');
    expect(await open(s, 'c_plain')).toEqual({ status: 'unchanged' });
    await ok(s.apply({ operations: [{ type: 'site.update', name: 'Plain' }] }, { label: 'Reload', source: 'system' }));
    expect(history(dir).branches!.c_plain).toBeUndefined();
    expect((await open(s, 'c_a')).status).toBe('applied');
    expect(history(dir).branches!.c_plain.base).toBeNull();
    expect(siteName(dir, history(dir).branches!.c_plain.head!)).toBe('Plain');
    expect((await open(s, 'c_plain')).status).toBe('applied');
    expect(s.state.site.name).toBe('Plain');

    // Whose design it is not known (a project just opened): nothing is moved to the site as it is.
    await ok(s.apply({ operations: [{ type: 'site.update', name: 'Unknown' }] }, { label: 'Reload', source: 'system' }));
    expect((await open(s, 'c_a', { unknownOwner: true })).status).toBe('applied');
    expect(siteName(dir, history(dir).branches!.c_plain.head!)).toBe('Plain');
  });

  it('lets the conversation restored as the project opens take the site as it is, unless that is another’s design', async () => {
    const { dir, s } = await diverged();
    // The site is A's design: B, shown when the project was last used, is shown to be read, with nothing written (a
    // step now would drop what Undo took back before the project closed). Opened, its design is put there.
    const revision = s.revision;
    expect(await open(s, 'c_b', { adopt: true, unknownOwner: true })).toEqual({ status: 'unchanged' });
    expect(s.state.site.name).toBe('Edited in A');
    expect(s.revision).toBe(revision);
    expect(s.branchNow()).toBe('c_a');
    expect((await open(s, 'c_b')).status).toBe('applied');
    expect(s.state.site.name).toBe('Branches');
    expect(siteName(dir, history(dir).branches!.c_a.head!)).toBe('Edited in A');

    // Changed outside the app while it was closed: no branch's design, so the conversation takes it as it is.
    await ok(s.apply({ operations: [{ type: 'site.update', name: 'Edited outside' }] }, { label: 'Reload', source: 'system' }));
    const before = history(dir).branches;
    expect(await open(s, 'c_a', { adopt: true, unknownOwner: true })).toEqual({ status: 'unchanged' });
    expect(s.state.site.name).toBe('Edited outside');
    expect(s.branchNow()).toBe('c_a');
    expect(history(dir).branches).toEqual(before);
    // Its next save is its own, from the site as it took it.
    await rename(s, 'Restored');
    expect(siteName(dir, history(dir).branches!.c_a.head!)).toBe('Restored');
  });

  it('falls back to the site as it is when the design can’t be read', async () => {
    const { dir, s } = await diverged();
    const head = history(dir).branches!.c_b.head!;
    const leaf = manifest(dir, head).get(SITE)!;
    renameSync(blob(dir, leaf), `${blob(dir, leaf)}.away`);
    // The manifest reads, its documents don't: nothing is written, and B carries on from the site.
    const r = await open(s, 'c_b');
    expect(r).toEqual({ status: 'unchanged', message: expect.stringContaining('can’t be read') });
    expect(s.state.site.name).toBe('Edited in A');
    expect(s.branchNow()).toBe('c_b');
    // The site is not B's design for that: chosen again once it reads, B's own is put there, and nothing was moved.
    renameSync(`${blob(dir, leaf)}.away`, blob(dir, leaf));
    expect((await open(s, 'c_b')).status).toBe('applied');
    expect(s.state.site.name).toBe('Branches');
    expect(history(dir).branches!.c_b.head).toBe(head);

    // So with a design whose manifest itself can't be read: A's design, kept on the site, is not B's either.
    const other = await diverged();
    const unread = history(other.dir).branches!.c_b.head!;
    await other.s.close();
    rmSync(blob(other.dir, unread));
    const again = await reopen(other.dir);
    await again.ownBranch('c_a');
    expect(await open(again, 'c_b')).toEqual({ status: 'unchanged', message: expect.stringContaining('can’t be read') });
    expect(await open(again, 'c_a')).toEqual({ status: 'unchanged' });
    expect(history(other.dir).branches!.c_b.head).toBe(unread);
  });

  it('does nothing for an open overtaken by another, or one a request starts under', async () => {
    const { s } = await diverged();
    // Overtaken before it is decided, before it writes, or as its design is about to land.
    for (const turns of [0, 1, 2]) {
      let asked = 0;
      expect(await s.checkoutBranch('c_b', { title: 'c_b', running: null, current: () => asked++ < turns })).toBeNull();
      expect(asked).toBe(turns + 1);
      expect(s.state.site.name).toBe('Edited in A');
      expect(s.branchNow()).toBe('c_a');
    }
    // A request that starts while the design is being read: the site stays the request's.
    let looked = 0;
    const late = () => (looked++ < 2 ? null : { id: 'c_a', title: 'Launch' });
    expect(await open(s, 'c_b', { running: late })).toEqual({ status: 'blocked', message: expect.stringContaining('“Launch”') });
    expect(looked).toBe(3);
    expect(s.state.site.name).toBe('Edited in A');
    expect(s.branchNow()).toBe('c_a');
    expect(s.checkouts).toBe(0);
  });

  it('refuses a design that takes away a component an API endpoint made by hand may import, as Undo does', async () => {
    const { dir, s } = await diverged();
    await ok(
      s.apply({ operations: [{ type: 'component.createCode', name: 'Receipt', source: '<p>receipt</p>\n' }] }, { label: 'Add Receipt' })
    );
    const receipt = Object.values(s.state.components).find((d) => d.name === 'Receipt')!;
    // Written in the endpoints editor, outside History and every design: B's has no Receipt.
    mkdirSync(join(dir, 'src/routes/api/receipt'), { recursive: true });
    writeFileSync(
      join(dir, 'src/routes/api/receipt/+server.ts'),
      `import Receipt from '#lib/siteorigin/custom/${receipt.sourcePath!.split('/').at(-1)}';\nexport const GET = () => new Response(String(Receipt));\n`
    );
    expect(await open(s, 'c_b')).toEqual({
      status: 'blocked',
      message: expect.stringContaining('src/routes/api/receipt/+server.ts may import “Receipt”')
    });
    expect(s.state.components[receipt.id]).toBeDefined();
    expect(s.branchNow()).toBe('c_a');
    rmSync(join(dir, 'src/routes/api/receipt'), { recursive: true });
    expect((await open(s, 'c_b')).status).toBe('applied');
    expect(s.state.components[receipt.id]).toBeUndefined();
  });

  it('leaves the site’s saves with no branch when a switch stops after its journal, and opens nothing until Retry', async () => {
    const { s } = await diverged();
    vi.spyOn(s, 'persist').mockImplementationOnce(async () => {
      (s as unknown as { unsettled: boolean }).unsettled = true;
      throw new Error('disk full');
    });
    await expect(open(s, 'c_b')).rejects.toThrow('disk full');
    // Retry may put B's documents in, or find nothing to finish: neither A's nor B's is given the other's design.
    expect(s.branchNow()).toBeNull();
    expect((s as unknown as { branchOwner: string | null }).branchOwner).toBeNull();
    expect(s.checkouts).toBe(1);
    // Whose design the site holds waits for that.
    for (const id of ['c_a', 'c_b']) expect(await open(s, id)).toEqual({ status: 'blocked', message: expect.stringContaining('Retry') });
    expect(s.branchNow()).toBeNull();
  });

  it('never gives the site another design for a collaborator’s request', async () => {
    const { dir, s } = await diverged();
    chatFile(dir, 'c_plain');
    expect(await open(s, 'c_b', { keepSite: true })).toEqual({ status: 'blocked', message: expect.stringContaining('another design') });
    expect(s.state.site.name).toBe('Edited in A');
    expect(s.branchNow()).toBe('c_a');
    // One with none of its own takes the site as it is.
    expect(await open(s, 'c_plain', { keepSite: true })).toEqual({ status: 'unchanged' });
    expect(s.branchNow()).toBe('c_plain');
  });

  it('keeps the site, and where its saves go, for an open asked with an edit not saved yet (#5403)', async () => {
    const { dir, s } = await diverged();
    chatFile(dir, 'c_plain');
    const why = 'A change of yours is not saved yet.';
    // Another design is left off the site, and said.
    expect(await open(s, 'c_b', { keepSaves: why })).toEqual({ status: 'blocked', message: why });
    // One with none of its own is opened to be read: the site's saves stay the branch the edit was made on.
    expect(await open(s, 'c_plain', { keepSaves: why })).toEqual({ status: 'unchanged', message: why });
    expect(s.state.site.name).toBe('Edited in A');
    expect(s.branchNow()).toBe('c_a');
    // The conversation they go to already opens as it would.
    expect(await open(s, 'c_a', { keepSaves: why })).toEqual({ status: 'unchanged' });
    expect(s.branchNow()).toBe('c_a');
  });

  it('settles, as the project opens, the site with the branch whose design it holds', async () => {
    const { dir, s } = await diverged();
    chatFile(dir, 'c_plain');
    // The site is A's design: shown first or not, A's saves are A's.
    expect(await s.settleBranch('c_b')).toEqual({ owner: 'c_a', exact: true });
    expect(s.branchNow()).toBe('c_a');
    expect(await s.settleBranch('c_a')).toEqual({ owner: 'c_a', exact: true });
    // So once the site was exported, which records what was exported and changes no design.
    expect(await s.recordPublished(s.state)).toBeNull();
    expect(await s.settleBranch('c_b')).toEqual({ owner: 'c_a', exact: true });
    // No branch's: the conversation shown takes the site as it is.
    await ok(s.apply({ operations: [{ type: 'site.update', name: 'Edited outside' }] }, { label: 'Reload', source: 'system' }));
    expect(await s.settleBranch('c_plain')).toEqual({ owner: 'c_plain', exact: false });
    expect(s.branchNow()).toBe('c_plain');
    expect(await s.settleBranch('c_a')).toEqual({ owner: 'c_a', exact: false });
  });

  it('keeps the branch a fork made of its parent when a design was put on the site before the fork was given up', async () => {
    const { dir, s } = await make();
    for (const id of ['c_a', 'c_b', 'c_plain']) chatFile(dir, id);
    await s.ownBranch('c_a');
    await fork(s, 'c_a', 'c_b');
    await rename(s, 'Edited in A');
    expect((await open(s, 'c_plain')).status).toBe('unchanged');
    await ok(s.apply({ operations: [{ type: 'site.update', name: 'Plain' }] }, { label: 'Reload', source: 'system' }));
    // Forking plain makes it a branch at the site as it is; B's design is put on the site before the fork is given up.
    const start = await s.forkStart('c_plain');
    expect(history(dir).branches!.c_plain.head).toBe(start.enrolled);
    expect((await open(s, 'c_b')).status).toBe('applied');
    await s.forkAbandon(start, 'c_plain', null);
    expect(siteName(dir, history(dir).branches!.c_plain.head!)).toBe('Plain');
    expect((await open(s, 'c_plain')).status).toBe('applied');
    expect(s.state.site.name).toBe('Plain');
  });

  it('takes a page the other design lacks away, so the editor falls back to Home', async () => {
    const { s } = await diverged();
    await ok(
      s.apply({ operations: [{ type: 'page.create', pageId: 'pg_onlya', title: 'Only in A', route: '/only-a/' }] }, { label: 'Add page' })
    );
    expect((await open(s, 'c_b')).status).toBe('applied');
    expect(Object.hasOwn(s.state.pages, 'pg_onlya')).toBe(false);
    expect(keepViewValid(s.state, { pageId: 'pg_onlya', selection: null, definitionMode: null })).toEqual({
      pageId: s.state.site.homePageId,
      definitionMode: null
    });
    expect((await open(s, 'c_a')).status).toBe('applied');
    expect(s.state.pages.pg_onlya.title).toBe('Only in A');
  });

  it('saves a request made before another design was put on the site as the conversation whose design it lands on', async () => {
    const { dir, s } = await diverged();
    let release!: () => void;
    const slow = new Promise<void>((r) => (release = r));
    // Made with A open, as the IPC boundary admits it; B's design is put on the site before it saves.
    const answered = asRequest(
      s,
      s.branchNow(),
      async () => {
        await slow;
        await rename(s, 'Asked in A');
      },
      s.checkouts
    );
    expect((await open(s, 'c_b')).status).toBe('applied');
    release();
    await answered;
    const b = history(dir).branches!;
    expect(siteName(dir, b.c_b.head!)).toBe('Asked in A');
    expect(siteName(dir, b.c_a.head!)).toBe('Edited in A');
    // So does a command that named A as it began.
    const asked = { branch: 'c_a', branchAt: s.checkouts - 1 };
    await ok(s.apply({ operations: [{ type: 'site.update', name: 'Named A' }] }, { label: 'Rename site', ...asked }));
    expect(siteName(dir, history(dir).branches!.c_b.head!)).toBe('Named A');
    expect(siteName(dir, history(dir).branches!.c_a.head!)).toBe('Edited in A');
  });

  it('takes a step back, or puts it back, in the branch of the conversation that made it, when another took the site as it was', async () => {
    const { dir, s } = await make();
    for (const id of ['c_a', 'c_b']) chatFile(dir, id);
    await s.ownBranch('c_a');
    expect(await s.beginRun('run_a', 'c_a')).toBeNull();
    await rename(s, 'Made in A', { runId: 'run_a', source: 'ai', history: false });
    expect(await s.completeRun('AI: rename')).toBe(true);
    // B is forked at the site as A's reply left it, and opened: nothing to load.
    await fork(s, 'c_a', 'c_b');
    expect(await open(s, 'c_b')).toEqual({ status: 'unchanged' });
    expect(s.branchNow()).toBe('c_b');

    // Undo takes A's step back: A's design no longer has it, as History says, and nor does B's, whose site it is.
    await ok(s.undo());
    expect(s.state.site.name).toBe('Branches');
    expect(s.branchNow()).toBe('c_b');
    expect(siteName(dir, history(dir).branches!.c_a.head!)).toBe('Branches');
    expect(siteName(dir, history(dir).branches!.c_b.head!)).toBe('Branches');
    await ok(s.redo());
    expect(siteName(dir, history(dir).branches!.c_a.head!)).toBe('Made in A');
    expect(siteName(dir, history(dir).branches!.c_b.head!)).toBe('Made in A');

    // An AI request in B may take it back for the author too: the site stays B's.
    expect(await s.beginRun('run_b', 'c_b')).toBeNull();
    expect((await s.stepHistoryForRun('run_b', 'undo', 1)).ok).toBe(true);
    await s.completeRun('AI: undo');
    expect(s.state.site.name).toBe('Branches');
    expect(s.branchNow()).toBe('c_b');
    expect(siteName(dir, history(dir).branches!.c_a.head!)).toBe('Branches');
    expect(siteName(dir, history(dir).branches!.c_b.head!)).toBe('Branches');

    // A branch that has gone its own way since keeps its design.
    await rename(s, 'Made in B');
    expect((await open(s, 'c_a')).status).toBe('applied');
    await rename(s, 'A again');
    await ok(s.undo());
    expect(siteName(dir, history(dir).branches!.c_b.head!)).toBe('Made in B');
  });

  it('keeps each step one conversation’s, and moves through one conversation’s steps at a time', async () => {
    const { dir, s } = await make();
    for (const id of ['c_a', 'c_b']) chatFile(dir, id);
    await s.ownBranch('c_a');
    const typed = { label: 'Rename site', coalesceKey: 'site-name' };
    await rename(s, 'Typed in A', typed);
    await fork(s, 'c_a', 'c_b');
    expect(await open(s, 'c_b')).toEqual({ status: 'unchanged' });
    // Typed on in B straight away: a step of its own, never joined to A's.
    await rename(s, 'Typed in B', typed);
    const steps = s.historyInfo().entries.slice(-2);
    expect(steps.map((e) => e.label)).toEqual(['Rename site', 'Rename site']);
    // A jump back through both is refused; one at a time, each goes back in its own branch.
    const r = await s.stepTo(steps[0].id, 'undo');
    expect(r).toMatchObject({ ok: false, error: { message: expect.stringContaining('one at a time') } });
    expect(s.state.site.name).toBe('Typed in B');
    await ok(s.undo());
    expect(siteName(dir, history(dir).branches!.c_b.head!)).toBe('Typed in A');
    expect(siteName(dir, history(dir).branches!.c_a.head!)).toBe('Typed in A');
    await ok(s.undo());
    expect(siteName(dir, history(dir).branches!.c_b.head!)).toBe('Branches');
    expect(siteName(dir, history(dir).branches!.c_a.head!)).toBe('Branches');
  });

  it('switches back only one switch at a time, and never from under a request', async () => {
    const { dir, s } = await diverged();
    expect((await open(s, 'c_b')).status).toBe('applied');
    await rename(s, 'Edited in B');
    // A jump back through B's edit and the switch: each is taken back on its own.
    const r = await s.stepTo(s.historyInfo().entries.at(-2)!.id, 'undo');
    expect(r).toMatchObject({ ok: false, error: { message: expect.stringContaining('one at a time') } });
    expect(s.state.site.name).toBe('Edited in B');
    await ok(s.undo());
    expect(siteName(dir, history(dir).branches!.c_b.head!)).toBe('Branches');

    // A request in B can't take the switch back: it would put A's design under it.
    expect(await s.beginRun('run_b', 'c_b')).toBeNull();
    const refused = await s.stepHistoryForRun('run_b', 'undo', 1);
    expect(refused).toMatchObject({ ok: false, error: { message: expect.stringContaining('while the AI is working') } });
    expect(s.state.site.name).toBe('Branches');
    expect(s.branchNow()).toBe('c_b');
    await s.abortRun();
    await ok(s.undo());
    expect(s.branchNow()).toBe('c_a');
    expect(s.state.site.name).toBe('Edited in A');
  });

  it('takes Undo and Redo presses sent together through one conversation’s steps at a time, as one press at a time does (#5305)', async () => {
    const { dir, s } = await make();
    for (const id of ['c_a', 'c_b']) chatFile(dir, id);
    await s.ownBranch('c_a');
    await rename(s, 'A one');
    await rename(s, 'A two');
    await fork(s, 'c_a', 'c_b');
    expect(await open(s, 'c_b')).toEqual({ status: 'unchanged' });
    await rename(s, 'B one');
    await rename(s, 'B two');
    const ids = s.historyInfo().entries.map((e) => e.id);
    const cursor = () => s.historyInfo().entries.filter((e) => e.applied).length;
    const undo = (count: number) =>
      s.undo(undefined, undefined, { revision: s.revision, entryId: s.historyInfo().entries[cursor() - 1].id, count });
    // B's two steps go together; A's are the next press's.
    const at = s.revision;
    expect(await undo(4)).toMatchObject({ ok: true, historySteps: 2, revision: at + 1 });
    expect(s.state.site.name).toBe('A two');
    expect(siteName(dir, history(dir).branches!.c_b.head!)).toBe('A two');
    expect(siteName(dir, history(dir).branches!.c_a.head!)).toBe('A two');
    // A's go together too, and A's branch with them, as it does one step at a time.
    expect(await undo(2)).toMatchObject({ ok: true, historySteps: 2 });
    expect(s.state.site.name).toBe('Branches');
    expect(siteName(dir, history(dir).branches!.c_a.head!)).toBe('Branches');
    expect(siteName(dir, history(dir).branches!.c_b.head!)).toBe('Branches');
    expect(s.branchNow()).toBe('c_b');
    // And forward again, A's first.
    expect(await s.redo({ revision: s.revision, entryId: ids.at(-4)!, count: 4 })).toMatchObject({ ok: true, historySteps: 2 });
    expect(siteName(dir, history(dir).branches!.c_a.head!)).toBe('A two');
    expect(await s.redo({ revision: s.revision, entryId: ids.at(-2)!, count: 2 })).toMatchObject({ ok: true, historySteps: 2 });
    expect(s.state.site.name).toBe('B two');
    expect(siteName(dir, history(dir).branches!.c_b.head!)).toBe('B two');
    expect(siteName(dir, history(dir).branches!.c_a.head!)).toBe('A two');
  });

  it('takes a switch between conversations’ designs alone among presses sent together (#5305)', async () => {
    const { dir, s } = await diverged();
    expect((await open(s, 'c_b')).status).toBe('applied');
    await rename(s, 'Edited in B');
    const entries = () => s.historyInfo().entries;
    const top = () =>
      entries()
        .filter((e) => e.applied)
        .at(-1)!.id;
    expect(await s.undo(undefined, undefined, { revision: s.revision, entryId: top(), count: 3 })).toMatchObject({
      ok: true,
      historySteps: 1
    });
    expect(siteName(dir, history(dir).branches!.c_b.head!)).toBe('Branches');
    // The switch: alone, giving the site back to A.
    expect(await s.undo(undefined, undefined, { revision: s.revision, entryId: top(), count: 2 })).toMatchObject({
      ok: true,
      historySteps: 1
    });
    expect(s.branchNow()).toBe('c_a');
    expect(s.state.site.name).toBe('Edited in A');
    // Put back alone too, and B's edit after it on its own.
    const next = () => entries().find((e) => !e.applied)!.id;
    expect(await s.redo({ revision: s.revision, entryId: next(), count: 2 })).toMatchObject({ ok: true, historySteps: 1 });
    expect(s.branchNow()).toBe('c_b');
    expect(await s.redo({ revision: s.revision, entryId: next(), count: 1 })).toMatchObject({ ok: true, historySteps: 1 });
    expect(s.state.site.name).toBe('Edited in B');
  });

  it('starts a request only on the design it was sent with', async () => {
    const { s } = await diverged();
    expect((await open(s, 'c_b')).status).toBe('applied');
    await ok(s.undo());
    // A request in B sent before Redo put B's design back: Redo put another design on the site than it was sent with.
    const sent = s.checkouts;
    await ok(s.redo());
    expect(s.checkouts).toBe(sent + 1);
    expect(await s.beginRun('run_b', 'c_b', sent)).toEqual(expect.stringContaining('design changed'));
    expect(await s.beginRun('run_b', 'c_b', s.checkouts)).toBeNull();
  });

  it('puts a conversation’s design on the site when it is opened while its own request is only being sent', async () => {
    const { s } = await diverged();
    const sent = s.checkouts;
    // B's request is being sent (no checkpoint yet) when B is opened with A's design on the site: B's own is put there,
    // and the request, written for the other, does not start.
    expect((await open(s, 'c_b', { running: { id: 'c_b', title: 'Fork' } })).status).toBe('applied');
    expect(s.state.site.name).toBe('Branches');
    expect(await s.beginRun('run_b', 'c_b', sent)).toEqual(expect.stringContaining('design changed'));
    // Another conversation's request at work holds the site, whichever request the open was told of.
    expect(await s.beginRun('run_b', 'c_b')).toBeNull();
    expect((await open(s, 'c_a', { running: { id: 'c_a', title: 'Launch' } })).status).toBe('blocked');
    expect(s.state.site.name).toBe('Branches');
  });

  it('keeps whether the site’s design was known as the project opened, whenever another is opened', async () => {
    const { dir, s } = await diverged();
    // Settled as A's exactly: a change loaded since is A's to come back to, whatever the open says it knows.
    expect(await s.settleBranch('c_b')).toEqual({ owner: 'c_a', exact: true });
    await ok(s.apply({ operations: [{ type: 'site.update', name: 'Loaded' }] }, { label: 'Reload', source: 'system' }));
    expect((await open(s, 'c_b')).status).toBe('applied');
    expect(siteName(dir, history(dir).branches!.c_a.head!)).toBe('Loaded');

    // Settled as no branch's: the conversation shown took the site as it was, and its head is not moved to it.
    await ok(s.apply({ operations: [{ type: 'site.update', name: 'Edited outside' }] }, { label: 'Reload', source: 'system' }));
    expect(await s.settleBranch('c_b')).toEqual({ owner: 'c_b', exact: false });
    expect((await open(s, 'c_a')).status).toBe('applied');
    expect(siteName(dir, history(dir).branches!.c_b.head!)).toBe('Branches');
    expect(s.state.site.name).toBe('Loaded');
  });

  it('starts a request that waited only on its own design, or with none of its own on the design it was sent with', async () => {
    const { dir, s } = await diverged();
    chatFile(dir, 'c_plain');
    const sent = s.checkouts;
    // Other designs put on the site while it waited: with no design of its own, it doesn't take the one left there.
    expect((await open(s, 'c_b')).status).toBe('applied');
    expect((await open(s, 'c_a')).status).toBe('applied');
    expect((await open(s, 'c_b')).status).toBe('applied');
    expect(await open(s, 'c_plain', { sentWith: sent })).toEqual({ status: 'blocked', message: MOVED_WHILE_WAITING });
    expect(s.branchNow()).toBe('c_b');
    // Still the design it was sent with: it takes it.
    expect(await open(s, 'c_plain', { sentWith: s.checkouts })).toEqual({ status: 'unchanged' });
    expect(s.branchNow()).toBe('c_plain');
    // One with a design of its own has it put there, whatever was put there meanwhile.
    expect((await open(s, 'c_a', { sentWith: sent })).status).toBe('applied');
    expect(s.state.site.name).toBe('Edited in A');
  });

  it('undoes a turn that is the latest change only while the site holds its conversation’s design', async () => {
    const { dir, s } = await diverged();
    chatFile(dir, 'c_plain');
    expect(await s.beginRun('run_t', 'c_a', s.checkouts)).toBeNull();
    await rename(s, 'Turn in A', { runId: 'run_t', source: 'ai', history: false });
    expect(await s.completeRun('AI: rename')).toBe(true);
    // A conversation with no design of its own takes the site as it is: the turn is still the latest change.
    expect(await open(s, 'c_plain')).toEqual({ status: 'unchanged' });
    expect(await s.undoGroup('run_t')).toMatchObject({
      ok: false,
      error: { message: expect.stringContaining('made in another conversation') }
    });
    expect(s.state.site.name).toBe('Turn in A');
    // History still steps back to it: the one step is the turn's alone.
    const entry = s.historyInfo().entries.find((e) => e.runId === 'run_t')!;
    const reviewed = (await s.reviewAiEntry(entry.id)).review!;
    expect(reviewed).toMatchObject({ elsewhere: true, revert: { ok: false } });
    expect(reviewed.stepBlocked).toBeUndefined();
    expect(reviewPlan(reviewed, s.historyInfo().entries).step).toMatchObject({ direction: 'undo', count: 1 });
    await ok(s.undo());
    expect(s.state.site.name).toBe('Edited in A');
    // A's branch goes with it: its turn is taken back there too.
    expect(siteName(dir, history(dir).branches!.c_a.head!)).toBe('Edited in A');
    await ok(s.redo());
    expect(await open(s, 'c_a')).toEqual({ status: 'unchanged' });
    expect((await s.undoGroup('run_t')).ok).toBe(true);
    expect(s.state.site.name).toBe('Edited in A');
  });

  it('saves a late change into the conversation that took the site since it was asked for, not the one it named', async () => {
    const { dir, s } = await diverged();
    chatFile(dir, 'c_plain');
    const named = { branch: 'c_a', branchAt: s.checkouts };
    const aHead = history(dir).branches!.c_a.head;
    expect(await open(s, 'c_plain')).toEqual({ status: 'unchanged' });
    await rename(s, 'In the plain one');
    await ok(s.apply({ operations: [{ type: 'site.update', name: 'Late copy' }] }, { label: 'Copy', source: 'user', ...named }));
    expect(history(dir).branches!.c_a.head).toBe(aHead);
    expect(siteName(dir, history(dir).branches!.c_plain.head!)).toBe('Late copy');
  });

  it('saves a request asked in a conversation that let another take the site as it was into the one holding it, once that one changed it', async () => {
    const { dir, s } = await diverged();
    chatFile(dir, 'c_plain');
    const aHead = history(dir).branches!.c_a.head;
    let release!: () => void;
    const slow = new Promise<void>((r) => (release = r));
    // As the IPC boundary admits it: made with A open, an image copy, say, that saves once it is made.
    const answered = asRequest(
      s,
      s.branchNow(),
      async () => {
        await slow;
        await rename(s, 'Asked in A');
      },
      s.checkouts
    );
    expect(await open(s, 'c_plain')).toEqual({ status: 'unchanged' });
    await rename(s, 'In the plain one');
    release();
    await answered;
    expect(history(dir).branches!.c_a.head).toBe(aHead);
    expect(siteName(dir, history(dir).branches!.c_plain.head!)).toBe('Asked in A');
  });

  /** Make the session's next `method` call fail as a full disk does, once `after` has run. */
  function failAfter(s: ProjectSession, method: string, after: string) {
    const session = s as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>;
    const original = session[method].bind(s);
    const before = session[after].bind(s);
    session[after] = async (...a: unknown[]) => {
      const r = await before(...a);
      session[after] = before;
      session[method] = async () => {
        session[method] = original;
        throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });
      };
      return r;
    };
  }
  const ownerOf = (s: ProjectSession) => (s as unknown as { branchOwner: string | null }).branchOwner;

  it('gives the site, once Retry finishes a switch that stopped after its journal, to the conversation whose design it holds', async () => {
    const { dir, s } = await diverged();
    const puts = s.designPuts;
    failAfter(s, 'publishing', 'placeJournal');
    await expect(open(s, 'c_b')).rejects.toThrow(/ENOSPC/);
    expect(ownerOf(s)).toBeNull();
    // Its documents not in yet: the design shown is still A's (#5406).
    expect(s.designPuts).toBe(puts);
    expect((await s.retrySave()).ok).toBe(true);
    expect(s.state.site.name).toBe('Branches');
    // Retry put B's design in: another design on the site, so a publish asked for on A's stops.
    expect(s.designPuts).toBe(puts + 1);
    expect(ownerOf(s)).toBe('c_b');
    expect(s.branchNow()).toBe('c_b');
    await rename(s, 'Edited in B');
    expect(siteName(dir, history(dir).branches!.c_b.head!)).toBe('Edited in B');
    expect(siteName(dir, history(dir).branches!.c_a.head!)).toBe('Edited in A');
  });

  it('gives the site back to the conversation a stopped switch left when Retry finds nothing to finish', async () => {
    const { dir, s } = await diverged();
    const puts = s.designPuts;
    failAfter(s, 'publishing', 'placeJournal');
    const told: Array<string | null> = [];
    s.on('site-conversation', (id: string | null) => told.push(id));
    await expect(open(s, 'c_b')).rejects.toThrow(/ENOSPC/);
    rmSync(join(dir, '.siteorigin', 'journal.json'));
    // What the site keeps whichever design it holds changes meanwhile: its project name, its brief.
    const projectFile = join(dir, 'siteorigin.project.json');
    writeFileSync(projectFile, JSON.stringify({ ...JSON.parse(readFileSync(projectFile, 'utf8')), workingCopyName: 'Renamed' }, null, 2));
    expect((await s.retrySave()).ok).toBe(true);
    expect(s.state.site.name).toBe('Edited in A');
    expect(ownerOf(s)).toBe('c_a');
    // The design it held kept: the editor's chat stays as it is (#5397).
    expect(told).toEqual([]);
    // A's design throughout: nothing asked for on it is stopped (#5406).
    expect(s.designPuts).toBe(puts);
  });

  it('gives the site, once Retry finishes an Undo of a switch that stopped after its journal, to the conversation it went back to', async () => {
    const { dir, s } = await diverged();
    expect((await open(s, 'c_b')).status).toBe('applied');
    failAfter(s, 'publishing', 'placeJournal');
    const told: Array<string | null> = [];
    s.on('site-conversation', (id: string | null) => told.push(id));
    await expect(s.undo()).rejects.toThrow(/ENOSPC/);
    expect(ownerOf(s)).toBeNull();
    // The chat follows once Retry has put the design there (#5397), not before.
    expect(told).toEqual([]);
    expect((await s.retrySave()).ok).toBe(true);
    expect(s.state.site.name).toBe('Edited in A');
    expect(ownerOf(s)).toBe('c_a');
    expect(told).toEqual(['c_a']);
    await rename(s, 'Back in A');
    expect(siteName(dir, history(dir).branches!.c_a.head!)).toBe('Back in A');
  });

  it('gives the site, once Retry finishes a Redo of a switch that stopped after its journal, to the conversation it switched to', async () => {
    const { s } = await diverged();
    expect((await open(s, 'c_b')).status).toBe('applied');
    expect((await s.undo()).ok).toBe(true);
    failAfter(s, 'publishing', 'placeJournal');
    const told: Array<string | null> = [];
    s.on('site-conversation', (id: string | null) => told.push(id));
    await expect(s.redo()).rejects.toThrow(/ENOSPC/);
    expect(ownerOf(s)).toBeNull();
    expect((await s.retrySave()).ok).toBe(true);
    expect(s.state.site.name).toBe('Branches');
    expect(ownerOf(s)).toBe('c_b');
    expect(told).toEqual(['c_b']);
    expect(s.branchNow()).toBe('c_b');
  });

  it('tells the editor whose design an Undo of a switch put on the site when a listener of its save threw (#5397)', async () => {
    const { s } = await diverged();
    expect((await open(s, 'c_b')).status).toBe('applied');
    const told: Array<string | null> = [];
    s.on('site-conversation', (id: string | null) => told.push(id));
    s.once('changed', () => {
      throw new Error('A listener failed');
    });
    await expect(s.undo()).rejects.toThrow('A listener failed');
    expect([s.state.site.name, ownerOf(s), told]).toEqual(['Edited in A', 'c_a', ['c_a']]);
  });

  it('tells the editor the site is no conversation’s once Retry finishes a Redo to one deleted since (#5397)', async () => {
    const { dir, s } = await diverged();
    expect((await open(s, 'c_b')).status).toBe('applied');
    await ok(s.undo());
    // Deleted: its file and its branch gone.
    rmSync(join(dir, '.siteorigin', 'sessions', 'chat', 'c_b.json'), { force: true });
    await s.dropBranches(['c_b']);
    failAfter(s, 'publishing', 'placeJournal');
    const told: Array<string | null> = [];
    s.on('site-conversation', (id: string | null) => told.push(id));
    await expect(s.redo()).rejects.toThrow(/ENOSPC/);
    expect(told).toEqual([]);
    expect((await s.retrySave()).ok).toBe(true);
    expect([s.state.site.name, ownerOf(s), told]).toEqual(['Branches', null, [null]]);
  });

  it('puts a switch back with the site for the conversation that took it as it was, so its steps stay its own', async () => {
    const { dir, s } = await diverged();
    chatFile(dir, 'c_plain');
    expect((await open(s, 'c_b')).status).toBe('applied');
    // One with no design of its own takes B's as it is, and changes it.
    expect(await open(s, 'c_plain')).toEqual({ status: 'unchanged' });
    await rename(s, 'In the plain one');
    const bHead = history(dir).branches!.c_b.head;
    await ok(s.undo());
    await ok(s.undo());
    expect([s.state.site.name, ownerOf(s)]).toEqual(['Edited in A', 'c_a']);
    await ok(s.redo());
    expect([s.state.site.name, ownerOf(s)]).toEqual(['Branches', 'c_plain']);
    await ok(s.redo());
    expect([s.state.site.name, ownerOf(s)]).toEqual(['In the plain one', 'c_plain']);
    // B's design is as B left it; the change is the plain one's alone.
    expect(history(dir).branches!.c_b.head).toBe(bHead);
    expect(siteName(dir, history(dir).branches!.c_plain.head!)).toBe('In the plain one');
    // Taken back from B itself, it is B's when put back.
    expect((await open(s, 'c_b')).status).toBe('applied');
    await ok(s.undo());
    await ok(s.redo());
    expect(ownerOf(s)).toBe('c_b');
  });

  it('puts each switch back for the conversation that held the site as it was taken back, through several', async () => {
    const { dir, s } = await diverged();
    chatFile(dir, 'c_plain');
    for (const id of ['c_b', 'c_a', 'c_b']) expect((await open(s, id)).status).toBe('applied');
    expect(await open(s, 'c_plain')).toEqual({ status: 'unchanged' });
    await rename(s, 'In the plain one');
    const bHead = history(dir).branches!.c_b.head;
    for (let i = 0; i < 3; i++) await ok(s.undo());
    expect(ownerOf(s)).toBe('c_b');
    for (let i = 0; i < 3; i++) await ok(s.redo());
    expect([s.state.site.name, ownerOf(s)]).toEqual(['In the plain one', 'c_plain']);
    expect(history(dir).branches!.c_b.head).toBe(bHead);
  });

  it('gives the site, opened again, to the conversation a switch was put back for when another’s head is the same design', async () => {
    const { dir, s } = await diverged();
    chatFile(dir, 'c_plain');
    expect((await open(s, 'c_b')).status).toBe('applied');
    expect(await open(s, 'c_plain')).toEqual({ status: 'unchanged' });
    await rename(s, 'In the plain one');
    await ok(s.undo());
    await ok(s.undo());
    await ok(s.redo());
    expect(ownerOf(s)).toBe('c_plain');
    const bHead = history(dir).branches!.c_b.head;
    expect(history(dir).branches!.c_plain.head).toBe(bHead);
    await s.close();
    const again = await reopen(dir);
    expect(await again.settleBranch('c_a')).toEqual({ owner: 'c_plain', exact: true });
    await ok(again.redo());
    expect(again.state.site.name).toBe('In the plain one');
    expect(history(dir).branches!.c_b.head).toBe(bHead);
    await again.close();
  });

  it('gives the site, opened again, to the conversation a switch taken back gave it to when another’s head is the same design', async () => {
    const { dir, s } = await diverged();
    chatFile(dir, 'c_plain');
    expect((await open(s, 'c_b')).status).toBe('applied');
    expect(await open(s, 'c_plain')).toEqual({ status: 'unchanged' });
    await rename(s, 'In the plain one');
    await ok(s.undo());
    expect((await open(s, 'c_a')).status).toBe('applied');
    await ok(s.undo());
    expect(ownerOf(s)).toBe('c_plain');
    await s.close();
    const again = await reopen(dir);
    expect(await again.settleBranch('c_a')).toEqual({ owner: 'c_plain', exact: true });
    await again.close();
  });

  it('gives the site, opened again, to the conversation holding it as it last saved when another’s head is the same design', async () => {
    const { dir, s } = await diverged();
    chatFile(dir, 'c_plain');
    expect((await open(s, 'c_b')).status).toBe('applied');
    expect(await open(s, 'c_plain')).toEqual({ status: 'unchanged' });
    await rename(s, 'In the plain one');
    await ok(s.undo());
    const bHead = history(dir).branches!.c_b.head;
    expect(history(dir).branches!.c_plain.head).toBe(bHead);
    await s.close();
    const again = await reopen(dir);
    expect(await again.settleBranch('c_a')).toEqual({ owner: 'c_plain', exact: true });
    await ok(again.redo());
    expect(again.state.site.name).toBe('In the plain one');
    expect(history(dir).branches!.c_b.head).toBe(bHead);
    await again.close();
  });

  it('gives the site, opened again, to the conversation last opened onto it when another’s head is the same design', async () => {
    const { dir, s } = await diverged();
    chatFile(dir, 'c_plain');
    expect((await open(s, 'c_b')).status).toBe('applied');
    expect(await open(s, 'c_plain')).toEqual({ status: 'unchanged' });
    await rename(s, 'In the plain one');
    await ok(s.undo());
    expect((await open(s, 'c_a')).status).toBe('applied');
    expect((await open(s, 'c_plain')).status).toBe('applied');
    await s.close();
    const again = await reopen(dir);
    expect(await again.settleBranch('c_a')).toEqual({ owner: 'c_plain', exact: true });
    await again.close();
  });

  it('puts a switch back for the conversation it went to when the one it was taken back from is gone', async () => {
    const { dir, s } = await diverged();
    chatFile(dir, 'c_ask');
    expect((await open(s, 'c_b')).status).toBe('applied');
    expect(await open(s, 'c_ask')).toEqual({ status: 'unchanged' });
    await ok(s.undo());
    rmSync(join(dir, '.siteorigin', 'sessions', 'chat', 'c_ask.json'));
    await ok(s.redo());
    expect(ownerOf(s)).toBe('c_b');
  });

  it('puts a switch back for a new conversation whose first transcript is still being saved', async () => {
    const { dir, s } = await diverged();
    expect((await open(s, 'c_b')).status).toBe('applied');
    // A new conversation takes the site as it is; its request's edit makes its branch before its file is saved.
    expect(await open(s, 'c_new')).toEqual({ status: 'unchanged' });
    expect(await s.beginRun('run_new', 'c_new', s.checkouts)).toBeNull();
    await rename(s, 'Made in the new one', { runId: 'run_new', source: 'ai', history: false });
    expect(await s.completeRun('AI: rename')).toBe(true);
    expect(history(dir).branches!.c_new).toBeDefined();
    const bHead = history(dir).branches!.c_b.head;
    await ok(s.undo());
    await ok(s.undo());
    await ok(s.redo());
    expect(ownerOf(s)).toBe('c_new');
    await ok(s.redo());
    expect(s.state.site.name).toBe('Made in the new one');
    expect(siteName(dir, history(dir).branches!.c_new.head!)).toBe('Made in the new one');
    expect(history(dir).branches!.c_b.head).toBe(bHead);
  });

  it('puts a switch back for a conversation with no branch of its own that took the site as it was', async () => {
    const { dir, s } = await diverged();
    for (const id of ['c_plain', 'c_ask']) chatFile(dir, id);
    expect((await open(s, 'c_b')).status).toBe('applied');
    expect(await open(s, 'c_plain')).toEqual({ status: 'unchanged' });
    await rename(s, 'In the plain one');
    await ok(s.undo());
    await ok(s.undo());
    await ok(s.redo());
    // One that has only asked, with no design of its own, takes the site as it is.
    expect(await open(s, 'c_ask')).toEqual({ status: 'unchanged' });
    expect(history(dir).branches!.c_ask).toBeUndefined();
    const bHead = history(dir).branches!.c_b.head;
    await ok(s.undo());
    await ok(s.redo());
    expect(ownerOf(s)).toBe('c_ask');
    await ok(s.redo());
    expect(s.state.site.name).toBe('In the plain one');
    expect(history(dir).branches!.c_b.head).toBe(bHead);
  });

  it('knows the site as its owner’s once a save brings back the very design of its own', async () => {
    const { dir, s } = await diverged();
    await ok(s.apply({ operations: [{ type: 'site.update', name: 'Loaded' }] }, { label: 'Reload', source: 'system' }));
    expect(await s.settleBranch('c_a')).toEqual({ owner: 'c_a', exact: false });
    const aHead = history(dir).branches!.c_a.head;
    await rename(s, 'Edited in A');
    expect(history(dir).branches!.c_a.head).toBe(aHead);
    await s.noteTurnState('run_known', 'c_a');
    expect((history(dir).turnStates ?? []).find((t) => t.runId === 'run_known')?.ref).toBe(aHead);
  });

  it('puts a switch back for the conversation that took the site as it was after the project is opened again', async () => {
    const { dir, s } = await diverged();
    chatFile(dir, 'c_plain');
    expect((await open(s, 'c_b')).status).toBe('applied');
    expect(await open(s, 'c_plain')).toEqual({ status: 'unchanged' });
    await rename(s, 'In the plain one');
    const bHead = history(dir).branches!.c_b.head;
    await ok(s.undo());
    await ok(s.undo());
    await s.close();
    const again = await reopen(dir);
    await ok(again.redo());
    expect(ownerOf(again)).toBe('c_plain');
    await ok(again.redo());
    expect(again.state.site.name).toBe('In the plain one');
    expect(history(dir).branches!.c_b.head).toBe(bHead);
    await again.close();
  });

  it('puts a switch back for the conversation that took the site as it was once Retry finishes taking it back', async () => {
    const { dir, s } = await diverged();
    chatFile(dir, 'c_plain');
    expect((await open(s, 'c_b')).status).toBe('applied');
    expect(await open(s, 'c_plain')).toEqual({ status: 'unchanged' });
    await rename(s, 'In the plain one');
    await ok(s.undo());
    failAfter(s, 'publishing', 'placeJournal');
    await expect(s.undo()).rejects.toThrow(/ENOSPC/);
    expect((await s.retrySave()).ok).toBe(true);
    expect([s.state.site.name, ownerOf(s)]).toEqual(['Edited in A', 'c_a']);
    await ok(s.redo());
    expect(ownerOf(s)).toBe('c_plain');
  });

  it('puts a switch back for the conversation it went to when the one holding the site took a design not known as its own', async () => {
    const { dir, s } = await diverged();
    chatFile(dir, 'c_plain');
    expect((await open(s, 'c_b')).status).toBe('applied');
    expect(await open(s, 'c_plain')).toEqual({ status: 'unchanged' });
    // A branch of its own, back at B's design.
    await rename(s, 'In the plain one');
    await ok(s.undo());
    // Taken back and put back while it held the site as its design: it is the plain one's.
    await ok(s.undo());
    await ok(s.redo());
    expect(ownerOf(s)).toBe('c_plain');
    const plainHead = history(dir).branches!.c_plain.head;
    (s as unknown as { ownerUnknown: boolean }).ownerUnknown = true;
    await ok(s.undo());
    await ok(s.redo());
    expect(ownerOf(s)).toBe('c_b');
    expect(history(dir).branches!.c_plain.head).toBe(plainHead);
  });

  it('takes a switch back with another holding the site, or once the conversation it put there is gone', async () => {
    const { dir, s } = await diverged();
    chatFile(dir, 'c_plain');
    expect((await open(s, 'c_b')).status).toBe('applied');
    expect(await open(s, 'c_plain')).toEqual({ status: 'unchanged' });
    await ok(s.undo());
    expect([s.state.site.name, ownerOf(s)]).toEqual(['Edited in A', 'c_a']);
    await ok(s.redo());
    // B deleted while it held the site: a new conversation in its place takes the site as it is.
    await s.dropBranches(['c_b']);
    await s.ownBranch('c_new');
    await ok(s.undo());
    expect([s.state.site.name, ownerOf(s)]).toEqual(['Edited in A', 'c_a']);
  });

  it('offers no step back to a turn past another conversation’s change', async () => {
    const { dir, s } = await diverged();
    chatFile(dir, 'c_plain');
    expect(await s.beginRun('run_t', 'c_a', s.checkouts)).toBeNull();
    await rename(s, 'Turn in A', { runId: 'run_t', source: 'ai', history: false });
    expect(await s.completeRun('AI: rename')).toBe(true);
    expect(await open(s, 'c_plain')).toEqual({ status: 'unchanged' });
    await rename(s, 'In the plain one');
    const entry = s.historyInfo().entries.find((e) => e.runId === 'run_t')!;
    expect((await s.reviewAiEntry(entry.id)).review).toMatchObject({ elsewhere: true, stepBlocked: true });
  });

  it('gives a new project’s first conversation the site as its own design', async () => {
    const { dir, s } = await make();
    chatFile(dir, 'c_first');
    expect(await s.settleBranch('c_first')).toEqual({ owner: 'c_first', exact: false });
    await s.noteTurnState('run_first', 'c_first');
    expect((history(dir).turnStates ?? []).some((t) => t.runId === 'run_first')).toBe(true);
  });

  it('records the design a turn left only while the site holds its conversation’s', async () => {
    const { dir, s } = await diverged();
    await s.noteTurnState('run_beside', 'c_b');
    expect((history(dir).turnStates ?? []).some((t) => t.runId === 'run_beside')).toBe(false);
    await ok(s.apply({ operations: [{ type: 'site.update', name: 'Loaded' }] }, { label: 'Reload', source: 'system' }));
    await s.noteTurnState('run_own', 'c_a');
    expect(siteName(dir, history(dir).turnStates!.find((t) => t.runId === 'run_own')!.ref)).toBe('Loaded');
    // Nor while the site is one it carries on from that is not known to be its design.
    expect(await s.settleBranch('c_a')).toEqual({ owner: 'c_a', exact: false });
    await s.noteTurnState('run_unknown', 'c_a');
    expect((history(dir).turnStates ?? []).some((t) => t.runId === 'run_unknown')).toBe(false);
  });

  it('undoes a turn on its own only while the site holds its conversation’s design', async () => {
    const { dir, s } = await diverged();
    expect(await s.beginRun('run_t', 'c_a', s.checkouts)).toBeNull();
    await rename(s, 'Turn in A', { runId: 'run_t', source: 'ai', history: false });
    expect(await s.completeRun('AI: rename')).toBe(true);
    const entry = history(dir).entries.find((e) => e.runId === 'run_t')!;
    expect((await open(s, 'c_b')).status).toBe('applied');
    const refused = await s.revertAiEntry(entry.id);
    expect(refused).toMatchObject({ ok: false, error: { message: expect.stringContaining('made in another conversation') } });
    // Reviewed, it still says what it changed.
    const reviewed = await s.reviewAiEntry(entry.id);
    expect(reviewed.review).toMatchObject({
      elsewhere: true,
      stepBlocked: true,
      revert: { ok: false, reason: expect.stringContaining('made in another conversation') }
    });
    expect(reviewed.review!.changes.length).toBeGreaterThan(0);
    // Nor is a step back to it offered: it would cross the switch with other steps.
    expect(reviewPlan(reviewed.review!, s.historyInfo().entries).step).toBeNull();
    expect(s.state.site.name).toBe('Branches');
    // With A's design back on the site (the switch undone), it is undone there.
    await ok(s.undo());
    expect(s.branchNow()).toBe('c_a');
    expect((await s.revertAiEntry(entry.id)).ok).toBe(true);
    expect(s.state.site.name).toBe('Edited in A');
  });

  it('keeps a design no conversation was known to have out of every head until a change of its holder’s own lands', async () => {
    const { dir, s } = await diverged();
    const heads = () => Object.fromEntries(Object.entries(history(dir).branches!).map(([k, b]) => [k, b.head]));
    const unknownIn = async (name: string) => {
      await ok(s.apply({ operations: [{ type: 'site.update', name }] }, { label: 'Reload', source: 'system' }));
      expect(await s.settleBranch('c_a')).toEqual({ owner: 'c_a', exact: false });
    };
    // Changed outside the app while it was closed, with B shown when it was last used: B takes the site as it is, and
    // neither B nor A (the one settled on as the project opened) has it as its design.
    await unknownIn('Edited outside');
    const before = heads();
    expect(await open(s, 'c_b', { adopt: true })).toEqual({ status: 'unchanged' });
    // Chosen again, B keeps the site as it is, the edits made outside included.
    expect(await open(s, 'c_b')).toEqual({ status: 'unchanged' });
    expect(s.state.site.name).toBe('Edited outside');
    expect((await open(s, 'c_a')).status).toBe('applied');
    expect(heads()).toEqual(before);

    // So when the one it is restored from has fallen behind a change loaded meanwhile: that change is A's, not B's.
    await ok(s.apply({ operations: [{ type: 'site.update', name: 'Loaded into A' }] }, { label: 'Reload', source: 'system' }));
    const bHead = history(dir).branches!.c_b.head;
    expect(await open(s, 'c_b', { adopt: true })).toEqual({ status: 'unchanged' });
    expect(siteName(dir, history(dir).branches!.c_a.head!)).toBe('Loaded into A');
    expect((await open(s, 'c_a')).status).not.toBe('blocked');
    expect(history(dir).branches!.c_b.head).toBe(bHead);

    // A request that starts in A and ends with nothing done leaves it so.
    await unknownIn('Edited outside again');
    expect(await s.beginRun('run_none', 'c_a', s.checkouts)).toBeNull();
    // Chosen again while its request is at work, A keeps the site as it is, still not known to be its design.
    expect(await open(s, 'c_a')).toEqual({ status: 'unchanged' });
    await s.abortRun();
    const kept = heads();
    expect((await open(s, 'c_b')).status).toBe('applied');
    expect(heads()).toEqual(kept);

    // A change of A's request makes the site A's design: what is loaded after it is A's to come back to.
    await unknownIn('Before the AI');
    expect(await s.beginRun('run_ai', 'c_a')).toBeNull();
    await rename(s, 'By the AI', { runId: 'run_ai', source: 'ai', history: false });
    expect(await s.completeRun('AI: rename')).toBe(true);
    await ok(s.apply({ operations: [{ type: 'site.update', name: 'Loaded after the AI' }] }, { label: 'Reload', source: 'system' }));
    expect((await open(s, 'c_b')).status).toBe('applied');
    expect(siteName(dir, history(dir).branches!.c_a.head!)).toBe('Loaded after the AI');

    // So does an outside change the author keeps in A.
    await unknownIn('Before the conflict');
    expect(await s.beginRun('run_held', 'c_a')).toBeNull();
    await rename(s, 'Held by the AI', { runId: 'run_held', source: 'ai', history: false });
    const site = JSON.parse(readFileSync(join(dir, SITE), 'utf8'));
    site.description = 'Edited in another editor';
    writeFileSync(join(dir, SITE), JSON.stringify(site, null, 2) + '\n');
    await s.abortRun();
    expect(s.conflicts).toEqual([expect.objectContaining({ path: SITE, kind: 'canonical' })]);
    expect((await s.resolveConflict(SITE, 'keep')).ok).toBe(true);
    await ok(s.apply({ operations: [{ type: 'site.update', name: 'Loaded after keeping' }] }, { label: 'Reload', source: 'system' }));
    expect((await open(s, 'c_b')).status).toBe('applied');
    expect(siteName(dir, history(dir).branches!.c_a.head!)).toBe('Loaded after keeping');
  });

  it('saves a design no conversation was known to have as none of theirs, until the one it was given to saves its own', async () => {
    const { dir, s } = await diverged();
    chatFile(dir, 'c_plain');
    const unknown = async () => {
      await ok(s.apply({ operations: [{ type: 'site.update', name: 'Edited outside' }] }, { label: 'Reload', source: 'system' }));
      expect(await s.settleBranch('c_a')).toEqual({ owner: 'c_a', exact: false });
    };
    await unknown();
    // Opening one with no design of its own moves no head to the site as it is.
    expect(await open(s, 'c_plain')).toEqual({ status: 'unchanged' });
    expect(siteName(dir, history(dir).branches!.c_a.head!)).toBe('Edited in A');
    // Nor does a new one given the site and giving it back, then another's design put there, then Undo of that.
    await unknown();
    expect(await open(s, 'c_new')).toEqual({ status: 'unchanged' });
    await s.giveBack('c_new');
    expect(s.branchNow()).toBe('c_a');
    expect((await open(s, 'c_b')).status).toBe('applied');
    expect(siteName(dir, history(dir).branches!.c_a.head!)).toBe('Edited in A');
    await ok(s.undo());
    expect(s.state.site.name).toBe('Edited outside');
    expect(s.branchNow()).toBeNull();
    expect(siteName(dir, history(dir).branches!.c_a.head!)).toBe('Edited in A');

    // A save of its own makes it A's: what is loaded after that is A's to come back to.
    await unknown();
    await rename(s, 'Saved in A');
    await ok(s.apply({ operations: [{ type: 'site.update', name: 'Loaded later' }] }, { label: 'Reload', source: 'system' }));
    expect((await open(s, 'c_b')).status).toBe('applied');
    expect(siteName(dir, history(dir).branches!.c_a.head!)).toBe('Loaded later');
  });

  it('never loads the head of the conversation whose design the site holds over what was loaded since', async () => {
    const { s } = await diverged();
    await ok(s.apply({ operations: [{ type: 'site.update', name: 'Loaded' }] }, { label: 'Reload', source: 'system' }));
    const revision = s.revision;
    // A's own request is being sent, or none: either way A's design is on the site already.
    expect(await open(s, 'c_a', { running: { id: 'c_a', title: 'Launch' } })).toEqual({ status: 'unchanged' });
    expect(await open(s, 'c_a')).toEqual({ status: 'unchanged' });
    expect(s.state.site.name).toBe('Loaded');
    expect(s.revision).toBe(revision);
  });

  it('gives the site back to the conversation a new one took it from, unless it changed hands since', async () => {
    const { s } = await diverged();
    expect(await open(s, 'c_new')).toEqual({ status: 'unchanged' });
    expect(s.branchNow()).toBe('c_new');
    await s.giveBack('c_new');
    expect(s.branchNow()).toBe('c_a');
    // Taken from B; then Undo took B's switch back, which gave the site to A: it stays A's.
    expect((await open(s, 'c_b')).status).toBe('applied');
    expect(await open(s, 'c_new')).toEqual({ status: 'unchanged' });
    await ok(s.undo());
    expect(s.branchNow()).toBe('c_a');
    await s.giveBack('c_new');
    expect(s.branchNow()).toBe('c_a');
  });

  it('starts a request only on its own conversation’s design', async () => {
    const { s } = await diverged();
    // B's design was put on the site, then Undo took it back, after the request in B was sent.
    expect((await open(s, 'c_b')).status).toBe('applied');
    await ok(s.undo());
    expect(await s.beginRun('run_b', 'c_b')).toEqual(expect.stringContaining('design changed'));
    expect(s.activeRun).toBeNull();
    // So with no conversation's design on the site (its own was deleted): one is put there before a request starts.
    await s.ownBranch(null);
    expect(await s.beginRun('run_b', 'c_b')).toEqual(expect.stringContaining('design changed'));
    await s.ownBranch('c_a');
    expect(await s.beginRun('run_a', 'c_a')).toBeNull();
  });
});

describe('what deleting conversations would lose of their designs (#5429)', () => {
  it('names each one whose own design is off the canvas and is no head that stays, never the site’s', async () => {
    const { dir, s } = await make();
    for (const id of ['c_a', 'c_b', 'c_c']) chatFile(dir, id);
    await s.ownBranch('c_a');
    await fork(s, 'c_a', 'c_b');
    await fork(s, 'c_a', 'c_c');
    // Every head is the site's design: deleting any of them, or all, loses none.
    expect(await s.designsLost(['c_b'])).toEqual([]);
    expect(await s.designsLost(null)).toEqual([]);

    await rename(s, 'Edited in A');
    const heads = history(dir).branches!;
    expect(heads.c_b.head).toBe(heads.c_c.head);
    // B and C share the design A was forked at, which the site no longer is: either one keeps it while the other goes.
    expect(await s.designsLost(['c_b'])).toEqual([]);
    expect((await s.designsLost(['c_b', 'c_c'])).sort()).toEqual(['c_b', 'c_c']);
    // A's is the site's; a conversation that is no branch has no design of its own to lose.
    expect(await s.designsLost(['c_a'])).toEqual([]);
    expect(await s.designsLost(['c_none'])).toEqual([]);
    expect((await s.designsLost(null)).sort()).toEqual(['c_b', 'c_c']);

    // C changes the site: A's design is off the canvas now, and B's is kept only as C's base, a baseline nothing can
    // reopen, so both go with their conversations.
    await s.ownBranch('c_c');
    await rename(s, 'Edited in C');
    expect(history(dir).branches!.c_c.base).toBe(heads.c_b.head);
    expect(await s.designsLost(['c_b'])).toEqual(['c_b']);
    expect(await s.designsLost(['c_a'])).toEqual(['c_a']);
    expect(await s.designsLost(['c_c'])).toEqual([]);
    expect((await s.designsLost(null)).sort()).toEqual(['c_a', 'c_b']);
    // Asking writes nothing: every branch is still there.
    expect(Object.keys(history(dir).branches!).sort()).toEqual(['c_a', 'c_b', 'c_c']);

    // A project only looked at here drops no branch, so it loses nothing.
    const looked = await ProjectSession.openReadOnly(dir, { reason: 'Looked at', canUnlock: false });
    open.push(looked);
    expect(await looked.designsLost(null)).toEqual([]);
  });
});
