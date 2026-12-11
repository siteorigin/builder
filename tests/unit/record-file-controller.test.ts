/**
 * A collection's spreadsheet, through the main process (#1917): a CSV or JSON file read as a table of records, in
 * UTF-8 or a spreadsheet's UTF-16, never past the most an import takes; and a collection saved as a spreadsheet outside
 * the project, which reads back as the same table. The controller reads and writes real files.
 */
import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EditOperation } from '@shared/ops';

/** A stand-in for Electron's utility process (the preview's worker) that starts at once and exits when asked to stop. */
class FakeWorker extends EventEmitter {
  stdout = new EventEmitter();
  stderr = new EventEmitter();
  exited = false;
  postMessage(m: { type: string }) {
    if (m.type === 'start') queueMicrotask(() => this.emit('message', { type: 'ready', url: 'http://127.0.0.1:1' }));
    // The preview holds a save's hot updates when asked (runtime/manager.ts hold), as the real one does, so no save waits
    // out HOLD_ACK_MS.
    if (m.type === 'hold') queueMicrotask(() => this.emit('message', { type: 'held', id: (m as { id?: string }).id }));
    if (m.type === 'stop') this.kill();
  }
  kill() {
    if (this.exited) return true;
    this.exited = true;
    queueMicrotask(() => this.emit('exit', 0));
    return true;
  }
}

const env = vi.hoisted(() => ({ userData: '' }));
vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => env.userData, getVersion: () => '0.0.0', getAppPath: () => process.cwd() },
  BrowserWindow: class {},
  shell: { showItemInFolder: () => undefined },
  nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
  dialog: {},
  utilityProcess: { fork: () => new FakeWorker() }
}));

const { createStarterState } = await import('@catalogue/starters');
const { applyOperations } = await import('@pipeline/apply');
const { readCsvTable, MAX_RECORD_FILE_BYTES } = await import('@shared/record-table');
const { ProjectSession } = await import('../../src/main/project/session');
const { Controller } = await import('../../src/main/controller');

const dirs: string[] = [];
const tmp = (prefix: string) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  dirs.push(d);
  return d;
};
const controllers: Array<InstanceType<typeof Controller>> = [];
afterEach(async () => {
  for (const c of controllers.splice(0)) await c.close();
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

/** A Business site with Courses (records, a code and tuition each, filed under categories; one published course), open. */
async function opened({ synced = false } = {}) {
  env.userData = tmp('so-records-userdata-');
  const dir = tmp('so-records-site-');
  const site = applyOperations(createStarterState('business', 'Riverside College', false), [
    {
      type: 'collection.create',
      collectionId: 'courses',
      name: 'Courses',
      kind: 'structured',
      hasBody: false,
      pages: { detail: true, archive: true },
      route: '/courses/',
      fields: { code: { type: 'string', label: 'Course code', default: '' }, tuition: { type: 'number', label: 'Tuition', default: 0 } }
    },
    { type: 'collection.createTerm', collectionId: 'courses', taxonomyId: 'categories', label: 'Earth' },
    { type: 'collection.createTerm', collectionId: 'courses', taxonomyId: 'categories', label: 'Lab work' },
    {
      type: 'entry.create',
      collectionId: 'courses',
      title: 'Soil science, part 1',
      slug: 'soil',
      publishedAt: '2026-03-04',
      updatedAt: '2026-04-05',
      draft: false,
      authors: [{ credit: 'Dr Rose' }],
      terms: { categories: ['earth', 'lab-work'] },
      values: { code: 'S-1', tuition: 1200 }
    }
  ] as EditOperation[]).state;
  if (synced) site.collections.courses.settings.sourceId = 'feed';
  await (await ProjectSession.create(dir, site)).close();
  const c = new Controller(() => null);
  c.send = () => undefined;
  controllers.push(c);
  // No preview: starting one would install the website's packages.
  c.windowClosed();
  expect((await c.trustAndOpen(dir)).ok).toBe(true);
  return { c, dir, opening: c.snapshot()!.workspaceKey };
}

describe('reading a file of records for a collection', () => {
  it('reads a CSV file in UTF-8 or UTF-16, and a JSON file', async () => {
    const { c, opening } = await opened();
    const files = tmp('so-records-files-');
    writeFileSync(join(files, 'courses.csv'), '﻿title,code\r\nBotany,"B-1, B-2"\r\n');
    expect(await c.readRecordFile(opening, 'courses', join(files, 'courses.csv'))).toEqual({
      ok: true,
      table: { name: 'courses.csv', format: 'csv', columns: ['title', 'code'], rows: [['Botany', 'B-1, B-2']], rowNumbers: [2] }
    });
    writeFileSync(
      join(files, 'unicode.csv'),
      Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('title\tcode\r\nKōwhai\tK-1\r\n', 'utf16le')])
    );
    expect(await c.readRecordFile(opening, 'courses', join(files, 'unicode.csv'))).toMatchObject({
      ok: true,
      table: { columns: ['title', 'code'], rows: [['Kōwhai', 'K-1']] }
    });
    writeFileSync(
      join(files, 'big-endian.csv'),
      Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from('title,code\r\nPōhutukawa,P-1\r\n', 'utf16le').swap16()])
    );
    expect(await c.readRecordFile(opening, 'courses', join(files, 'big-endian.csv'))).toMatchObject({
      ok: true,
      table: { columns: ['title', 'code'], rows: [['Pōhutukawa', 'P-1']] }
    });
    // A file of exactly the most an import takes is read.
    writeFileSync(join(files, 'full.csv'), `title\n${'x'.repeat(MAX_RECORD_FILE_BYTES - 7)}\n`);
    expect(await c.readRecordFile(opening, 'courses', join(files, 'full.csv'))).toMatchObject({
      ok: true,
      table: { rows: [['x'.repeat(MAX_RECORD_FILE_BYTES - 7)]] }
    });
    writeFileSync(join(files, 'courses.json'), JSON.stringify({ items: [{ title: 'Clay', tuition: 7 }] }));
    expect(await c.readRecordFile(opening, 'courses', join(files, 'courses.json'))).toMatchObject({
      ok: true,
      table: { format: 'json', columns: ['title', 'tuition'], rows: [['Clay', 7]] }
    });
    // Read as the format Import told from its contents, whatever it is called (#3695).
    writeFileSync(join(files, 'records.csv'), JSON.stringify([{ title: 'Glass' }]));
    expect(await c.readRecordFile(opening, 'courses', join(files, 'records.csv'), 'json')).toMatchObject({
      ok: true,
      table: { format: 'json', columns: ['title'], rows: [['Glass']] }
    });
  });

  it('refuses a file that is not UTF-8, one larger than an import takes, and one it can’t read', async () => {
    const { c, opening } = await opened();
    const files = tmp('so-records-files-');
    writeFileSync(join(files, 'latin.csv'), Buffer.from([0x74, 0x69, 0x74, 0x6c, 0x65, 0x0a, 0x43, 0x61, 0x66, 0xe9, 0x0a]));
    expect(await c.readRecordFile(opening, 'courses', join(files, 'latin.csv'))).toEqual({
      ok: false,
      message: 'latin.csv isn’t saved as UTF-8 text. In the spreadsheet, save it as “CSV UTF-8”, then import again.'
    });
    writeFileSync(join(files, 'big.csv'), `title\n${'x'.repeat(MAX_RECORD_FILE_BYTES)}\n`);
    expect(await c.readRecordFile(opening, 'courses', join(files, 'big.csv'))).toEqual({
      ok: false,
      message: 'big.csv is larger than 4 MB, the most a collection imports at a time. Split it into smaller files.'
    });
    expect(await c.readRecordFile(opening, 'courses', join(files, 'gone.csv'))).toEqual({
      ok: false,
      message: 'gone.csv can’t be read: it is no longer there.'
    });
    writeFileSync(join(files, 'bad.json'), '[{"title": "A"},');
    expect(await c.readRecordFile(opening, 'courses', join(files, 'bad.json'))).toMatchObject({
      ok: false,
      message: expect.stringMatching(/^bad\.json isn’t JSON that can be read/)
    });
  });

  it('says why before anything is read, for a synced collection and one gone', async () => {
    const { c, opening } = await opened({ synced: true });
    // A file that isn't there: read, it would say so, unless the collection is refused first.
    const file = join(tmp('so-records-files-'), 'gone.csv');
    expect(await c.readRecordFile(opening, 'courses', file)).toEqual({
      ok: false,
      message:
        'The Courses collection is synced from an external source, which writes its entries. Detach it to a local collection, then import again.'
    });
    expect(await c.readRecordFile(opening, 'gone', file)).toEqual({ ok: false, message: 'That collection is no longer in the project.' });
    expect(await c.readRecordFile('another', 'courses', file)).toEqual({
      ok: false,
      message: 'The project was closed before the file could be read.'
    });
  });
});

