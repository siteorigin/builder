/**
 * A recent project pointed at on Welcome has its documents scanned for their format before its preview starts (#1767).
 * The texts that scan read from settled files are kept for the open that takes the warm start's lease over (#4400), so
 * that open reads only what changed since: never a text whose file was edited, added or removed in between, and nothing
 * at all once the texts passed their cap or the warm start ended.
 */
import { EventEmitter } from 'node:events';
import { mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createStarterState } from '@catalogue/starters';

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => tmpdir(), getVersion: () => '0.0.0', getAppPath: () => process.cwd() },
  utilityProcess: { fork: () => new EventEmitter() }
}));
const { ProjectSession } = await import('../../src/main/project/session');
const { KeptScan, settledReader } = await import('../../src/main/project/session-lock');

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
    expect(titles(s)).toContain('From the scan');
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

  it('reads a document added since, and leaves out one removed since', async () => {
    const dir = await project();
    const keep = await warmScan(dir);
    const page = pageFile(dir);
    const text = readFileSync(join(dir, page), 'utf8');
    const doc = JSON.parse(text) as { id: string; slug?: string; route?: string };
    const added = { ...(JSON.parse(text) as object), id: 'added', title: 'Added since', slug: 'added', route: '/added' };
    writeFileSync(join(dir, 'siteorigin/pages/added.json'), JSON.stringify(added, null, 2));
    const s = await openAdopting(dir, keep.take());
    expect(titles(s)).toContain('Added since');
    await s.close();
    sessions.splice(0);

    const again = await warmScan(dir);
    rmSync(join(dir, 'siteorigin/pages/added.json'));
    const t = await openAdopting(dir, again.take());
    expect(titles(t)).not.toContain('Added since');
    expect(Object.keys(t.state.pages)).toContain(doc.id);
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
    writeFileSync(join(dir, page), JSON.stringify({ ...(JSON.parse(readFileSync(join(dir, page), 'utf8')) as object), schemaVersion: 999 }));
    await new Promise((r) => setTimeout(r, 20));
    const keep = new KeptScan();
    keep.settleMs = 0;
    expect(await ProjectSession.previewBeforeOpen(dir, keep)).toMatch(/another project format/);
    expect(keep.size).toBe(0);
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
