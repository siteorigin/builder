/**
 * A project handed over (#2405): the editable export marks it, its first writable opening saves "Original handover",
 * pinned, and a pinned version can't be deleted until it is unpinned.
 */
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { ORIGINAL_HANDOVER, ProjectSession, STARTING_VERSION } from '../../src/main/project/session';
import { HANDOVER_MARKER, markHandover } from '../../src/main/project/handover-marker';
import { copyProjectSource } from '../../src/main/export';
import { VersionStore } from '../../src/main/project/versions';

const dirs: string[] = [];
const open: ProjectSession[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const s of open.splice(0)) await s.close().catch(() => undefined);
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

const temp = () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'so-handover-')));
  dirs.push(dir);
  return dir;
};
async function session(dir: string) {
  const s = await ProjectSession.open(dir, 'test');
  open.push(s);
  return s;
}
/** A project as it arrives: its source alone (no `.siteorigin/`), marked. */
async function delivered(name = 'Handed Over') {
  const from = temp();
  const s = await ProjectSession.create(from, createStarterState('business', name, false));
  await s.close();
  const dir = temp();
  await copyProjectSource(from, dir);
  await markHandover(dir);
  return dir;
}
const rows = (s: ProjectSession) => s.versionsInfo().list.map((v) => ({ name: v.name, pinned: !!v.pinned, handover: !!v.handover }));
const marked = (dir: string) => existsSync(join(dir, HANDOVER_MARKER));

describe('the first opening of a project handed over', () => {
  it('saves a pinned "Original handover" once, and removes the mark', async () => {
    const dir = await delivered();
    const s = await session(dir);
    expect(await s.recordStartingVersion()).toBe(true);
    expect(rows(s)).toEqual([{ name: ORIGINAL_HANDOVER, pinned: true, handover: true }]);
    expect(marked(dir)).toBe(false);
    await s.close();
    const again = await session(dir);
    expect(await again.recordStartingVersion()).toBe(false);
    expect(rows(again)).toEqual([{ name: ORIGINAL_HANDOVER, pinned: true, handover: true }]);
  });

  it('keeps the mark when saving fails, and tries again at the next opening', async () => {
    const dir = await delivered();
    const s = await session(dir);
    vi.spyOn(VersionStore.prototype, 'add').mockRejectedValueOnce(new Error('The disk is full.'));
    expect(await s.recordStartingVersion()).toBe(false);
    expect(marked(dir)).toBe(true);
    await s.close();
    const again = await session(dir);
    expect(await again.recordStartingVersion()).toBe(true);
    expect(rows(again)).toEqual([{ name: ORIGINAL_HANDOVER, pinned: true, handover: true }]);
  });

  it('never calls a project edited after a failed attempt the original, even with History emptied', async () => {
    const dir = await delivered();
    const s = await session(dir);
    vi.spyOn(VersionStore.prototype, 'add').mockRejectedValueOnce(new Error('The disk is full.'));
    expect(await s.recordStartingVersion()).toBe(false);
    expect((await s.apply({ operations: [{ type: 'site.update', name: 'Changed' }] }, { label: 'Rename', source: 'user' })).ok).toBe(true);
    await s.close();
    // As Free up space leaves it: the change is there, and History has no step for it.
    rmSync(join(dir, '.siteorigin/history/history.json'));
    const again = await session(dir);
    expect(await again.recordStartingVersion()).toBe(true);
    expect(rows(again)).toEqual([{ name: STARTING_VERSION, pinned: false, handover: false }]);
    expect(marked(dir)).toBe(false);
  });

  it('never calls a project whose media were replaced after a failed attempt the original', async () => {
    // The site's name names the picture, so a version of it holds the file.
    const dir = await delivered('brand.png');
    mkdirSync(join(dir, 'static/assets'), { recursive: true });
    writeFileSync(join(dir, 'static/assets/brand.png'), 'delivered');
    const s = await session(dir);
    vi.spyOn(VersionStore.prototype, 'add').mockRejectedValueOnce(new Error('The disk is full.'));
    expect(await s.recordStartingVersion()).toBe(false);
    await s.close();
    // The same size and time as what was delivered: only its bytes differ.
    const { atime, mtime } = statSync(join(dir, 'static/assets/brand.png'));
    writeFileSync(join(dir, 'static/assets/brand.png'), 'replaced!');
    utimesSync(join(dir, 'static/assets/brand.png'), atime, mtime);
    const again = await session(dir);
    expect(await again.recordStartingVersion()).toBe(true);
    expect(rows(again)).toEqual([{ name: STARTING_VERSION, pinned: false, handover: false }]);
  });

  it('still calls it the original when the same media are put back with another time', async () => {
    const dir = await delivered('brand.png');
    mkdirSync(join(dir, 'static/assets'), { recursive: true });
    writeFileSync(join(dir, 'static/assets/brand.png'), 'delivered');
    const s = await session(dir);
    vi.spyOn(VersionStore.prototype, 'add').mockRejectedValueOnce(new Error('The disk is full.'));
    expect(await s.recordStartingVersion()).toBe(false);
    await s.close();
    utimesSync(join(dir, 'static/assets/brand.png'), new Date(0), new Date(0));
    const again = await session(dir);
    expect(await again.recordStartingVersion()).toBe(true);
    expect(rows(again)).toEqual([{ name: ORIGINAL_HANDOVER, pinned: true, handover: true }]);
  });

  it('never calls a project changed since it arrived the original', async () => {
    const dir = await delivered();
    const s = await session(dir);
    expect((await s.apply({ operations: [{ type: 'site.update', name: 'Changed' }] }, { label: 'Rename', source: 'user' })).ok).toBe(true);
    expect(await s.recordStartingVersion()).toBe(true);
    expect(rows(s)).toEqual([{ name: STARTING_VERSION, pinned: false, handover: false }]);
    expect(marked(dir)).toBe(false);
  });

  it('removes a mark found beside a list of versions', async () => {
    const dir = await delivered();
    const s = await session(dir);
    await s.recordStartingVersion();
    await markHandover(dir);
    expect(await s.recordStartingVersion()).toBe(false);
    expect(marked(dir)).toBe(false);
  });

  it('copies of the project never take the mark along', async () => {
    const dir = await delivered();
    for (const keepPrivate of [false, true]) {
      const copy = temp();
      await copyProjectSource(dir, copy, { keepPrivate });
      expect(marked(copy)).toBe(false);
    }
  });

  it('replaces a folder that came by the mark’s name', async () => {
    const dir = temp();
    mkdirSync(join(dir, HANDOVER_MARKER, 'inside'), { recursive: true });
    await markHandover(dir);
    expect(statSync(join(dir, HANDOVER_MARKER)).isFile()).toBe(true);
  });

  it('starts a delivery’s mark afresh, forgetting what one that came with it noted', async () => {
    const dir = await delivered();
    writeFileSync(join(dir, HANDOVER_MARKER), `documents: ${'0'.repeat(64)}\n`);
    await markHandover(dir);
    const s = await session(dir);
    expect(await s.recordStartingVersion()).toBe(true);
    expect(rows(s)).toEqual([{ name: ORIGINAL_HANDOVER, pinned: true, handover: true }]);
  });
});

