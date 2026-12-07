/**
 * The record of how each source's syncs in the editor last went (#1859), in `.siteorigin/source-sync.json`: a success
 * replaces the last one and clears a failure, a failure is kept beside the last success, sources the project no longer
 * has go, and a file this app did not write is read as none.
 */
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  keptSyncResult,
  readSourceSyncStatus,
  shownSyncStatus,
  withSyncResult,
  writeSourceSyncStatus
} from '../../src/main/sources/sync-status';
import { denyAccess } from './deny-access';

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));
const local = () => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'so-sync-status-')));
  dirs.push(d);
  mkdirSync(join(d, '.siteorigin'));
  return join(d, '.siteorigin', 'source-sync.json');
};

const ok = { ok: true, revision: 2, created: 0, updated: 0, unchanged: 1, unpublished: 0, removed: 0, kept: 0, images: 0 } as const;
const counts = { created: 0, updated: 0, unchanged: 1, unpublished: 0, removed: 0, kept: 0, images: 0 };

describe('a source’s sync status', () => {
  it('keeps a failure beside the last success, clears it on the next success, and drops sources no longer there', () => {
    const known = new Set(['stock', 'events']);
    let s = withSyncResult({ gone: { lastSuccessAt: 't0' } }, known, 'stock', ok, 't1');
    expect(s).toEqual({ stock: { lastSuccessAt: 't1', lastCounts: counts } });
    s = withSyncResult(s, known, 'events', { ok: false, code: 'secret', message: 'holds tok-123' }, 't2');
    s = withSyncResult(s, known, 'stock', { ok: false, code: 'VALIDATION', message: 'no' }, 't3');
    expect(s).toEqual({
      stock: { lastSuccessAt: 't1', lastCounts: counts, lastFailure: { at: 't3', code: 'failed' } },
      events: { lastFailure: { at: 't2', code: 'secret' } }
    });
    const all = { created: 1, updated: 2, unchanged: 3, unpublished: 4, removed: 5, kept: 6, images: 7 };
    s = withSyncResult(s, known, 'stock', { ...ok, ...all }, 't4');
    expect(s.stock).toEqual({ lastSuccessAt: 't4', lastCounts: all });
    // A failure after it keeps every count of that success.
    expect(withSyncResult(s, known, 'stock', { ok: false, code: 'network', message: 'down' }, 't5').stock).toEqual({
      lastSuccessAt: 't4',
      lastCounts: all,
      lastFailure: { at: 't5', code: 'network' }
    });
  });

  it('keeps a success’s counts and nothing else of what it read (#3064)', () => {
    const read = { ...ok, created: 1, reordered: true, droppedLinks: { count: 1, records: 1, titles: ['Secret page'] } };
    const kept = withSyncResult({}, new Set(['stock']), 'stock', read, 't1');
    expect(kept).toEqual({ stock: { lastSuccessAt: 't1', lastCounts: { ...counts, created: 1 } } });
    expect(JSON.stringify(kept)).not.toContain('Secret page');
  });

  it('keeps nothing of a sync the project’s closing or a stop ended', () => {
    expect(keptSyncResult({ ok: false, code: 'closed', message: '' })).toBe(false);
    expect(keptSyncResult({ ok: false, code: 'stopped', message: '' })).toBe(false);
    expect(keptSyncResult({ ok: false, code: 'stale', message: '' })).toBe(true);
    expect(keptSyncResult({ ok: false, message: '' })).toBe(true);
    // Held back by the editor's cooldown (#4558): it never ran.
    expect(keptSyncResult({ ok: false, code: 'cooldown', message: '' })).toBe(false);
  });

  it('keeps the validators a success read, beside a failure since, and none a success without them left (#4558)', async () => {
    const known = new Set(['stock']);
    const T1 = '2026-12-01T10:00:00.000Z';
    const T2 = '2026-12-01T11:00:00.000Z';
    const cache = { etag: '"v1"', lastModified: 'Tue, 01 Dec 2026 10:00:00 GMT', basis: 'a'.repeat(64), records: 1 };
    let s = withSyncResult({}, known, 'stock', { ...ok, cache }, T1);
    expect(s.stock).toEqual({ lastSuccessAt: T1, lastCounts: counts, cache });
    s = withSyncResult(s, known, 'stock', { ok: false, code: 'network', message: 'down' }, T2);
    expect(s.stock).toEqual({ lastSuccessAt: T1, lastCounts: counts, cache, lastFailure: { at: T2, code: 'network' } });
    // The editor is shown none of it.
    expect(shownSyncStatus(s)).toEqual({ stock: { lastSuccessAt: T1, lastCounts: counts, lastFailure: { at: T2, code: 'network' } } });
    expect(s.stock.cache).toEqual(cache);

    const path = local();
    await writeSourceSyncStatus(path, s);
    expect(await readSourceSyncStatus(path)).toEqual({ statuses: s });
    // Validators that do not read as such are let go as the file is read; the rest of the status stands.
    writeFileSync(
      path,
      JSON.stringify({
        sources: { stock: { lastSuccessAt: '2026-11-28T09:30:00.000Z', cache: { ...cache, etag: 'v1', lastModified: 'soon' } } }
      })
    );
    expect(await readSourceSyncStatus(path)).toEqual({ statuses: { stock: { lastSuccessAt: '2026-11-28T09:30:00.000Z' } } });
    writeFileSync(
      path,
      JSON.stringify({ sources: { stock: { lastSuccessAt: '2026-11-28T09:30:00.000Z', cache: { ...cache, basis: 'short' } } } })
    );
    expect(await readSourceSyncStatus(path)).toEqual({ statuses: {} });

    // A success that read no validators leaves none.
    expect(withSyncResult(s, known, 'stock', ok, 't3').stock).toEqual({ lastSuccessAt: 't3', lastCounts: counts });
  });

  it('reads back what it wrote, and none from a missing, damaged or linked file', async () => {
    const path = local();
    expect(await readSourceSyncStatus(path)).toEqual({ statuses: {} });
    const statuses = {
      stock: {
        lastSuccessAt: '2026-11-28T09:30:00.000Z',
        lastCounts: counts,
        lastFailure: { at: '2026-11-29T14:05:00.000Z', code: 'network' }
      }
    };
    expect(await writeSourceSyncStatus(path, statuses)).toBe(true);
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({ sources: statuses });
    expect(await readSourceSyncStatus(path)).toEqual({ statuses });

    writeFileSync(path, '{"sources":{"stock":{"lastSuccessAt":"not a time"}}}');
    expect(await readSourceSyncStatus(path)).toEqual({ statuses: {} });
    // Counts that are not counts, or that carry anything else, are not a status this app wrote.
    writeFileSync(
      path,
      JSON.stringify({ sources: { stock: { lastSuccessAt: '2026-11-28T09:30:00.000Z', lastCounts: { ...counts, created: -1 } } } })
    );
    expect(await readSourceSyncStatus(path)).toEqual({ statuses: {} });
    writeFileSync(
      path,
      JSON.stringify({ sources: { stock: { lastSuccessAt: '2026-11-28T09:30:00.000Z', lastCounts: { ...counts, created: 1.5 } } } })
    );
    expect(await readSourceSyncStatus(path)).toEqual({ statuses: {} });
    writeFileSync(
      path,
      JSON.stringify({ sources: { stock: { lastSuccessAt: '2026-11-28T09:30:00.000Z', lastCounts: { ...counts, title: 'Ana' } } } })
    );
    expect(await readSourceSyncStatus(path)).toEqual({ statuses: {} });
    writeFileSync(path, 'not json');
    expect(await readSourceSyncStatus(path)).toEqual({ statuses: {} });

    // A link to another project's file is never read through.
    const other = local();
    await writeSourceSyncStatus(other, statuses);
    rmSync(path);
    symlinkSync(other, path);
    expect(await readSourceSyncStatus(path)).toEqual({ statuses: {} });
  });

  it('reads a file it cannot open now as unread, so nothing is written over it, and an unknown code as a failed read', async () => {
    const path = local();
    writeFileSync(
      path,
      JSON.stringify({ sources: { stock: { lastFailure: { at: '2026-11-29T14:05:00.000Z', code: 'from-a-later-app' } } } })
    );
    expect(await readSourceSyncStatus(path)).toEqual({
      statuses: { stock: { lastFailure: { at: '2026-11-29T14:05:00.000Z', code: 'failed' } } }
    });
    const allow = denyAccess(path, 'read');
    try {
      expect(await readSourceSyncStatus(path)).toEqual({ statuses: {}, unread: true });
    } finally {
      allow();
    }
  });
});
