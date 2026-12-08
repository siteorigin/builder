/**
 * A recent project pointed at on Welcome has its documents scanned for their format before its preview starts (#1767).
 * The texts that scan read from settled files are kept for the open that takes the warm start's lease over (#4400), so
 * that open reads only what changed since: never a text whose file was edited, added or removed in between, and nothing
 * at all once the texts passed their cap or the warm start ended.
 */
import { EventEmitter } from 'node:events';
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { SCHEMA_VERSION } from '@shared/types';
import { sha, toJson } from '../../src/main/project/fsutil';

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => tmpdir(), getVersion: () => '0.0.0', getAppPath: () => process.cwd() },
  utilityProcess: { fork: () => new EventEmitter() }
}));
const { ProjectSession } = await import('../../src/main/project/session');
const { KEPT_SCAN_BYTES, KeptScan, settledReader } = await import('../../src/main/project/settled-scan');

vi.setConfig({ testTimeout: 60_000 });

const dirs: string[] = [];
const sessions: InstanceType<typeof ProjectSession>[] = [];
afterEach(async () => {
  for (const s of sessions.splice(0)) await s.close().catch(() => undefined);
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

async function project(): Promise<string> {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'so-warm-scan-')));
  dirs.push(dir);
  const s = await ProjectSession.create(dir, createStarterState('blank', 'Scan', false));
  await s.close();
  // Long enough that every file just written was changed before the scan looks at it (settleMs 0).
  await new Promise((r) => setTimeout(r, 20));
  return dir;
}

/** The scan a warm start makes of `dir`, keeping what it reads from files changed before it (settleMs 0). */
async function warmScan(dir: string, cap?: number): Promise<InstanceType<typeof KeptScan>> {
  const keep = new KeptScan(cap);
  keep.settleMs = 0;
  expect(await ProjectSession.previewBeforeOpen(dir, keep)).toBeNull();
  return keep;
}

/** Opened as an open that takes the warm start over opens it: with its lease, and the texts its scan kept. */
async function openAdopting(dir: string, scanned: Map<string, { text: string; stamp: string }> | null) {
  const lease = await ProjectSession.lease(dir, 'warm-scan');
  expect(lease).not.toBeNull();
  const s = await ProjectSession.open(dir, 'warm-scan', { lease: lease!, scanned });
  sessions.push(s);
  return s;
}

const pageFile = (dir: string) => {
  const name = readdirSync(join(dir, 'siteorigin/pages')).find((f) => f.endsWith('.json'))!;
  return `siteorigin/pages/${name}`;
};
const titled = (text: string, title: string) => JSON.stringify({ ...(JSON.parse(text) as object), title }, null, 2);
const titles = (s: InstanceType<typeof ProjectSession>) => Object.values(s.state.pages).map((p) => p.title);

