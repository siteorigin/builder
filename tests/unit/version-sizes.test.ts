/**
 * What the saved versions take on disk is measured off the opening's path (#4398): loading reads versions.json alone,
 * and the stored objects' sizes are measured afterwards, a few at a time, by whoever asks first. Collection, saving and
 * the list never wait for it.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  promises as fsp,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { VersionStore, VERSIONS_UNREADABLE, type SavedVersion } from '../../src/main/project/versions';
import { repositoryBytes } from '../../src/main/project/versions-git';

const dirs: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

const project = () => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'so-version-sizes-')));
  dirs.push(d);
  return d;
};
const storeOf = (dir: string) => new VersionStore(join(dir, '.siteorigin', 'versions'), dir);
const objectsDir = (dir: string) => join(dir, '.siteorigin', 'versions', 'objects');
const isObject = (p: unknown) => typeof p === 'string' && p.includes(`${sep}versions${sep}objects${sep}`);

let ids = 0;
/** A version holding one page document per text, each its own object. */
async function saveVersion(store: VersionStore, name: string, texts: string[]): Promise<SavedVersion> {
  const docs: Record<string, string> = {};
  for (const [i, text] of texts.entries()) docs[`siteorigin/pages/p${i}.json`] = await store.putText(text);
  return store.add({
    id: `vtest${String(++ids).padStart(4, '0')}`,
    name,
    time: new Date(Date.UTC(2026, 0, 1, 0, 0, ids)).toISOString(),
    revision: ids,
    schemaVersion: 1,
    docs,
    media: {}
  });
}

/** Hold every stat of a stored object until `release`, counting how many are under way at once. */
function holdObjectStats() {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const state = { holding: true, inFlight: 0, most: 0, held: 0 };
  const real = fsp.stat.bind(fsp);
  vi.spyOn(fsp, 'stat').mockImplementation((async (path: Parameters<typeof fsp.stat>[0], opts?: Parameters<typeof fsp.stat>[1]) => {
    if (!isObject(path) || !state.holding) return real(path, opts as never);
    state.inFlight++;
    state.held++;
    state.most = Math.max(state.most, state.inFlight);
    try {
      await gate;
      return await real(path, opts as never);
    } finally {
      state.inFlight--;
    }
  }) as typeof fsp.stat);
  return { state, release };
}

const tick = () => new Promise((r) => setTimeout(r, 5));

