/**
 * Project storage (issue #253): what current media and files kept for Undo take, and an explicit reclaim that
 * trims history from its ends only, so every step that stays still undoes and redoes, before deleting the files
 * only the dropped steps could bring back.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  promises as fsp,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { basename, join } from 'node:path';
import { createStarterState } from '@catalogue/starters';
import type { StorageInfo } from '@shared/api';
import type { AssetRecord } from '@shared/types';
import { ProjectSession } from '../../src/main/project/session';
import { describeTrim, formatBytes, freeingNote, storageBreakdown, unusedImagesNote } from '../../src/renderer/src/lib/storage';

const dirs: string[] = [];
const open: ProjectSession[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const s of open.splice(0)) await s.close().catch(() => undefined);
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

async function make() {
  const dir = mkdtempSync(join(tmpdir(), 'so-storage-'));
  dirs.push(dir);
  const s = await ProjectSession.create(dir, createStarterState('business', 'Storage', false));
  open.push(s);
  return { dir, s };
}
async function reopen(dir: string) {
  const s = await ProjectSession.open(dir, 'test');
  open.push(s);
  return s;
}

const ASSETS = 'static/assets';
const has = (dir: string, f: string) => existsSync(join(dir, ASSETS, f));
const blobBytes = (dir: string) =>
  readdirSync(join(dir, '.siteorigin/history/blobs'))
    .filter((f) => f.endsWith('.json'))
    .reduce((n, f) => n + statSync(join(dir, '.siteorigin/history/blobs', f)).size, 0);
/** The bytes of the texts only the record of the documents as saved names (#6376), and no step of History. */
const savedOnlyBytes = (dir: string) => {
  const history = readFileSync(join(dir, '.siteorigin/history/history.json'), 'utf8');
  const saved = JSON.parse(readFileSync(join(dir, '.siteorigin/saved-documents.json'), 'utf8')) as { docs: Record<string, string> };
  return [...new Set(Object.values(saved.docs))]
    .filter((h) => !history.includes(h))
    .reduce((n, h) => n + statSync(join(dir, '.siteorigin/history/blobs', `${h}.json`)).size, 0);
};

/** An image as the importer leaves it: an original and two responsive copies, `bytes` each. */
function image(dir: string, slug: string, hash: string, bytes = 1000): { asset: AssetRecord; files: string[] } {
  mkdirSync(join(dir, ASSETS), { recursive: true });
  const files = [`${slug}-${hash}.png`, `${slug}-${hash}-480w.png`, `${slug}-${hash}-960w.png`];
  for (const f of files) writeFileSync(join(dir, ASSETS, f), Buffer.alloc(bytes, 1));
  const asset: AssetRecord = {
    id: `a_${slug}`,
    name: slug,
    file: `${ASSETS}/${files[0]}`,
    mime: 'image/png',
    bytes,
    hash,
    kind: 'image',
    createdAt: new Date().toISOString(),
    variants: [
      { width: 480, file: `${ASSETS}/${files[1]}` },
      { width: 960, file: `${ASSETS}/${files[2]}` }
    ]
  };
  return { asset, files };
}

/**
 * A document, video or recording as the importer leaves it: one file named by the first eight characters of the
 * SHA-256 of its bytes. `named` gives it another name instead, as an author's own file has (`rates-20240131.pdf`).
 */
function whole(
  dir: string,
  slug: string,
  ext: string,
  kind: 'document' | 'video' | 'audio',
  mime: string,
  bytes = 1000,
  named?: string
): { asset: AssetRecord; file: string } {
  mkdirSync(join(dir, ASSETS), { recursive: true });
  const content = Buffer.alloc(bytes, slug);
  const hash = createHash('sha256').update(content).digest('hex');
  const file = named ?? `${slug}-${hash.slice(0, 8)}.${ext}`;
  writeFileSync(join(dir, ASSETS, file), content);
  return {
    asset: { id: `a_${slug}`, name: slug, file: `${ASSETS}/${file}`, mime, bytes, hash, kind, createdAt: new Date().toISOString() },
    file
  };
}

async function ok(p: Promise<{ ok: boolean; error?: { message: string } }>) {
  const r = await p;
  expect(r.error?.message).toBeUndefined();
  expect(r.ok).toBe(true);
}

const site = (s: ProjectSession, patch: { name?: string; description?: string }, label: string) =>
  ok(s.apply({ operations: [{ type: 'site.update', ...patch }] }, { label }));
const add = (s: ProjectSession, assets: AssetRecord[], label: string) =>
  ok(s.apply({ operations: assets.map((asset) => ({ type: 'asset.add' as const, asset })) }, { label }));
const remove = (s: ProjectSession, assets: AssetRecord[], label: string) =>
  ok(s.apply({ operations: assets.map((a) => ({ type: 'asset.remove' as const, assetId: a.id })) }, { label }));
const labels = (s: ProjectSession) => s.historyInfo().entries.map((e) => e.label);
const write = (dir: string, rel: string, content: string | Buffer) => {
  mkdirSync(join(dir, rel, '..'), { recursive: true });
  writeFileSync(join(dir, rel), content);
};