describe('the format scan a warm start made, given to the open that takes its lease over', () => {
  it('stands for every settled document still as it was, so the open reads none of them again', async () => {
    const dir = await project();
    const keep = await warmScan(dir);
    const page = pageFile(dir);
    expect(keep.size).toBeGreaterThan(4);
    const held = keep.take()!;
    // Nothing is handed over twice.
    expect(keep.take()).toBeNull();
    // A text the open used without reading its file shows as the open's own: told apart from the file by its title.
    const was = held.get(page)!;
    held.set(page, { ...was, text: titled(was.text, 'From the scan') });
    const s = await openAdopting(dir, held);
    // On Windows a handle's stat and a path's differ in form, so the open's read reads the file again there.
    expect(titles(s)).toContain(process.platform === 'win32' ? JSON.parse(was.text).title : 'From the scan');
    // The file itself is as it was.
    expect(readFileSync(join(dir, page), 'utf8')).toBe(was.text);
  });

  it('reads again a document edited between the scan and the open', async () => {
    const dir = await project();
    const keep = await warmScan(dir);
    const page = pageFile(dir);
    const held = keep.take()!;
    const was = held.get(page)!;
    held.set(page, { ...was, text: titled(was.text, 'From the scan') });
    writeFileSync(join(dir, page), titled(was.text, 'Edited since'));
    const s = await openAdopting(dir, held);
    expect(titles(s)).toContain('Edited since');
    expect(titles(s)).not.toContain('From the scan');
  });

  it('refuses a document of a newer format written between the scan and the open, before anything is recovered', async () => {
    const dir = await project();
    const keep = await warmScan(dir);
    const page = pageFile(dir);
    writeFileSync(
      join(dir, page),
      JSON.stringify({ ...(JSON.parse(readFileSync(join(dir, page), 'utf8')) as object), schemaVersion: 999 })
    );
    const proto = ProjectSession.prototype as unknown as { recoverJournal: () => Promise<void> };
    const recovered = vi.spyOn(proto, 'recoverJournal');
    const lease = await ProjectSession.lease(dir, 'warm-scan');
    await expect(ProjectSession.open(dir, 'warm-scan', { lease: lease!, scanned: keep.take() })).rejects.toThrow(/version|format/i);
    expect(recovered).not.toHaveBeenCalled();
    expect(existsSync(join(dir, '.siteorigin/lock.json'))).toBe(false);
  });

  it('reads a document an interrupted save restores after the scan as restored, never as scanned', async () => {
    const dir = await project();
    const keep = await warmScan(dir);
    const SITE = 'siteorigin/site.json';
    const siteBefore = readFileSync(join(dir, SITE), 'utf8');
    const held = keep.take()!;
    expect(held.has(SITE)).toBe(true);
    const siteAfter = toJson({ ...(JSON.parse(siteBefore) as object), description: 'From the interrupted save' });
    // The save began after the pointer came to rest: its journal is there when the card is clicked.
    writeFileSync(join(dir, '.siteorigin/history/blobs', `${sha(siteAfter)}.json`), siteAfter);
    writeFileSync(
      join(dir, '.siteorigin/journal.json'),
      JSON.stringify({
        schemaVersion: SCHEMA_VERSION,
        writes: [{ path: SITE, blob: sha(siteAfter), before: sha(siteBefore) }],
        deletes: []
      })
    );
    const s = await openAdopting(dir, held);
    expect(s.state.site.description).toBe('From the interrupted save');
  });

  it('keeps nothing once the texts pass their cap, and the open reads every document', async () => {
    const dir = await project();
    const keep = await warmScan(dir, 64);
    expect(keep.size).toBe(0);
    expect(keep.take()).toBeNull();
    const s = await openAdopting(dir, null);
    expect(Object.keys(s.state.pages).length).toBeGreaterThan(0);
  });

  it('keeps nothing from a scan that found the project of another format', async () => {
    const dir = await project();
    const page = pageFile(dir);
    writeFileSync(
      join(dir, page),
      JSON.stringify({ ...(JSON.parse(readFileSync(join(dir, page), 'utf8')) as object), schemaVersion: 999 })
    );
    await new Promise((r) => setTimeout(r, 20));
    const keep = new KeptScan();
    keep.settleMs = 0;
    expect(await ProjectSession.previewBeforeOpen(dir, keep)).toMatch(/another project format/);
    expect(keep.size).toBe(0);
  });

  it('keeps the texts up to their cap in all, then none, the default cap being 16 MiB', () => {
    expect(KEPT_SCAN_BYTES).toBe(16 * 1024 * 1024);
    const keep = new KeptScan(10);
    keep.keep('a', { text: 'aaaa', stamp: '1' }, 4);
    keep.keep('b', { text: 'bbbb', stamp: '2' }, 4);
    expect(keep.size).toBe(2);
    // Each text is small; together they pass the cap.
    keep.keep('c', { text: 'cccc', stamp: '3' }, 4);
    expect(keep.size).toBe(0);
    keep.keep('d', { text: 'd', stamp: '4' }, 1);
    expect(keep.take()).toBeNull();
  });

  it('keeps nothing read after it was dropped part way through its scan', async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'so-warm-drop-')));
    dirs.push(dir);
    writeFileSync(join(dir, 'a.json'), '{}');
    writeFileSync(join(dir, 'b.json'), '{}');
    await new Promise((r) => setTimeout(r, 20));
    const keep = new KeptScan();
    keep.settleMs = 0;
    const read = keep.reader();
    await read(join(dir, 'a.json'), 'a.json');
    expect(keep.size).toBe(1);
    keep.drop();
    expect(keep.size).toBe(0);
    await read(join(dir, 'b.json'), 'b.json');
    expect(keep.size).toBe(0);
    expect(keep.take()).toBeNull();
  });

  it('keeps no text dropped meanwhile, nor anything read after', async () => {
    const dir = await project();
    const keep = new KeptScan();
    keep.settleMs = 0;
    keep.drop();
    expect(await ProjectSession.previewBeforeOpen(dir, keep)).toBeNull();
    expect(keep.size).toBe(0);
    expect(keep.take()).toBeNull();
  });
});

describe('settledReader', () => {
  it('keeps only a file left alone for the settle time, and takes a held text only while its file is unchanged', async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'so-warm-reader-')));
    dirs.push(dir);
    const file = join(dir, 'a.json');
    writeFileSync(file, '{"a":1}');
    const fresh = new Map<string, { text: string; stamp: string }>();
    // Just written: not settled for a long settle time, so not kept.
    expect(await settledReader(60_000, (rel, d) => fresh.set(rel, d))(file, 'a.json')).toBe('{"a":1}');
    expect(fresh.size).toBe(0);
    await new Promise((r) => setTimeout(r, 20));
    expect(await settledReader(0, (rel, d) => fresh.set(rel, d))(file, 'a.json')).toBe('{"a":1}');
    const stamp = fresh.get('a.json')!.stamp;
    // Unchanged: the held text, not the file's.
    const kept = new Map<string, { text: string; stamp: string }>();
    const held = new Map([['a.json', { text: 'held', stamp }]]);
    expect(await settledReader(0, (rel, d) => kept.set(rel, d), held)(file, 'a.json')).toBe('held');
    expect(kept.get('a.json')).toEqual({ text: 'held', stamp });
    // Changed: the file's, whatever is held.
    writeFileSync(file, '{"a":2}');
    expect(await settledReader(0, () => undefined, new Map([['a.json', { text: 'held', stamp }]]))(file, 'a.json')).toBe('{"a":2}');
  });
});
