/**
 * A variation's draft (#5176): a request on it works on the site its conversation's branch head holds, in memory, checked
 * by the project session as its own batches are, and kept by moving that branch's head. The open site, its documents,
 * its revision and its History never change for it, and stopping it puts the draft back.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { ProjectSession } from '../../src/main/project/session';
import { DraftSession } from '../../src/main/project/isolated-draft';
import { sha } from '../../src/main/project/fsutil';
import { readManifest } from '../../src/main/project/design-state';
import { VARIATION_MOVED, VARIATION_ON_SITE } from '../../src/main/project/session-branches';

const dirs: string[] = [];
const open: ProjectSession[] = [];
afterEach(async () => {
  for (const s of open.splice(0)) await s.close().catch(() => undefined);
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

const SITE = 'siteorigin/site.json';
const blob = (dir: string, h: string) => join(dir, '.siteorigin', 'history', 'blobs', `${h}.json`);
const history = (dir: string) =>
  JSON.parse(readFileSync(join(dir, '.siteorigin', 'history', 'history.json'), 'utf8')) as {
    branches?: Record<string, { base: string | null; head: string | null }>;
    turnStates?: Array<{ runId: string; ref: string }>;
    entries: unknown[];
  };
/** The site's name design state `ref` holds, read back from the blob store. */
const siteName = (dir: string, ref: string) => {
  const text = readFileSync(blob(dir, ref), 'utf8');
  expect(sha(text)).toBe(ref);
  const docs = readManifest(text)!;
  return (JSON.parse(readFileSync(blob(dir, docs.get(SITE)!), 'utf8')) as { name: string }).name;
};
const onDisk = (dir: string) => (JSON.parse(readFileSync(join(dir, SITE), 'utf8')) as { name: string }).name;

/** A project whose conversation `c_parent` holds the site, with variations `children` forked from it as Try variations does. */
async function family(children: string[]) {
  const dir = mkdtempSync(join(tmpdir(), 'so-draft-'));
  dirs.push(dir);
  const s = await ProjectSession.create(dir, createStarterState('business', 'Draft', false));
  open.push(s);
  await s.ownBranch('c_parent');
  const seed = await s.variationSeed('c_parent', 'run_ack');
  for (const id of children) await s.forkRecord({ ...seed, enrolled: null }, 'c_parent', id, null, null);
  s.unpinDesign(seed);
  return { dir, s, seed };
}

/** A draft of variation `id`'s head. */
async function draftOf(s: ProjectSession, id: string) {
  const seed = await s.draftSeed(id);
  if (!seed.ok) throw new Error(seed.message);
  return new DraftSession(s, id, seed);
}

const rename = (d: DraftSession, name: string, runId: string) =>
  d.apply({ operations: [{ type: 'site.update', name }] }, { label: 'Rename site', source: 'ai', runId, history: true });