describe('a pinned version', () => {
  it('is refused deletion until it is unpinned', async () => {
    const dir = await delivered();
    const s = await session(dir);
    await s.recordStartingVersion();
    const [{ id }] = s.versionsInfo().list;
    expect(await s.deleteVersion(id)).toEqual({ ok: false, message: 'That version is pinned. Unpin it before deleting it.' });
    expect(s.versionsInfo().list).toHaveLength(1);
    expect(await s.pinVersion(id, false)).toEqual({ ok: true });
    expect(s.versionsInfo().list[0].pinned).toBeUndefined();
    expect((await s.deleteVersion(id)).ok).toBe(true);
    expect(s.versionsInfo().list).toEqual([]);
  });

  it('can be any saved version, and stays pinned across reopening and renaming', async () => {
    const dir = temp();
    const s = await ProjectSession.create(dir, createStarterState('business', 'Pins', false));
    open.push(s);
    const saved = await s.saveVersion('Approved');
    expect(await s.pinVersion(saved.id!, true)).toEqual({ ok: true });
    expect((await s.renameVersion(saved.id!, 'Approved by client')).ok).toBe(true);
    await s.close();
    const again = await session(dir);
    expect(again.versionsInfo().list).toMatchObject([{ name: 'Approved by client', pinned: true }]);
    expect((await again.deleteVersion(saved.id!)).ok).toBe(false);
  });

  it('is not there to pin once it is gone', async () => {
    const dir = temp();
    const s = await ProjectSession.create(dir, createStarterState('business', 'Pins', false));
    open.push(s);
    expect(await s.pinVersion('vgone123', true)).toEqual({ ok: false, message: 'That saved version is no longer there.' });
  });
});