describe('exporting a collection as a spreadsheet', () => {
  it('writes every entry outside the project, drafts too, which reads back as the same records', async () => {
    const { c, dir, opening } = await opened();
    expect(
      (
        await c.session!.apply(
          {
            operations: [
              { type: 'entry.create', collectionId: 'courses', title: 'Clay', slug: 'clay', publishedAt: '2020-01-01', draft: true }
            ]
          },
          { label: 'Add', source: 'user' }
        )
      ).ok
    ).toBe(true);
    const out = join(tmp('so-records-out-'), 'courses.csv');
    expect(await c.exportCollectionCsv(opening, 'courses', out)).toEqual({ ok: true, path: out, entries: 2 });
    const text = readFileSync(out, 'utf8');
    expect(text).toBe(
      '﻿slug,title,excerpt,status,publishedAt,updatedAt,author,categories,code,tuition\r\nsoil,"Soil science, part 1",,published,2026-03-04,2026-04-05,Dr Rose,"Earth, Lab work",S-1,1200\r\nclay,Clay,,draft,2020-01-01,,,,,\r\n'
    );
    expect(readCsvTable('courses.csv', text).rows).toEqual([
      ['soil', 'Soil science, part 1', '', 'published', '2026-03-04', '2026-04-05', 'Dr Rose', 'Earth, Lab work', 'S-1', '1200'],
      ['clay', 'Clay', '', 'draft', '2020-01-01', '', '', '', '', '']
    ]);
    // Inside the project, it would be one of the project's own files, outside its history.
    expect(await c.exportCollectionCsv(opening, 'courses', join(dir, 'courses.csv'))).toEqual({
      ok: false,
      message: 'Choose a location outside the project folder.'
    });
    expect(await c.exportCollectionCsv(opening, 'gone', out)).toEqual({
      ok: false,
      message: 'That collection is no longer in the project.'
    });
  });

  it('exports a synced collection’s entries too', async () => {
    const { c, opening } = await opened({ synced: true });
    const out = join(tmp('so-records-out-'), 'courses.csv');
    expect(await c.exportCollectionCsv(opening, 'courses', out)).toMatchObject({ ok: true, entries: 1 });
    expect(readFileSync(out, 'utf8')).toContain(
      'soil,"Soil science, part 1",,published,2026-03-04,2026-04-05,Dr Rose,"Earth, Lab work",S-1,1200'
    );
  });
});