describe('a variation’s draft (#5176)', () => {
  it('starts every variation from one design, recorded as the reply that tried them', async () => {
    const { dir, seed } = await family(['c_v1', 'c_v2']);
    const h = history(dir);
    expect(h.branches?.c_v1).toEqual({ base: seed.ref, head: seed.ref, parent: 'c_parent' });
    expect(h.branches?.c_v2).toEqual({ base: seed.ref, head: seed.ref, parent: 'c_parent' });
    // The parent's design is its own branch's, and the reply saying the variations are tried names it.
    expect(h.branches?.c_parent?.head).toBe(seed.ref);
    expect(h.turnStates?.find((t) => t.runId === 'run_ack')?.ref).toBe(seed.ref);
  });

  it('changes only the draft: the site, its revision, its files and its History stay as they are', async () => {
    const { dir, s, seed } = await family(['c_v1']);
    const before = { state: s.state, revision: s.revision, entries: history(dir).entries.length };
    const d = await draftOf(s, 'c_v1');
    expect(await d.beginRun('run_v1')).toBeNull();
    const r = await rename(d, 'Bold Bakery', 'run_v1');
    expect(r.ok).toBe(true);
    expect(d.state.site.name).toBe('Bold Bakery');
    expect(d.runChanged()).toBe(true);
    expect(s.state).toBe(before.state);
    expect(s.revision).toBe(before.revision);
    expect(onDisk(dir)).toBe('Draft');

    // Kept: its branch's head moves to the draft's design, and nothing of the site does.
    expect(await d.completeRun('Rename site')).toBe(true);
    const head = s.branchHead('c_v1')!;
    expect(head).not.toBe(seed.ref);
    expect(siteName(dir, head)).toBe('Bold Bakery');
    expect(history(dir).turnStates?.find((t) => t.runId === 'run_v1')?.ref).toBe(head);
    expect(s.state).toBe(before.state);
    expect(s.revision).toBe(before.revision);
    expect(history(dir).entries.length).toBe(before.entries);
    expect(onDisk(dir)).toBe('Draft');
    // Its History has no steps to Undo: the variation is kept or not as one.
    expect(d.historyInfo().entries).toEqual([]);
    expect((await d.undoGroup()).ok).toBe(false);
    d.release();
  });

  it('puts the draft back when its request stops, keeping nothing', async () => {
    const { s, seed } = await family(['c_v1']);
    const d = await draftOf(s, 'c_v1');
    const changes: string[] = [];
    d.onChange((state) => changes.push(state.site.name));
    await d.beginRun('run_v1');
    await rename(d, 'Gone soon', 'run_v1');
    expect(await d.abortRun()).toMatchObject({ restored: true });
    expect(d.state.site.name).toBe('Draft');
    expect(changes).toEqual(['Gone soon', 'Draft']);
    expect(s.branchHead('c_v1')).toBe(seed.ref);
    // Let go of: nothing more lands in it.
    d.release();
    expect(d.gone).toBe(true);
    expect((await rename(d, 'Late', 'run_v1')).ok).toBe(false);
  });

  it('refuses a batch from another request than the one working on it', async () => {
    const { s } = await family(['c_v1']);
    const d = await draftOf(s, 'c_v1');
    await d.beginRun('run_v1');
    expect(await d.beginRun('run_other')).toMatch(/already working/);
    expect((await rename(d, 'Not mine', 'run_other')).ok).toBe(false);
    expect(d.state.site.name).toBe('Draft');
    d.release();
  });

  it('checks a batch against the draft, not the site: a change already made in the draft is one to make again', async () => {
    const { s } = await family(['c_v1']);
    // The site moves on while the variation is tried: the draft still starts where its branch was.
    const site = await s.apply({ operations: [{ type: 'site.update', name: 'Site moved on' }] }, { label: 'Rename' });
    expect(site.ok).toBe(true);
    const d = await draftOf(s, 'c_v1');
    expect(d.state.site.name).toBe('Draft');
    await d.beginRun('run_v1');
    expect((await rename(d, 'Variation', 'run_v1')).ok).toBe(true);
    expect(await d.completeRun('Rename')).toBe(true);
    expect(s.state.site.name).toBe('Site moved on');
    d.release();
  });

  it('is not kept once its branch has moved meanwhile, and says why', async () => {
    const { s } = await family(['c_v1']);
    const a = await draftOf(s, 'c_v1');
    const b = await draftOf(s, 'c_v1');
    await a.beginRun('run_a');
    await b.beginRun('run_b');
    await rename(a, 'First', 'run_a');
    await rename(b, 'Second', 'run_b');
    expect(await a.completeRun('Rename')).toBe(true);
    await expect(b.completeRun('Rename')).rejects.toThrow(VARIATION_MOVED);
    // Its rollback goes back to where it started, and the kept one's head stays.
    await b.abortRun();
    expect(b.state.site.name).toBe('Draft');
    a.release();
    b.release();
  });

  it('is not kept once its conversation’s design was put on the site meanwhile', async () => {
    const { s } = await family(['c_v1']);
    const d = await draftOf(s, 'c_v1');
    await d.beginRun('run_v1');
    await rename(d, 'Too late', 'run_v1');
    await s.ownBranch('c_v1');
    await expect(d.completeRun('Rename')).rejects.toThrow(VARIATION_ON_SITE);
    d.release();
  });

  it('keeps nothing once its request is stopped while it waits to be kept', async () => {
    const { s, seed } = await family(['c_v1']);
    const d = await draftOf(s, 'c_v1');
    await d.beginRun('run_v1');
    await rename(d, 'Stopped', 'run_v1');
    let wanted = true;
    const kept = d.completeRun('Rename', undefined, () => wanted);
    // Stop pressed while the commit waits for the project's turn.
    wanted = false;
    await expect(kept).rejects.toThrow('Canceled');
    expect(s.branchHead('c_v1')).toBe(seed.ref);
    d.release();
  });

  it('moves no head for a turn that changed nothing, and records it at the design it started from', async () => {
    const { dir, s, seed } = await family(['c_v1']);
    const d = await draftOf(s, 'c_v1');
    await d.beginRun('run_v1');
    expect(await d.completeRun('Nothing')).toBe(false);
    expect(s.branchHead('c_v1')).toBe(seed.ref);
    expect(history(dir).turnStates?.find((t) => t.runId === 'run_v1')?.ref).toBe(seed.ref);
    d.release();
  });

  it('answers a tool call asked again with its first answer, and refuses its key for another change', async () => {
    const { s } = await family(['c_v1']);
    const d = await draftOf(s, 'c_v1');
    await d.beginRun('run_v1');
    const opts = { label: 'Rename site', source: 'ai' as const, runId: 'run_v1', history: true, idempotencyKey: 'call_1' };
    const first = await d.apply({ operations: [{ type: 'site.update', name: 'Once' }], expectedRevision: d.revision }, opts);
    expect(first.ok).toBe(true);
    const again = await d.apply({ operations: [{ type: 'site.update', name: 'Once' }], expectedRevision: d.revision - 1 }, opts);
    expect(again).toEqual(first);
    const other = await d.apply({ operations: [{ type: 'site.update', name: 'Other' }] }, opts);
    expect(other.ok).toBe(false);
    expect(other.error?.code).toBe('INVALID_ARGUMENT');
    expect(d.state.site.name).toBe('Once');
    // Another call landing first leaves the earlier call's answer as it was.
    const second = await d.apply({ operations: [{ type: 'site.update', name: 'Twice' }] }, { ...opts, idempotencyKey: 'call_2' });
    expect(second.ok).toBe(true);
    expect(await d.apply({ operations: [{ type: 'site.update', name: 'Once' }], expectedRevision: 0 }, opts)).toEqual(first);
    expect(d.state.site.name).toBe('Twice');
    d.release();
  });

  it('holds the site’s Content mode as it is now, not the one its design was saved with', async () => {
    const { s } = await family(['c_v1']);
    const d = await draftOf(s, 'c_v1');
    await d.beginRun('run_v1');
    const brand = (value: string) =>
      d.apply(
        { operations: [{ type: 'token.set', tokenId: 'color.brand', value }] },
        { label: 'Brand', source: 'ai', runId: 'run_v1', history: true }
      );
    expect((await brand('#123456')).ok).toBe(true);
    // Turned on while the variation is tried: its next design change is refused, its draft left as it was.
    expect((await s.setEditingMode('content')).ok).toBe(true);
    const refused = await brand('#654321');
    expect(refused.ok).toBe(false);
    expect(refused.error?.code).toBe('SCOPE_MISMATCH');
    // And off again: design changes are the draft's to make.
    expect((await s.setEditingMode('full')).ok).toBe(true);
    expect((await brand('#abcdef')).ok).toBe(true);
    d.release();
  });

  it('is not put back over a variation kept since by Undo of a switch away from it', async () => {
    const { dir, s } = await family(['c_v1']);
    for (const id of ['c_parent', 'c_v1']) {
      mkdirSync(join(dir, '.siteorigin', 'sessions', 'chat'), { recursive: true });
      writeFileSync(
        join(dir, '.siteorigin', 'sessions', 'chat', `${id}.json`),
        JSON.stringify({ id, title: id, createdAt: '', messages: [] })
      );
    }
    // The parent's design moves on, so the two differ.
    expect((await s.apply({ operations: [{ type: 'site.update', name: 'Parent moved on' }] }, { label: 'Rename' })).ok).toBe(true);
    // The variation on the site, then the parent's design back: a switch away from the variation, the latest step.
    expect((await s.checkoutBranch('c_v1', { title: 'c_v1', running: null }))?.status).toBe('applied');
    expect((await s.checkoutBranch('c_parent', { title: 'c_parent', running: null }))?.status).toBe('applied');
    const d = await draftOf(s, 'c_v1');
    await d.beginRun('run_v1');
    await rename(d, 'Kept variation', 'run_v1');
    expect(await d.completeRun('Rename')).toBe(true);
    const kept = s.branchHead('c_v1')!;
    d.release();
    // Undo would put the variation's earlier design on the site as its own: refused, its head left where it was kept.
    const undone = await s.undo();
    expect(undone.ok).toBe(false);
    expect(undone.error?.code).toBe('CONFLICT');
    expect(s.branchHead('c_v1')).toBe(kept);
    expect(siteName(dir, kept)).toBe('Kept variation');
    expect(s.branchNow()).toBe('c_parent');
    expect(s.state.site.name).toBe('Parent moved on');
    // Another variation kept since brings its design back as it was: the switch can be taken back again.
    const back = await draftOf(s, 'c_v1');
    await back.beginRun('run_back');
    await rename(back, 'Draft', 'run_back');
    expect(await back.completeRun('Rename')).toBe(true);
    back.release();
    expect((await s.undo()).ok).toBe(true);
    expect(s.branchNow()).toBe('c_v1');
    expect(s.state.site.name).toBe('Draft');
  });

  it('is not put back over a variation kept since by Redo of a switch to it', async () => {
    const { dir, s } = await family(['c_v1']);
    for (const id of ['c_parent', 'c_v1']) {
      mkdirSync(join(dir, '.siteorigin', 'sessions', 'chat'), { recursive: true });
      writeFileSync(
        join(dir, '.siteorigin', 'sessions', 'chat', `${id}.json`),
        JSON.stringify({ id, title: id, createdAt: '', messages: [] })
      );
    }
    expect((await s.apply({ operations: [{ type: 'site.update', name: 'Parent moved on' }] }, { label: 'Rename' })).ok).toBe(true);
    // The variation put on the site, and taken off again by Undo: the switch to it is there to redo.
    expect((await s.checkoutBranch('c_v1', { title: 'c_v1', running: null }))?.status).toBe('applied');
    expect((await s.undo()).ok).toBe(true);
    expect(s.branchNow()).toBe('c_parent');
    const d = await draftOf(s, 'c_v1');
    await d.beginRun('run_v1');
    await rename(d, 'Kept variation', 'run_v1');
    expect(await d.completeRun('Rename')).toBe(true);
    const kept = s.branchHead('c_v1')!;
    d.release();
    const redone = await s.redo();
    expect(redone.ok).toBe(false);
    expect(redone.error?.code).toBe('CONFLICT');
    expect(s.branchHead('c_v1')).toBe(kept);
    expect(s.state.site.name).toBe('Parent moved on');
  });

  it('refuses a batch that is not the AI’s own', async () => {
    const { s } = await family(['c_v1']);
    const d = await draftOf(s, 'c_v1');
    const r = await s.apply(
      { operations: [{ type: 'site.update', name: 'By hand' }] },
      { label: 'Rename', draft: { state: d.state, revision: d.revision } }
    );
    expect(r.ok).toBe(false);
    expect(s.state.site.name).toBe('Draft');
    d.release();
  });
});