describe('project storage', () => {
  it('frees all sizes of an image after reopening a new site before its first edit', async () => {
    const { dir, s } = await make();
    await s.close();
    const again = await reopen(dir);
    expect(labels(again)).toEqual([]);
    const { asset, files } = image(dir, 'photo', '1a2b3c4d');
    await add(again, [asset], 'Import image');
    await remove(again, [asset], 'Remove image');
    const plan = (await again.storageInfo()).reclaim!;
    expect(await again.reclaimStorage(plan.key)).toMatchObject({ ok: true, freed: plan.historyBytes + 3000 });
    for (const file of files) expect(has(dir, file)).toBe(false);
  });

  it('counts removed images as kept for Undo, across a reopen, and as media again once undone', async () => {
    const { dir, s } = await make();
    // Count History on its own before a sweep also stores the documents as saved in the same folder.
    s.sweepDelayMs = 60_000;
    const { asset } = image(dir, 'photo', '1a2b3c4d');
    await add(s, [asset], 'Import image');
    let info = await s.storageInfo();
    expect(info.media).toEqual({ files: 3, bytes: 3000 });
    expect(info.kept).toEqual({ files: 0, bytes: 0 });
    expect(info.reclaim).toBeNull();

    await remove(s, [asset], 'Remove image');
    info = await s.storageInfo();
    expect(info.media).toEqual({ files: 0, bytes: 0 });
    expect(info.kept).toEqual({ files: 3, bytes: 3000 });
    // Each stored version counts once, however many steps share it.
    expect(info.history).toEqual({ steps: 2, bytes: blobBytes(dir) });
    expect(info.reclaim).toMatchObject({
      files: { files: 3, bytes: 3000 },
      historyBytes: blobBytes(dir),
      undo: ['Import image', 'Remove image'],
      redo: [],
      keptUndo: 0,
      keptRedo: 0
    });
    expect(info.blocked).toBeUndefined();

    // The same after closing and reopening: history still holds them.
    await s.close();
    const again = await reopen(dir);
    expect((await again.storageInfo()).kept).toEqual({ files: 3, bytes: 3000 });
    await ok(again.undo());
    info = await again.storageInfo();
    expect(info.media).toEqual({ files: 3, bytes: 3000 });
    expect(info.kept).toEqual({ files: 0, bytes: 0 });
    // Steps that can be redone count too.
    expect(info.history.steps).toBe(2);
  });

  it('frees the space by dropping only the oldest steps, so later steps still undo and current images keep every size', async () => {
    const { dir, s } = await make();
    const kept = image(dir, 'logo', 'aaaabbbb', 10);
    const gone = image(dir, 'photo', '1a2b3c4d', 2000);
    writeFileSync(join(dir, ASSETS, 'hand-placed.png'), 'png');
    await site(s, { name: 'Before' }, 'Rename site');
    await add(s, [kept.asset, gone.asset], 'Import 2 images');
    await remove(s, [gone.asset], 'Remove photo');
    await site(s, { name: 'Later' }, 'Later edit');
    await site(s, { name: 'Latest' }, 'Latest edit');

    const info = await s.storageInfo();
    expect(info.media).toEqual({ files: 3, bytes: 30 });
    expect(info.kept).toEqual({ files: 3, bytes: 6000 });
    const plan = info.reclaim!;
    expect(plan.undo).toEqual(['Rename site', 'Import 2 images', 'Remove photo']);
    expect(plan.keptUndo).toBe(2);
    expect(plan.historyBytes).toBeGreaterThan(0);

    // The files are minutes old: an explicit reclaim does not wait out the sweep's grace period for them.
    const r = await s.reclaimStorage(plan.key);
    expect(r).toMatchObject({ ok: true });
    expect(r.freed).toBe(6000 + plan.historyBytes);
    for (const f of gone.files) expect(has(dir, f)).toBe(false);
    for (const f of kept.files) expect(has(dir, f)).toBe(true);
    expect(has(dir, 'hand-placed.png')).toBe(true);
    expect(labels(s)).toEqual(['Later edit', 'Latest edit']);
    expect(Object.keys(s.state.assets.assets)).toEqual([kept.asset.id]);

    const after = await s.storageInfo();
    expect(after.kept).toEqual({ files: 0, bytes: 0 });
    expect(after.reclaim).toBeNull();
    // The versions only the dropped steps used are gone from disk too: beside History's, only the documents' as saved.
    expect(blobBytes(dir) - savedOnlyBytes(dir)).toBe(after.history.bytes);
    // The shorter history is what the project reopens with, and every step that stayed still undoes and redoes.
    await s.close();
    const again = await reopen(dir);
    expect(labels(again)).toEqual(['Later edit', 'Latest edit']);
    await ok(again.undo());
    await ok(again.undo());
    expect(again.state.site.name).toBe('Before');
    expect(again.historyInfo().canUndo).toBe(false);
    await ok(again.redo());
    await ok(again.redo());
    expect(again.state.site.name).toBe('Latest');
  });

  it('lists every part of what Free offers as a row of the footer breakdown, whose total is the rows added up (issue 4222)', async () => {
    const { dir, s } = await make();
    // Measure both sides of the first sweep explicitly, even when these edits take more than a second.
    s.sweepDelayMs = 60_000;
    const kept = image(dir, 'logo', 'aaaabbbb', 10);
    const gone = image(dir, 'photo', '1a2b3c4d', 2000);
    await site(s, { name: 'Before' }, 'Rename site');
    await add(s, [kept.asset, gone.asset], 'Import 2 images');
    await remove(s, [gone.asset], 'Remove photo');
    await site(s, { name: 'Later' }, 'Later edit');

    const info = await s.storageInfo();
    const plan = info.reclaim!;
    // The edit after the removal stays, with the history it needs.
    expect(plan.keptUndo).toBe(1);
    // Freeing trims Undo history as well as deleting the removed files: the button offers both.
    expect(plan.files.bytes).toBe(6000);
    expect(plan.historyBytes).toBeGreaterThan(0);
    const { rows, total } = storageBreakdown(info);
    const row = (label: string) => rows.find((r) => r.label === label);
    expect(rows.map((r) => r.label)).toEqual(['In Assets', 'Kept for Undo', 'Undo history']);
    expect(row('Kept for Undo')).toEqual({ label: 'Kept for Undo', count: '3 files', bytes: 6000 });
    expect(row('Undo history')).toEqual({ label: 'Undo history', count: '4 steps', bytes: info.history.bytes });
    expect(info.history.bytes).toBe(blobBytes(dir));
    // Each part of the amount on Free is within the row that holds it; the step that stays keeps some of history.
    expect(plan.files.bytes).toBeLessThanOrEqual(row('Kept for Undo')!.bytes);
    expect(plan.historyBytes).toBeLessThan(row('Undo history')!.bytes);
    // So the note under the rows names how much Free takes from each, adding up to the amount on Free.
    expect(freeingNote(plan)).toBe(
      `Freeing ${formatBytes(6000 + plan.historyBytes)} deletes 6 KB of files kept for Undo and trims ${formatBytes(plan.historyBytes)} of Undo history.`
    );
    // The total is what the rows add up to, Undo history included.
    expect(total).toBe(rows.reduce((n, r) => n + r.bytes, 0));
    expect(total).toBe(info.media.bytes + info.kept.bytes + info.history.bytes + info.versions.bytes);

    await s.collectGarbage();
    const saved = savedOnlyBytes(dir);
    expect(saved).toBeGreaterThan(0);
    expect(blobBytes(dir)).toBe(info.history.bytes + saved);
    expect((await s.storageInfo()).history).toEqual(info.history);
  });

  it('drops the redo steps that would bring a removed image back, keeping the nearer ones', async () => {
    const { dir, s } = await make();
    const { asset, files } = image(dir, 'photo', '1a2b3c4d');
    await site(s, { name: 'First' }, 'Rename site');
    await site(s, { name: 'Second' }, 'Rename again');
    await add(s, [asset], 'Import image');
    await site(s, { name: 'Fourth' }, 'Rename last');
    for (let i = 0; i < 3; i++) await ok(s.undo());
    const plan = (await s.storageInfo()).reclaim!;
    expect(plan).toMatchObject({ undo: [], redo: ['Import image', 'Rename last'], keptUndo: 1, keptRedo: 1 });
    expect((await s.reclaimStorage(plan.key)).ok).toBe(true);
    for (const f of files) expect(has(dir, f)).toBe(false);
    expect(labels(s)).toEqual(['Rename site', 'Rename again']);
    await ok(s.redo());
    expect(s.state.site.name).toBe('Second');
    expect(s.historyInfo().canRedo).toBe(false);
    await ok(s.undo());
    await ok(s.undo());
    expect(s.state.site.name).toBe('Storage');
  });

  it('remembers whether each AI step it drops was applied or undone, so its chat turn still says (issue 276)', async () => {
    const ai = async (s: ProjectSession, runId: string, name: string) => {
      expect(await s.beginRun(runId)).toBeNull();
      await ok(s.apply({ operations: [{ type: 'site.update', name }] }, { label: 'AI', source: 'ai', runId, history: false }));
      expect(await s.completeRun(`AI: ${name}`)).toBe(true);
    };
    const { dir, s } = await make();
    const { asset } = image(dir, 'photo', '1a2b3c4d');
    await ai(s, 'run_before', 'Before');
    await add(s, [asset], 'Import image');
    await remove(s, [asset], 'Remove image');
    await site(s, { name: 'Middle' }, 'Rename site');
    await add(s, [asset], 'Import image again');
    await ai(s, 'run_after', 'After');
    await ok(s.undo());
    await ok(s.undo());
    const plan = (await s.storageInfo()).reclaim!;
    expect(plan).toMatchObject({ undo: ['AI: Before', 'Import image', 'Remove image'], redo: ['Import image again', 'AI: After'] });
    expect((await s.reclaimStorage(plan.key)).ok).toBe(true);
    expect(labels(s)).toEqual(['Rename site']);
    expect(s.historyInfo().droppedRuns).toEqual({ run_before: 'applied', run_after: 'undone' });
    await s.close();
    const again = await reopen(dir);
    expect(again.historyInfo().droppedRuns).toEqual({ run_before: 'applied', run_after: 'undone' });
    expect(labels(again)).toEqual(['Rename site']);
    await ok(again.undo());
    expect(again.state.site.name).toBe('Before');
  });

  it('keeps every size of an image the project still names in any file, and drops a later step whose undo would name a deleted one', async () => {
    const { dir, s } = await make();
    const styled = image(dir, 'photo', '1a2b3c4d');
    const built = image(dir, 'third', 'eeeeffff');
    const aliased = image(dir, 'hero', '99990000');
    const gone = image(dir, 'other', 'ccccdddd');
    await add(s, [styled.asset, built.asset, aliased.asset, gone.asset], 'Import 4 images');
    await remove(s, [styled.asset, built.asset, aliased.asset, gone.asset], 'Remove 4 images');
    // Build configuration at the project's top level names one by an alias; a style sheet in a public folder named
    // build (only the top-level build output is left out) names another's copy.
    write(dir, 'vite.config.ts', `export default { resolve: { alias: { hero: '/static/assets/${aliased.files[0]}' } } };\n`);
    // A hand-written style sheet uses one small copy by its address; a caption file of a kind no list of text
    // extensions would name builds the other's address from its parts.
    write(dir, 'static/build/extra.css', `.hero { background: url(/assets/${styled.files[1]}); }\n`);
    write(dir, 'src/lib/captions.vtt', `WEBVTT\n\n00:00.000 --> 00:01.000\n<img src="/assets/third-' + 'eeeeffff' + '.png">\n`);
    // A document named a copy of the third image for a while: undoing the second edit would bring that mention back.
    await site(s, { description: `See /assets/${gone.files[2]}` }, 'Describe with image');
    await site(s, { description: 'Plain' }, 'Describe plainly');
    await site(s, { name: 'Unrelated' }, 'Unrelated edit');

    const info = await s.storageInfo();
    expect(info.media.files).toBe(9);
    expect(info.kept.files).toBe(3);
    const plan = info.reclaim!;
    expect(plan.undo).toEqual(['Import 4 images', 'Remove 4 images', 'Describe with image', 'Describe plainly']);
    expect(plan.keptUndo).toBe(1);
    expect((await s.reclaimStorage(plan.key)).ok).toBe(true);
    for (const f of [...styled.files, ...built.files, ...aliased.files]) expect(has(dir, f)).toBe(true);
    for (const f of gone.files) expect(has(dir, f)).toBe(false);
    expect(labels(s)).toEqual(['Unrelated edit']);
    await ok(s.undo());
    expect(s.state.site.description).toBe('Plain');
  });

  it('finds a name in a large file even where it spans two reads', async () => {
    const { dir, s } = await make();
    const { asset, files } = image(dir, 'photo', '1a2b3c4d');
    await add(s, [asset], 'Import image');
    await remove(s, [asset], 'Remove image');
    // Just over one read's worth of data, with the image's hash split across the first one-megabyte read.
    const big = Buffer.alloc(1024 * 1024 + 4096, 0x20);
    big.write('1a2b3c4d', 1024 * 1024 - 7, 'latin1');
    write(dir, 'static/data/archive.json', big);
    const info = await s.storageInfo();
    expect(info.media).toEqual({ files: 3, bytes: 3000 });
    expect(info.reclaim).toBeNull();
    for (const f of files) expect(has(dir, f)).toBe(true);
  });

  it('refuses a plan whose steps were replaced since, though the position in history is the same, changing nothing', async () => {
    const { dir, s } = await make();
    const { asset, files } = image(dir, 'photo', '1a2b3c4d');
    await add(s, [asset], 'Import image');
    await remove(s, [asset], 'Remove image');
    const plan = (await s.storageInfo()).reclaim!;
    await ok(s.undo());
    await remove(s, [asset], 'Remove image');
    const ids = s.historyInfo().entries.map((e) => e.id);
    const r = await s.reclaimStorage(plan.key);
    expect(r.ok).toBe(false);
    expect(r.message).toMatch(/changed/);
    for (const f of files) expect(has(dir, f)).toBe(true);
    expect(s.historyInfo().entries.map((e) => e.id)).toEqual(ids);
    expect((await s.reclaimStorage('nonsense')).ok).toBe(false);
    // The plan for the project as it is now goes ahead.
    expect((await s.reclaimStorage((await s.storageInfo()).reclaim!.key)).ok).toBe(true);
  });

  it('keeps a file another app names while the reclaim is under way, though its steps go', async () => {
    const { dir, s } = await make();
    const { asset, files } = image(dir, 'photo', '1a2b3c4d');
    await add(s, [asset], 'Import image');
    await remove(s, [asset], 'Remove image');
    write(dir, 'static/late.css', '.a { color: red; }\n');
    const { key } = (await s.storageInfo()).reclaim!;
    // Edited after the plan was checked and the history trimmed, before anything is deleted.
    s.once('history', () => write(dir, 'static/late.css', `.a { background: url(/assets/${files[0]}); }\n`));
    expect((await s.reclaimStorage(key)).ok).toBe(true);
    expect(labels(s)).toEqual([]);
    for (const f of files) expect(has(dir, f)).toBe(true);
    expect((await s.storageInfo()).media.files).toBe(3);
  });

  it('never deletes through a static/assets folder swapped for a link while the reclaim is under way', async () => {
    const { dir, s } = await make();
    const { asset, files } = image(dir, 'photo', '1a2b3c4d');
    await add(s, [asset], 'Import image');
    await remove(s, [asset], 'Remove image');
    const { key } = (await s.storageInfo()).reclaim!;
    const elsewhere = mkdtempSync(join(tmpdir(), 'so-elsewhere-'));
    dirs.push(elsewhere);
    s.once('history', () => {
      renameSync(join(dir, ASSETS), join(elsewhere, 'assets'));
      symlinkSync(join(elsewhere, 'assets'), join(dir, ASSETS));
    });
    expect((await s.reclaimStorage(key)).ok).toBe(true);
    for (const f of files) expect(existsSync(join(elsewhere, 'assets', f))).toBe(true);
  });

  it('refuses while an AI run is open or an import is in progress', async () => {
    const { dir, s } = await make();
    const { asset, files } = image(dir, 'photo', '1a2b3c4d');
    await add(s, [asset], 'Import image');
    await remove(s, [asset], 'Remove image');
    const { key } = (await s.storageInfo()).reclaim!;

    expect(await s.beginRun('run_a')).toBeNull();
    expect((await s.storageInfo()).blocked).toMatch(/AI/);
    expect((await s.reclaimStorage(key)).ok).toBe(false);
    await s.abortRun();

    let finish!: () => void;
    const importing = s.withImport(() => new Promise<void>((r) => (finish = r)));
    const r = await s.reclaimStorage(key);
    expect(r.ok).toBe(false);
    expect(r.message).toMatch(/being added/);
    finish();
    await importing;
    for (const f of files) expect(has(dir, f)).toBe(true);
    expect((await s.reclaimStorage(key)).ok).toBe(true);
  });

  it('holds an import back until a reclaim has deleted every file', async () => {
    const { dir, s } = await make();
    const { asset, files } = image(dir, 'photo', '1a2b3c4d');
    await add(s, [asset], 'Import image');
    await remove(s, [asset], 'Remove image');
    const { key } = (await s.storageInfo()).reclaim!;
    const rm = fsp.rm;
    const order: string[] = [];
    let reached!: () => void;
    const deleting = new Promise<void>((r) => (reached = r));
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    vi.spyOn(fsp, 'rm').mockImplementation(async (...args: Parameters<typeof fsp.rm>) => {
      const p = String(args[0]);
      if (p.startsWith(join(dir, ASSETS))) {
        order.push(basename(p));
        if (order.length === 1) {
          reached();
          await held;
        }
      }
      return rm(...args);
    });
    const reclaim = s.reclaimStorage(key);
    await deleting;
    const importing = s.withImport(async () => void order.push('import'));
    await new Promise((r) => setTimeout(r, 20));
    release();
    expect((await reclaim).ok).toBe(true);
    await importing;
    // Every file went before the import ran.
    expect(order.slice(0, -1).sort()).toEqual([...files].sort());
    expect(order.at(-1)).toBe('import');
  });

  it('keeps an image a style sheet names, and one still in its grace period, when a sweep finds no record or history for them', async () => {
    const { dir, s } = await make();
    const named = image(dir, 'photo', '1a2b3c4d');
    const unnamed = image(dir, 'other', 'ccccdddd');
    const fresh = image(dir, 'fresh', 'eeeeffff');
    await add(s, [named.asset, unnamed.asset, fresh.asset], 'Import 3 images');
    await remove(s, [named.asset, unnamed.asset, fresh.asset], 'Remove 3 images');
    await site(s, { name: 'Later' }, 'Later edit');
    write(dir, 'static/extra.css', `.a { background: url(/assets/${named.files[2]}); }\n`);
    const old = new Date(Date.now() - 60 * 60_000);
    for (const f of [...named.files, ...unnamed.files]) utimesSync(join(dir, ASSETS, f), old, old);
    s.historyByteLimit = 1;
    await s.collectGarbage();
    expect(labels(s)).toEqual(['Later edit']);
    for (const f of named.files) expect(has(dir, f)).toBe(true);
    for (const f of unnamed.files) expect(has(dir, f)).toBe(false);
    for (const f of fresh.files) expect(has(dir, f)).toBe(true);
  });
  it("keeps a cropped image's original, but not the copies of it the crop retired, in Assets, its frees and saved versions (issue 2280)", async () => {
    const { dir, s } = await make();
    const before = image(dir, 'photo', '1a2b3c4d');
    await add(s, [{ ...before.asset, width: 400, height: 200 }], 'Import image');
    write(dir, `${ASSETS}/photo-5e6f7a8b.png`, Buffer.alloc(500, 2));
    await ok(
      s.apply(
        {
          operations: [
            {
              type: 'asset.edit',
              assetId: before.asset.id,
              edit: { rotate: 90 },
              file: `${ASSETS}/photo-5e6f7a8b.png`,
              mime: 'image/png',
              bytes: 500,
              hash: `5e6f7a8b${'0'.repeat(56)}`,
              width: 200,
              height: 400
            }
          ]
        },
        { label: 'Turn photo' }
      )
    );
    expect(s.state.assets.assets[before.asset.id].edit?.source.file).toBe(`${ASSETS}/${before.files[0]}`);
    // Every later version of the asset document still names the original as the picture's source.
    await ok(
      s.apply({ operations: [{ type: 'asset.update', assetId: before.asset.id, name: 'Turned photo' }] }, { label: 'Rename photo' })
    );
    await site(s, { name: 'Later' }, 'Later edit');

    // The original stays the library's, for Restore original; its old copies only Undo can bring back.
    const info = await s.storageInfo();
    expect(info.media).toEqual({ files: 2, bytes: 1500 });
    expect(info.kept).toEqual({ files: 2, bytes: 2000 });
    expect(info.reclaim).toMatchObject({ files: { files: 2, bytes: 2000 }, undo: ['Import image', 'Turn photo'], keptUndo: 2 });

    // A saved version holds the picture shown and its original, never the retired copies.
    await ok(s.saveVersion('Turned'));
    const media = Object.keys(JSON.parse(readFileSync(join(dir, '.siteorigin/versions/versions.json'), 'utf8')).versions[0].media);
    expect(media.sort()).toEqual([`${ASSETS}/${before.files[0]}`, `${ASSETS}/photo-5e6f7a8b.png`]);

    expect(await s.reclaimStorage(info.reclaim!.key)).toMatchObject({ ok: true });
    expect(labels(s)).toEqual(['Rename photo', 'Later edit']);
    expect(has(dir, before.files[0])).toBe(true);
    expect(has(dir, 'photo-5e6f7a8b.png')).toBe(true);
    for (const f of before.files.slice(1)) expect(has(dir, f)).toBe(false);

    // Removed, the turned picture's original is named only as its source by the steps left (the rename and the removal):
    // a sweep keeps it, so undoing the removal brings back an image whose original is still there to restore.
    await remove(s, [before.asset], 'Remove photo');
    await site(s, { name: 'Latest' }, 'Latest edit');
    const old = new Date(Date.now() - 60 * 60_000);
    for (const f of [before.files[0], 'photo-5e6f7a8b.png']) utimesSync(join(dir, ASSETS, f), old, old);
    await s.collectGarbage();
    expect(labels(s)).toEqual(['Rename photo', 'Later edit', 'Remove photo', 'Latest edit']);
    expect(has(dir, before.files[0])).toBe(true);
    expect(has(dir, 'photo-5e6f7a8b.png')).toBe(true);
    expect((await s.storageInfo()).kept).toEqual({ files: 2, bytes: 1500 });
    await ok(s.undo());
    await ok(s.undo());
    expect(s.state.assets.assets[before.asset.id].edit?.source.file).toBe(`${ASSETS}/${before.files[0]}`);
  });

  it("counts and frees removed documents, videos and recordings the importer wrote, never an author's own dated file (issue 2313)", async () => {
    const { dir, s } = await make();
    const pdf = whole(dir, 'brochure', 'pdf', 'document', 'application/pdf', 4000);
    const mp4 = whole(dir, 'tour', 'mp4', 'video', 'video/mp4', 5000);
    const mp3 = whole(dir, 'jingle', 'mp3', 'audio', 'audio/mpeg', 3000);
    // An author's own file the library took as it was, named like an imported one but not by its bytes' hash.
    const own = whole(dir, 'rates', 'pdf', 'document', 'application/pdf', 700, 'rates-20240131.pdf');
    await add(s, [pdf.asset, mp4.asset, mp3.asset, own.asset], 'Import 4 files');
    let info = await s.storageInfo();
    expect(info.media).toEqual({ files: 4, bytes: 12_700 });
    expect(info.kept).toEqual({ files: 0, bytes: 0 });

    await remove(s, [pdf.asset, mp4.asset, mp3.asset, own.asset], 'Remove 4 files');
    await site(s, { name: 'Later' }, 'Later edit');
    info = await s.storageInfo();
    expect(info.media).toEqual({ files: 0, bytes: 0 });
    expect(info.kept).toEqual({ files: 3, bytes: 12_000 });
    expect(info.reclaim).toMatchObject({ files: { files: 3, bytes: 12_000 }, undo: ['Import 4 files', 'Remove 4 files'], keptUndo: 1 });

    const r = await s.reclaimStorage(info.reclaim!.key);
    expect(r).toMatchObject({ ok: true });
    for (const f of [pdf.file, mp4.file, mp3.file]) expect(has(dir, f)).toBe(false);
    expect(has(dir, own.file)).toBe(true);
    expect(labels(s)).toEqual(['Later edit']);
    expect((await s.storageInfo()).kept).toEqual({ files: 0, bytes: 0 });
  });

  it('reads a removed document again once it changes, though its size and modified time are as they were', async () => {
    const { dir, s } = await make();
    s.settleMs = 0;
    const pdf = whole(dir, 'brochure', 'pdf', 'document', 'application/pdf');
    await add(s, [pdf.asset], 'Import document');
    await remove(s, [pdf.asset], 'Remove document');
    await site(s, { name: 'Later' }, 'Later edit');
    const path = join(dir, ASSETS, pdf.file);
    const when = new Date(Math.floor(Date.now() / 1000) * 1000 - 60 * 60_000);
    utimesSync(path, when, when);
    await new Promise((r) => setTimeout(r, 20));
    expect((await s.storageInfo()).kept).toEqual({ files: 1, bytes: 1000 });

    // Rewritten by another app with other bytes of the same length, its modified time put back: the author's now.
    writeFileSync(path, Buffer.alloc(1000, 'other'));
    utimesSync(path, when, when);
    expect(statSync(path).mtimeMs).toBe(when.getTime());
    await new Promise((r) => setTimeout(r, 20));
    const info = await s.storageInfo();
    expect(info.kept).toEqual({ files: 0, bytes: 0 });
    expect(info.reclaim).toBeNull();
    s.historyByteLimit = 1;
    await s.collectGarbage();
    expect(has(dir, pdf.file)).toBe(true);
  });

  it('sweeps a removed document the importer wrote once history lets it go, and leaves one whose bytes no longer match its name, or one a text document names', async () => {
    const { dir, s } = await make();
    const pdf = whole(dir, 'brochure', 'pdf', 'document', 'application/pdf');
    const edited = whole(dir, 'menu', 'pdf', 'document', 'application/pdf');
    const own = whole(dir, 'rates', 'pdf', 'document', 'application/pdf', 700, 'rates-20240131.pdf');
    const listedInCsv = whole(dir, 'terms', 'pdf', 'document', 'application/pdf');
    await add(s, [pdf.asset, edited.asset, own.asset, listedInCsv.asset], 'Import 4 documents');
    await remove(s, [pdf.asset, edited.asset, own.asset, listedInCsv.asset], 'Remove 4 documents');
    // An author's own list of downloads, which the site serves, still links to one of them.
    write(dir, `${ASSETS}/downloads-20240131.csv`, `Terms,/assets/${listedInCsv.file}\n`);
    await site(s, { name: 'Later' }, 'Later edit');
    // Changed by hand since it was imported: it is the author's now, whatever its name says.
    writeFileSync(join(dir, ASSETS, edited.file), 'edited by hand');
    const old = new Date(Date.now() - 60 * 60_000);
    for (const f of [pdf.file, edited.file, own.file, listedInCsv.file]) utimesSync(join(dir, ASSETS, f), old, old);
    s.historyByteLimit = 1;
    await s.collectGarbage();
    expect(labels(s)).toEqual(['Later edit']);
    expect(has(dir, pdf.file)).toBe(false);
    expect(has(dir, edited.file)).toBe(true);
    expect(has(dir, own.file)).toBe(true);
    expect(has(dir, listedInCsv.file)).toBe(true);
    expect(has(dir, 'downloads-20240131.csv')).toBe(true);
  });
});