describe('measuring what saved versions take (#4398)', () => {
  it('opens with the list alone, and has every size once they are measured', async () => {
    const dir = project();
    const saving = storeOf(dir);
    const a = await saveVersion(saving, 'First', ['one'.repeat(10), 'shared'.repeat(30)]);
    const b = await saveVersion(saving, 'Second', ['two'.repeat(20), 'shared'.repeat(30)]);
    const shown = { total: saving.totalBytes(), a: saving.exclusiveBytes(a), b: saving.exclusiveBytes(b) };
    expect(shown).toEqual({ total: 30 + 60 + 180, a: 30, b: 60 });

    const stat = vi.spyOn(fsp, 'stat');
    const store = storeOf(dir);
    await store.load();
    // The list is read whole and checked; no stored object is looked at.
    expect(store.problem).toBeNull();
    expect(store.versions.map((v) => v.name)).toEqual(['First', 'Second']);
    expect(stat.mock.calls.filter(([p]) => isObject(p))).toEqual([]);
    expect(store.sizesKnown).toBe(false);
    expect(store.totalBytes()).toBe(0);

    const changed = store.sizesChanged;
    expect(await store.measureSizes()).toBe(true);
    expect(store.sizesKnown).toBe(true);
    expect(store.sizesChanged).not.toBe(changed);
    const [x, y] = store.versions;
    expect({ total: store.totalBytes(), a: store.exclusiveBytes(x), b: store.exclusiveBytes(y) }).toEqual(shown);
    // Measured once per load: asking again looks at nothing.
    const calls = stat.mock.calls.length;
    expect(await store.measureSizes()).toBe(true);
    expect(stat.mock.calls.length).toBe(calls);
  });

  it('looks at a few objects at a time, never one by one nor all at once', async () => {
    const dir = project();
    const saving = storeOf(dir);
    await saveVersion(
      saving,
      'Many',
      Array.from({ length: 40 }, (_, i) => `page ${i}`)
    );
    const store = storeOf(dir);
    await store.load();
    const { state, release } = holdObjectStats();
    const measuring = store.measureSizes();
    for (let i = 0; i < 50 && state.inFlight < 16; i++) await tick();
    expect(state.inFlight).toBe(16);
    release();
    expect(await measuring).toBe(true);
    expect(state.held).toBe(40);
    expect(state.most).toBe(16);
    expect(store.totalBytes()).toBe(saving.totalBytes());
  });

  it('keeps nothing of a measurement told to stop, or begun before the list was loaded again', async () => {
    const dir = project();
    const saving = storeOf(dir);
    await saveVersion(
      saving,
      'First',
      Array.from({ length: 40 }, (_, i) => `page ${i}`)
    );
    const store = storeOf(dir);
    await store.load();

    let stop = false;
    const held = holdObjectStats();
    const stopped = store.measureSizes(() => stop);
    for (let i = 0; i < 50 && held.state.inFlight < 16; i++) await tick();
    stop = true;
    held.release();
    expect(await stopped).toBe(false);
    // Told to stop, it looks at no more objects than it had already asked about.
    expect(held.state.held).toBe(16);
    expect(store.sizesKnown).toBe(false);
    expect(store.totalBytes()).toBe(0);
    vi.restoreAllMocks();

    // Asked again, it measures afresh.
    expect(await store.measureSizes()).toBe(true);
    expect(store.totalBytes()).toBe(saving.totalBytes());

    // A load meanwhile: what the measurement read is of the list before.
    await store.load();
    const again = holdObjectStats();
    const before = store.measureSizes();
    await tick();
    await store.load();
    again.release();
    expect(await before).toBe(false);
    expect(store.sizesKnown).toBe(false);
    again.state.holding = false;
    expect(await store.measureSizes()).toBe(true);
    expect(store.totalBytes()).toBe(saving.totalBytes());
  });

  it('collects only what no version names while the sizes are measured, and counts nothing collected', async () => {
    const dir = project();
    const saving = storeOf(dir);
    const kept = await saveVersion(saving, 'Kept', ['kept one', 'kept two']);
    const orphan = await saving.putText('left by a save that stopped part way');
    const store = storeOf(dir);
    await store.load();
    const { state, release } = holdObjectStats();
    const measuring = store.measureSizes();
    for (let i = 0; i < 50 && state.inFlight < 3; i++) await tick();
    expect(state.inFlight).toBe(3);
    // Collection while the measurement waits on its stats: what the list names stays, the rest goes.
    state.holding = false;
    expect(await store.collect()).toBe('left by a save that stopped part way'.length);
    expect(readdirSync(objectsDir(dir)).sort()).toEqual([...new Set(Object.values(kept.docs))].sort());
    release();
    expect(await measuring).toBe(true);
    expect(store.totalBytes()).toBe(saving.exclusiveBytes(kept));
    // The collected object is not taken for stored: saving its bytes again writes it again.
    expect(await store.putText('left by a save that stopped part way')).toBe(orphan);
    expect(existsSync(join(objectsDir(dir), orphan))).toBe(true);
  });

  it('reuses an object already stored before its size is measured, rather than writing it again', async () => {
    const dir = project();
    const saving = storeOf(dir);
    const first = await saveVersion(saving, 'First', ['the same page']);
    const [h] = Object.values(first.docs);
    const path = join(objectsDir(dir), h);
    const past = new Date('2020-01-01T00:00:00Z');
    utimesSync(path, past, past);
    const store = storeOf(dir);
    await store.load();
    expect(await store.putText('the same page')).toBe(h);
    expect(statSync(path).mtimeMs).toBe(past.getTime());
    // Checked, so its size is known already, as is the one written: neither waits for the measurement.
    await saveVersion(store, 'Second', ['the same page', 'another page']);
    expect(store.sizesKnown).toBe(false);
    expect(store.totalBytes()).toBe('the same page'.length + 'another page'.length);
    expect(await store.measureSizes()).toBe(true);
    expect(store.totalBytes()).toBe('the same page'.length + 'another page'.length);
  });

  it('counts nothing and collects nothing while the list cannot be read', async () => {
    const dir = project();
    const saving = storeOf(dir);
    await saveVersion(saving, 'First', ['one']);
    await saving.putText('named by nothing');
    writeFileSync(join(dir, '.siteorigin', 'versions', 'versions.json'), '{ not json');
    const store = storeOf(dir);
    await store.load();
    expect(store.problem).toBe(VERSIONS_UNREADABLE);
    expect(store.versions).toEqual([]);
    expect(await store.measureSizes()).toBe(true);
    expect(store.totalBytes()).toBe(0);
    expect(await store.collect()).toBe(0);
    expect(readdirSync(objectsDir(dir))).toHaveLength(2);
  });

  it('keeps the sizes it has when only the list is read again after a write of it failed', async () => {
    const dir = project();
    const store = storeOf(dir);
    await store.load();
    await saveVersion(store, 'First', ['one', 'two']);
    expect(await store.measureSizes()).toBe(true);
    const total = store.totalBytes();
    // A list that can't be written: the store reads back what is on disk, and its sizes still stand.
    const real = fsp.rename.bind(fsp);
    vi.spyOn(fsp, 'rename').mockImplementation((async (from: Parameters<typeof fsp.rename>[0], to: Parameters<typeof fsp.rename>[1]) => {
      if (String(to).endsWith('versions.json')) throw Object.assign(new Error('EIO'), { code: 'EIO' });
      return real(from, to);
    }) as typeof fsp.rename);
    await expect(store.publish([...store.versions].slice(1))).rejects.toThrow();
    vi.restoreAllMocks();
    expect(store.versions.map((v) => v.name)).toEqual(['First']);
    expect(store.sizesKnown).toBe(true);
    expect(store.totalBytes()).toBe(total);
    // What was checked before is checked again, as after a reload: an object damaged in place, size and all, is
    // written again rather than reused.
    const [h] = Object.values(store.versions[0].docs);
    writeFileSync(join(objectsDir(dir), h), 'xyz');
    expect(await store.putText('one')).toBe(h);
    expect(readFileSync(join(objectsDir(dir), h), 'utf8')).toBe('one');
  });

  it('looks no further into the versions repository once told to stop', async () => {
    const dir = project();
    const git = join(dir, '.siteorigin', 'versions.git');
    for (const sub of ['objects/aa', 'objects/bb', 'refs/heads']) mkdirSync(join(git, sub), { recursive: true });
    for (const f of ['HEAD', 'objects/aa/one', 'objects/bb/two', 'refs/heads/versions']) writeFileSync(join(git, f), 'x'.repeat(10));
    expect(await repositoryBytes(dir)).toBe(40);
    // Wanted as it starts, and not after: nothing in the repository is counted.
    let asked = 0;
    expect(await repositoryBytes(dir, () => asked++ > 0)).toBe(0);
    expect(asked).toBeGreaterThan(1);
  });
});
