/**
 * Conversation branches' design states (#5168, src/main/project/session-branches.ts): content-addressed manifests of
 * the site's documents in History's blob store, a head per branch that the saves of its conversation move, the state
 * each recent chat turn left, and what sweeps and Free up space keep for them. Never a Saved version.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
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
import { stateToDocs } from '../../src/main/project/documents';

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
const rename = (s: ProjectSession, name: string, opts: { history?: boolean; runId?: string; source?: 'ai' } = {}) =>
  ok(s.apply({ operations: [{ type: 'site.update', name }] }, { label: 'Rename site', ...opts }));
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
      c_b: { base: design.baseStateRef, head: design.baseStateRef }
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
    expect(b.c_b).toEqual({ base: forked, head: forked });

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
    expect(history(dir).branches!.c_b).toEqual(b.c_b.base ? { base: forked, head: history(dir).branches!.c_b.head } : {});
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
    // B is open; the request runs in A.
    await s.ownBranch('c_b');
    expect(await s.beginRun('run_1', 'c_a')).toBeNull();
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
    // only as the request ends.
    expect(await s.beginRun('run_2', 'c_new')).toBeNull();
    await rename(s, 'Second', { runId: 'run_2', source: 'ai', history: false });
    expect(await s.completeRun('AI: second')).toBe(true);
    expect(history(dir).branches!.c_new).toEqual({ base: null, head: history(dir).turnStates!.at(-1)!.ref });
    expect(siteName(dir, history(dir).branches!.c_new.head!)).toBe('Second');

    // So does an undo a request takes for the author, in a conversation as new.
    await rename(s, 'Third');
    expect(await s.beginRun('run_3', 'c_fresh')).toBeNull();
    expect((await s.stepHistoryForRun('run_3', 'undo', 1)).ok).toBe(true);
    expect(history(dir).branches!.c_fresh.base).toBeNull();
    expect(siteName(dir, history(dir).branches!.c_fresh.head!)).toBe('Second');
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
    // The fork itself starts from the project as it was asked for.
    expect(siteName(dir, design.baseStateRef!)).toBe('Renamed elsewhere');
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
