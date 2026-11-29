/**
 * The record of how each source's syncs in the editor last went (#1859), in `.siteorigin/source-sync.json`: a success
 * replaces the last one and clears a failure, a failure is kept beside the last success, sources the project no longer
 * has go, and a file this app did not write is read as none.
 */
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { keptSyncResult, readSourceSyncStatus, withSyncResult, writeSourceSyncStatus } from '../../src/main/sources/sync-status';

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));
const local = () => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'so-sync-status-')));
  dirs.push(d);
  mkdirSync(join(d, '.siteorigin'));
  return join(d, '.siteorigin', 'source-sync.json');
};

const ok = { ok: true, revision: 2, created: 0, updated: 0, unchanged: 1, unpublished: 0, removed: 0, kept: 0, images: 0 } as const;

describe('a source’s sync status', () => {
  it('keeps a failure beside the last success, clears it on the next success, and drops sources no longer there', () => {
    const known = new Set(['stock', 'events']);
    let s = withSyncResult({ gone: { lastSuccessAt: 't0' } }, known, 'stock', ok, 't1');
    expect(s).toEqual({ stock: { lastSuccessAt: 't1' } });
    s = withSyncResult(s, known, 'events', { ok: false, code: 'secret', message: 'holds tok-123' }, 't2');
    s = withSyncResult(s, known, 'stock', { ok: false, code: 'VALIDATION', message: 'no' }, 't3');
    expect(s).toEqual({ stock: { lastSuccessAt: 't1', lastFailure: { at: 't3', code: 'failed' } }, events: { lastFailure: { at: 't2', code: 'secret' } } });
    expect(withSyncResult(s, known, 'stock', ok, 't4').stock).toEqual({ lastSuccessAt: 't4' });
  });

  it('keeps nothing of a sync the project’s closing or a stop ended', () => {
    expect(keptSyncResult({ ok: false, code: 'closed', message: '' })).toBe(false);
    expect(keptSyncResult({ ok: false, code: 'stopped', message: '' })).toBe(false);
    expect(keptSyncResult({ ok: false, code: 'stale', message: '' })).toBe(true);
    expect(keptSyncResult({ ok: false, message: '' })).toBe(true);
  });

  it('reads back what it wrote, and none from a missing, damaged or linked file', async () => {
    const path = local();
    expect(await readSourceSyncStatus(path)).toEqual({ statuses: {} });
    const statuses = { stock: { lastSuccessAt: '2026-11-28T09:30:00.000Z', lastFailure: { at: '2026-11-29T14:05:00.000Z', code: 'network' } } };
    expect(await writeSourceSyncStatus(path, statuses)).toBe(true);
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({ sources: statuses });
    expect(await readSourceSyncStatus(path)).toEqual({ statuses });

    writeFileSync(path, '{"sources":{"stock":{"lastSuccessAt":"not a time"}}}');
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
    writeFileSync(path, JSON.stringify({ sources: { stock: { lastFailure: { at: '2026-11-29T14:05:00.000Z', code: 'from-a-later-app' } } } }));
    expect(await readSourceSyncStatus(path)).toEqual({ statuses: { stock: { lastFailure: { at: '2026-11-29T14:05:00.000Z', code: 'failed' } } } });
    chmodSync(path, 0o000);
    try {
      expect(await readSourceSyncStatus(path)).toEqual({ statuses: {}, unread: true });
    } finally {
      chmodSync(path, 0o600);
    }
  });
});
