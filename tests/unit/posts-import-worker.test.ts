/**
 * The import reader's process (worker.ts) reads what it is asked for with its own reader (#3701): a WordPress export
 * as XML, a WordPress database dump (plain or gzipped) as SQL, whatever either is called.
 */
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterAll, describe, expect, it } from 'vitest';
import type { ReadReply, ReadRequest } from '../../src/main/posts-import/client';
import { dumpOfExport } from './wordpress-dump-fixture';

const EXPORT = join(__dirname, 'fixtures', 'posts-import', 'wordpress', 'export.xml');
const dir = mkdtempSync(join(tmpdir(), 'posts-import-worker-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

// The utility process's port, as Electron gives it: the worker listens on it as soon as it loads.
const replies: ReadReply[] = [];
let listener: ((ev: { data: ReadRequest }) => void) | undefined;
(process as unknown as { parentPort: unknown }).parentPort = {
  on: (_: 'message', cb: (ev: { data: ReadRequest }) => void) => void (listener = cb),
  postMessage: (m: ReadReply) => void replies.push(m)
};
await import('../../src/main/posts-import/worker');

/** What the worker answers request `m` with. */
async function ask(m: Omit<ReadRequest, 'id' | 'pages'>): Promise<ReadReply> {
  const id = replies.length + 1000;
  listener!({ data: { id, pages: {}, ...m } });
  await expect.poll(() => replies.some((r) => r.id === id && 'ok' in r), { timeout: 10_000 }).toBe(true);
  return replies.find((r) => r.id === id && 'ok' in r)!;
}

describe('the import reader process (#3701)', () => {
  it('reads a published web page from the HTML it is given, and nothing for one it isn’t given (#5395)', async () => {
    // Asked for by one address, it ended up at another: its links are read from where it ended up.
    const page = {
      url: 'https://www.studionine.com/work/',
      html: '<html><head><title>Work</title><link rel="stylesheet" href="/s.css"></head><body><h1>Work</h1><p>Calm spaces. <a href="team">Meet us</a>.</p><div class="phone"><p>Tap to call.</p></div></body></html>',
      // The stylesheet it links to, fetched with it: its phone copy is one a large screen never shows.
      styles: {
        'https://www.studionine.com/s.css':
          '@media (max-width: 809px) { .desk { display: none } } @media (min-width: 810px) { .phone { display: none } }'
      }
    };
    const r = await ask({ kind: 'web-page', path: 'https://studionine.com/w', page });
    expect(r).toMatchObject({
      ok: true,
      source: { kind: 'web-page', label: 'www.studionine.com/work', pages: [{ title: 'Work', draft: true }] }
    });
    const body = JSON.stringify((r as Extract<ReadReply, { source: unknown }>).source.pages![0].body);
    expect(body).toContain('Calm spaces.');
    expect(body).toContain('https://www.studionine.com/work/team');
    expect(body).not.toContain('Tap to call.');
    expect(await ask({ kind: 'web-page', path: page.url })).toMatchObject({ ok: false, error: 'The page could not be read.' });
  });

  it('reads a WordPress database dump, gzipped or not, with the dump reader, and an export with the export reader', async () => {
    const sql = dumpOfExport(EXPORT);
    writeFileSync(join(dir, 'site.sql'), sql);
    writeFileSync(join(dir, 'backup.data'), gzipSync(sql));
    copyFileSync(EXPORT, join(dir, 'export.xml'));
    for (const [name, dump] of [
      ['site.sql', true],
      ['backup.data', true],
      ['export.xml', false]
    ] as const) {
      const r = await ask({ kind: 'wordpress', path: join(dir, name), withPages: true, ...(dump ? { dump: true } : {}) });
      expect(r).toMatchObject({ ok: true, source: { kind: 'wordpress', label: name, siteKey: 'https://riverside.example' } });
      const source = (r as Extract<ReadReply, { source: unknown }>).source;
      expect(source.dump).toBe(dump ? true : undefined);
      expect(source.posts.map((p) => p.title)).toEqual(['Winter workshop & tasting', 'Spring menu', 'Summer plans']);
      expect(source.pages?.map((p) => p.title)).toEqual(['About us']);
    }
    // Asked to read an export as a dump, or a dump as an export, it says so rather than guessing.
    expect(await ask({ kind: 'wordpress', path: join(dir, 'export.xml'), dump: true })).toMatchObject({
      ok: false,
      error: expect.stringMatching(/^export\.xml is (?:a database dump, but )?not/)
    });
    expect(await ask({ kind: 'wordpress', path: join(dir, 'site.sql') })).toMatchObject({
      ok: false,
      error: expect.stringMatching(/^site\.sql is not a WordPress export/)
    });
  });

  it('reads a Duplicator backup with the backup reader, only as Import recognised it (#3704)', async () => {
    const { duplicatorZip } = await import('./duplicator-fixture');
    const { identifyImport } = await import('../../src/main/import-kind');
    const file = join(dir, 'riverside_archive.zip');
    writeFileSync(file, await duplicatorZip());
    const kind = await identifyImport(file);
    if (kind.kind !== 'wordpress' || !kind.backup) throw new Error(JSON.stringify(kind));
    const r = await ask({ kind: 'wordpress', path: file, withPages: true, backup: kind.backup });
    expect(r).toMatchObject({ ok: true, source: { kind: 'wordpress', label: 'riverside_archive.zip' } });
    expect((r as Extract<ReadReply, { source: unknown }>).source.posts.length).toBeGreaterThan(0);
    // Asked for as an export, it is not one.
    expect(await ask({ kind: 'wordpress', path: file })).toMatchObject({ ok: false });
  });
});
