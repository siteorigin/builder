/**
 * A project's exports from this computer are kept in its local state (#2137): Recent exports and the print of the last
 * website export survive the project being closed, without the opening's preview, and a file this app did not write is
 * read as none.
 */
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { RecentExport } from '@shared/api';
import { KEPT_EXPORTS, keptExports, readExportHistory, writeExportHistory } from '../../src/main/export-history';

const dirs: string[] = [];
const local = () => {
  const d = mkdtempSync(join(tmpdir(), 'so-export-history-'));
  dirs.push(d);
  const dir = join(d, '.siteorigin');
  mkdirSync(dir);
  return join(dir, 'export-history.json');
};
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

const site = (n: number, more: Partial<RecentExport> = {}): RecentExport => ({ kind: 'site', format: 'folder', path: `/exports/site-${n}`, revision: n, exportedAt: `2026-09-${String(n).padStart(2, '0')}T10:42:00.000Z`, ...more });
const website = { exportedAt: '2026-09-14T10:42:00.000Z', path: '/exports/site-1', format: 'folder' as const, revision: 4, print: { 'page:pg_home': { h: 'abc', n: 'Home' }, header: { h: 'def' }, 'asset:a_font': { h: 'ghi', n: 'Serif', f: true as const } } };

describe('the export history file', () => {
  it('keeps the exports and the last website export, without the opening’s preview or browser check', async () => {
    const path = local();
    const check = { id: 'bc1', total: 2, basePath: '', unchecked: [], failed: [] };
    expect(await writeExportHistory(path, { exports: [site(2, { previewUrl: 'http://127.0.0.1:5000/', browserCheck: check, notes: [{ message: 'Saved.' }], laterEdits: true }), site(1)], website })).toBe(true);
    const { history, unread } = await readExportHistory(path);
    expect(unread).toBeUndefined();
    expect(history.exports).toEqual([site(2, { notes: [{ message: 'Saved.' }], laterEdits: true }), site(1)]);
    expect(history.website).toEqual(website);
  });

  it('keeps the newest exports only', () => {
    const many = Array.from({ length: KEPT_EXPORTS + 3 }, (_, i) => site(i + 1));
    expect(keptExports(many).map((e) => e.revision)).toEqual(many.slice(0, KEPT_EXPORTS).map((e) => e.revision));
  });

  it('reads none where there is no file, or one this app did not write', async () => {
    const path = local();
    expect(await readExportHistory(path)).toEqual({ history: { exports: [] } });
    writeFileSync(path, '{ not json');
    expect(await readExportHistory(path)).toEqual({ history: { exports: [] } });
    writeFileSync(path, JSON.stringify({ exports: [{ ...site(1), kind: 'other' }] }));
    expect(await readExportHistory(path)).toEqual({ history: { exports: [] } });
    writeFileSync(path, JSON.stringify({ exports: [], website: { ...website, print: JSON.parse('{"__proto__": {"h": "x"}}') } }));
    expect((await readExportHistory(path)).history.website).toBeUndefined();
  });

  it('reads a link as none, and never writes where the local folder is not a folder', async () => {
    const path = local();
    const elsewhere = join(dirs[0], 'elsewhere.json');
    writeFileSync(elsewhere, JSON.stringify({ exports: [site(1)] }));
    symlinkSync(elsewhere, path);
    expect(await readExportHistory(path)).toEqual({ history: { exports: [] } });
    const missing = join(dirs[0], 'gone', 'export-history.json');
    expect(await writeExportHistory(missing, { exports: [site(1)] })).toBe(false);
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('says a file it cannot read now is unread, so it is never written over', async () => {
    const path = local();
    writeFileSync(path, JSON.stringify({ exports: [site(1)] }));
    chmodSync(path, 0o000);
    try {
      expect((await readExportHistory(path)).unread).toBe(true);
    } finally {
      chmodSync(path, 0o600);
    }
    expect(JSON.parse(readFileSync(path, 'utf8')).exports).toHaveLength(1);
  });
});