describe('the Free up space dialog wording', () => {
  const plan = (undo: string[], redo: string[], keptUndo: number, keptRedo: number) => ({
    key: 'k',
    files: { files: 1, bytes: 1 },
    historyBytes: 0,
    undo,
    redo,
    keptUndo,
    keptRedo
  });

  it('names the newest lost undo steps first, counts the rest, and says what stays', () => {
    const t = describeTrim(plan(['Step 1', 'Step 2', 'Step 3', 'Step 4', 'Step 5', 'Step 6'], [], 2, 0));
    expect(t.undo).toEqual({
      lead: 'Undo steps you’ll lose (6):',
      steps: ['Step 6', 'Step 5', 'Step 4', 'Step 3'],
      more: 'and 2 earlier steps',
      after: 'Your 2 latest steps can still be undone.'
    });
    expect(t.redo).toBeNull();
    expect(describeTrim(plan(['Step 1', 'Step 2', 'Step 3', 'Step 4', 'Step 5'], [], 1, 0)).undo).toMatchObject({
      more: 'and 1 earlier step',
      after: 'Your latest step can still be undone.'
    });
  });

  it('says when nothing is left to undo, and which redo steps stay, nearest first', () => {
    const t = describeTrim(plan(['Remove 6 unused images'], ['Import image', 'Rename site'], 0, 1));
    expect(t.undo).toMatchObject({
      lead: 'The Undo step you’ll lose:',
      steps: ['Remove 6 unused images'],
      more: null,
      after: 'Nothing will be left to undo.'
    });
    expect(t.redo).toMatchObject({
      lead: 'Redo steps you’ll lose (2):',
      steps: ['Import image', 'Rename site'],
      after: '1 step before them can still be redone.'
    });
    expect(describeTrim(plan([], ['Import image'], 0, 2)).redo).toMatchObject({
      lead: 'The Redo step you’ll lose:',
      after: '2 steps before it can still be redone.'
    });
  });

  it('says on the Unused filter that removing the images can be undone, before any is removed (issue 4222)', () => {
    expect(unusedImagesNote(7)).toBe('7 images aren’t used anywhere. You can undo removing them.');
    expect(unusedImagesNote(1)).toBe('1 image isn’t used anywhere. You can undo removing it.');
    expect(unusedImagesNote(3, { series: 'Holiday' })).toBe('3 images in Holiday aren’t used anywhere. You can undo removing them.');
    expect(unusedImagesNote(1, { search: true })).toBe('1 unused image matches your search. You can undo removing it.');
    expect(unusedImagesNote(2, { search: true, series: 'Holiday' })).toBe(
      '2 unused images match your search in Holiday. You can undo removing them.'
    );
  });

  it('offers to free only what came after the project opened without its History, as a list back later may need the rest (#6424)', async () => {
    const { dir, s } = await make();
    const early = image(dir, 'early', '1a2b3c4d');
    await add(s, [early.asset], 'Import early');
    await s.collectGarbage();
    await s.close();
    const list = join(dir, '.siteorigin/history/history.json');
    renameSync(list, `${list}.aside`);
    const again = await reopen(dir);
    const late = image(dir, 'late', '5e6f7a8b', 10);
    await add(again, [late.asset], 'Import late');
    await remove(again, [early.asset], 'Remove early');
    await remove(again, [late.asset], 'Remove late');
    const { kept, reclaim } = await again.storageInfo();
    expect(kept).toEqual({ files: 6, bytes: 3030 });
    // Said as it will be: the early image's files are neither counted nor freed, and the steps they need not lose stay.
    expect(reclaim!.files).toEqual({ files: 3, bytes: 30 });
    const r = await again.reclaimStorage(reclaim!.key);
    expect(r).toMatchObject({ ok: true, freed: 30 + reclaim!.historyBytes });
    for (const f of early.files) expect(has(dir, f)).toBe(true);
    for (const f of late.files) expect(has(dir, f)).toBe(false);
  });

  it('keeps everything when what the project held could not be listed as it opened without its History (#6424)', async () => {
    const { dir, s } = await make();
    const early = image(dir, 'early', '1a2b3c4d');
    await add(s, [early.asset], 'Import early');
    await s.collectGarbage();
    await s.close();
    const list = join(dir, '.siteorigin/history/history.json');
    renameSync(list, `${list}.aside`);
    const blobs = readdirSync(join(dir, '.siteorigin/history/blobs'));
    const readdir = fsp.readdir.bind(fsp) as (...a: unknown[]) => Promise<unknown>;
    let failed = 0;
    vi.spyOn(fsp, 'readdir').mockImplementation(((path: unknown, ...rest: unknown[]) => {
      const at = String(path);
      if ((at === join(dir, ASSETS) || at === join(dir, '.siteorigin/history/blobs')) && failed < 2) {
        failed++;
        return Promise.reject(Object.assign(new Error('EIO: i/o error, scandir'), { code: 'EIO' }));
      }
      return readdir(path, ...rest);
    }) as typeof fsp.readdir);
    const again = await reopen(dir);
    expect(failed).toBe(2);
    vi.restoreAllMocks();
    await remove(again, [early.asset], 'Remove early');
    expect((await again.storageInfo()).reclaim).toBeNull();
    await again.collectGarbage();
    expect(readdirSync(join(dir, '.siteorigin/history/blobs'))).toEqual(expect.arrayContaining(blobs));
    for (const f of early.files) expect(has(dir, f)).toBe(true);
  });

  it('never writes a shorter History at an earlier revision than the list it replaces (#6532)', async () => {
    const { dir, s } = await make();
    await site(s, { description: 'One' }, 'One');
    await site(s, { description: 'Two' }, 'Two');
    const list = join(dir, '.siteorigin/history/history.json');
    const recorded = () => JSON.parse(readFileSync(list, 'utf8')).revision as number;
    // A change from outside records its step, then its revision can't be.
    writeFileSync(join(dir, 'siteorigin/site.json'), readFileSync(join(dir, 'siteorigin/site.json'), 'utf8').replace('Two', 'Outside'));
    vi.spyOn(s as unknown as { saveLocalState: () => Promise<void> }, 'saveLocalState').mockRejectedValueOnce(new Error('disk full'));
    await s.reloadFromDisk().catch(() => undefined);
    expect(labels(s).at(-1)).toBe('External change');
    await s.collectGarbage();
    const before = recorded();
    expect(before).toBe(s.revision);
    s.historyByteLimit = 1;
    await s.collectGarbage();
    expect(labels(s)).toHaveLength(1);
    expect(recorded()).toBeGreaterThanOrEqual(before);
    await s.close();
    await reopen(dir);
  });

  it('lists Undo history and versions in the footer breakdown only when they take space, the total adding up every row (issue 4222)', () => {
    const info = (history: { steps: number; bytes: number }, versions: { count: number; bytes: number; historyBytes?: number }) =>
      ({ media: { files: 2, bytes: 3000 }, kept: { files: 0, bytes: 0 }, history, versions, reclaim: null }) as StorageInfo;
    expect(storageBreakdown(info({ steps: 0, bytes: 0 }, { count: 0, bytes: 0 }))).toEqual({
      rows: [{ label: 'In Assets', count: '2 files', bytes: 3000 }],
      total: 3000
    });
    expect(storageBreakdown(info({ steps: 1, bytes: 400 }, { count: 2, bytes: 5000 }))).toEqual({
      rows: [
        { label: 'In Assets', count: '2 files', bytes: 3000 },
        { label: 'Undo history', count: '1 step', bytes: 400 },
        { label: 'Versions', count: '2 versions', bytes: 5000 }
      ],
      total: 8400
    });
    // With every version deleted, what the version history keeps of them is still a row.
    expect(storageBreakdown(info({ steps: 0, bytes: 0 }, { count: 0, bytes: 700, historyBytes: 700 }))).toEqual({
      rows: [
        { label: 'In Assets', count: '2 files', bytes: 3000 },
        { label: 'Versions', count: 'Version history', bytes: 700 }
      ],
      total: 3700
    });
  });

  it('names only the parts of Free there are (issue 4222)', () => {
    expect(freeingNote({ files: { files: 11, bytes: 912_384 }, historyBytes: 54_272 })).toBe(
      'Freeing 944 KB deletes 891 KB of files kept for Undo and trims 53 KB of Undo history.'
    );
    expect(freeingNote({ files: { files: 3, bytes: 6000 }, historyBytes: 0 })).toBe('Freeing 6 KB deletes files kept for Undo.');
    expect(freeingNote({ files: { files: 1, bytes: 0 }, historyBytes: 2048 })).toBe('Freeing 2 KB trims Undo history.');
  });

  it('formats sizes the way the panel shows them', () => {
    expect(formatBytes(49_661_260)).toBe('47.4 MB');
    expect(formatBytes(1536)).toBe('2 KB');
    expect(formatBytes(1)).toBe('1 byte');
    expect(formatBytes(0)).toBe('0 bytes');
  });
});
