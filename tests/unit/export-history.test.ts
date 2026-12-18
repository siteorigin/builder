/**
 * A project's exports from this computer are kept in its local state (#2137): Recent exports and the print of the last
 * website export survive the project being closed, without the opening's preview, and a file this app did not write is
 * read as none.
 */
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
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

const site = (n: number, more: Partial<RecentExport> = {}): RecentExport => ({
  kind: 'site',
  format: 'folder',
  path: `/exports/site-${n}`,
  revision: n,
  exportedAt: `2026-09-${String(n).padStart(2, '0')}T10:42:00.000Z`,
  ...more
});
const website = {
  exportedAt: '2026-09-01T10:42:00.000Z',
  path: '/exports/site-1',
  format: 'folder' as const,
  revision: 1,
  print: { 'page:pg_home': { h: 'abc', n: 'Home' }, header: { h: 'def' }, 'asset:a_font': { h: 'ghi', n: 'Serif', f: true as const } },
  forms: { contact: '["contact","page:pg_home:n_form"]', host: 'cloudflare' as const, reach: ['footer:n_form:/'] }
};

describe('the export history file', () => {
  it('keeps the exports and the last website export, without the opening’s preview or browser check', async () => {
    const path = local();
    const check = { id: 'bc1', total: 2, basePath: '', unchecked: [], failed: [] };
    const notes = [
      { message: 'Add a public URL.', destination: { kind: 'site' as const, field: 'baseUrl' as const } },
      // The old address that needs a redirect is part of where the fix is (#2664).
      { message: 'A page moved.', destination: { kind: 'site' as const, field: 'redirects' as const, from: '/old-services/' } }
    ];
    // An editable project exported after the website, which stays the last website export.
    const source = site(2, { kind: 'source', path: '/exports/source-2' });
    expect(
      await writeExportHistory(path, {
        exports: [source, site(1, { previewUrl: 'http://127.0.0.1:5000/', browserCheck: check, notes, laterEdits: true })],
        website
      })
    ).toBe(true);
    const written = JSON.parse(readFileSync(path, 'utf8'));
    expect(JSON.stringify(written)).not.toMatch(/previewUrl|browserCheck|127\.0\.0\.1/);
    const { history, unread } = await readExportHistory(path);
    expect(unread).toBeUndefined();
    expect(history.exports).toEqual([source, site(1, { notes, laterEdits: true })]);
    expect(history.website).toEqual(website);
  });

  it('keeps what Recent exports says of each export, kept again after the dialog closes (#6865)', async () => {
    const path = local();
    const form = {
      message: 'Contact: the contact form is not connected to a form service, so visitors cannot send it.',
      place: 'Contact',
      subject: 'contact form',
      cause: 'Not connected to a form service, so visitors cannot send it.',
      remedy: 'Add the address your form service gives this form.',
      beforeSharing: true as const
    };
    const exports: RecentExport[] = [
      site(3, {
        kind: 'source',
        format: 'zip',
        path: '/exports/handoff.zip',
        publishedOnly: true,
        privateNotes: true,
        sum: 'Zm9yIHRoZSBoYW5kb2ZmAA',
        sampleContacts: ['hello@example.com', '+1 555 0134']
      }),
      site(2, { format: 'zip', path: '/exports/server.zip', server: true, sum: 'c2VydmVyIGJ1aWxkAAAAAA', notes: [form] }),
      site(1, { holding: true, sum: 'aG9sZGluZyBwYWdlAAAAAA' })
    ];
    const kept = { ...website, outdatedBefore: '2026-09-02T09:00:00.000Z' };
    expect(await writeExportHistory(path, { exports, website: kept })).toBe(true);
    expect(await readExportHistory(path)).toEqual({ history: { exports, website: kept } });
  });

  it('keeps the newest ten exports only, and the first notes of each', () => {
    expect(KEPT_EXPORTS).toBe(10);
    // Newest first, as Recent exports lists them.
    const many = Array.from({ length: 13 }, (_, i) => site(13 - i));
    expect(keptExports(many).map((e) => e.revision)).toEqual([13, 12, 11, 10, 9, 8, 7, 6, 5, 4]);
    const noisy = site(1, { notes: Array.from({ length: 600 }, (_, i) => ({ message: `Note ${i}` })) });
    expect(
      keptExports([noisy])[0]
        .notes?.map((n) => n.message)
        .slice(0, 1)
        .concat(
          keptExports([noisy])[0]
            .notes!.slice(-1)
            .map((n) => n.message)
        )
    ).toEqual(['Note 0', 'Note 499']);
  });

  it('reads none where there is no file, or one this app did not write', async () => {
    const path = local();
    expect(await readExportHistory(path)).toEqual({ history: { exports: [] } });
    writeFileSync(path, '{ not json');
    expect(await readExportHistory(path)).toEqual({ history: { exports: [] } });
    writeFileSync(path, JSON.stringify({ exports: [{ ...site(1), kind: 'other' }] }));
    expect(await readExportHistory(path)).toEqual({ history: { exports: [] } });
    // A print with a part this app never names leaves out the print, and keeps the exports.
    writeFileSync(
      path,
      `{"exports": ${JSON.stringify([site(1)])}, "website": ${JSON.stringify({ ...website, print: {} }).replace('"print":{}', '"print":{"__proto__":{"h":"x"}}')}}`
    );
    expect(await readExportHistory(path)).toEqual({ history: { exports: [site(1)] } });
    // One export this app did not write leaves out only itself, and keeps the last website export.
    writeFileSync(path, JSON.stringify({ exports: [site(2), { ...site(1), kind: 'other' }], website }));
    expect(await readExportHistory(path)).toEqual({ history: { exports: [site(2)], website } });
    // And with no export this app wrote, the last website export still stands.
    writeFileSync(path, JSON.stringify({ exports: [{ ...site(1), kind: 'other' }], website: { ...website, format: 'zip' } }));
    expect(await readExportHistory(path)).toEqual({ history: { exports: [], website: { ...website, format: 'zip' } } });
  });

  it('keeps a note whose way to its fix the editor could not follow, without that way', async () => {
    const path = local();
    const broken = {
      message: 'A form sends nowhere.',
      destination: { kind: 'form', owner: { kind: 'somewhere', id: 'pg_home' }, nodeId: 'n1', setting: 'connection' }
    };
    const fine = { message: 'Name the site.', destination: { kind: 'site', field: 'name' } };
    writeFileSync(path, JSON.stringify({ exports: [{ ...site(1), notes: [broken, fine, { nothing: true }] }] }));
    expect((await readExportHistory(path)).history.exports[0].notes).toEqual([{ message: 'A form sends nowhere.' }, fine]);
  });

  it('keeps a note’s way to the Shopify store’s settings (#5881)', async () => {
    const path = local();
    const shop = { message: 'Connect a store.', destination: { kind: 'siteSection', section: 'site-shopify' } };
    const unknown = { message: 'Look here.', destination: { kind: 'siteSection', section: 'site-elsewhere' } };
    writeFileSync(path, JSON.stringify({ exports: [{ ...site(1), notes: [shop, unknown] }] }));
    expect((await readExportHistory(path)).history.exports[0].notes).toEqual([shop, { message: 'Look here.' }]);
  });

  it('reads a link as none, and never writes where the local folder is not a folder', async () => {
    const path = local();
    const elsewhere = join(dirs[0], 'elsewhere.json');
    writeFileSync(elsewhere, JSON.stringify({ exports: [site(1)] }));
    symlinkSync(elsewhere, path);
    expect(await readExportHistory(path)).toEqual({ history: { exports: [] } });
    const missing = join(dirs[0], 'gone', 'export-history.json');
    expect(await writeExportHistory(missing, { exports: [site(1)] })).toBe(false);
    // A file where the local folder should be is no folder to write in, nor read from.
    writeFileSync(join(dirs[0], 'plain'), 'not a folder');
    expect(await writeExportHistory(join(dirs[0], 'plain', 'export-history.json'), { exports: [site(1)] })).toBe(false);
    expect((await readExportHistory(join(dirs[0], 'plain', 'export-history.json'))).unread).toBe(true);
  });

  it.skipIf(process.platform === 'win32')(
    'writes over a link it read as none, never through it to the file it leads to (#4571)',
    async () => {
      const path = local();
      const elsewhere = join(dirs[0], 'elsewhere.json');
      writeFileSync(elsewhere, 'not this app’s');
      symlinkSync(elsewhere, path);
      expect(await writeExportHistory(path, { exports: [site(1)] })).toBe(true);
      expect(readFileSync(elsewhere, 'utf8')).toBe('not this app’s');
      expect(lstatSync(path).isFile()).toBe(true);
      expect((await readExportHistory(path)).history.exports.map((e) => e.revision)).toEqual([1]);
    }
  );

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'says a file it cannot read now is unread, so it is never written over',
    async () => {
      const path = local();
      writeFileSync(path, JSON.stringify({ exports: [site(1)] }));
      chmodSync(path, 0o000);
      try {
        expect((await readExportHistory(path)).unread).toBe(true);
      } finally {
        chmodSync(path, 0o600);
      }
      expect(JSON.parse(readFileSync(path, 'utf8')).exports).toHaveLength(1);
    }
  );
});
