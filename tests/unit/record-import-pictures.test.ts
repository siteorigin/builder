/**
 * A collection's records whose pictures are given by their web addresses (#5394), imported through the main process:
 * each picture downloaded once through safe fetching (never from this computer or the local network, at any hop),
 * added to the library, and landed with the records as one change; every picture that can't be downloaded named by
 * record and column, with nothing changed; and the pictures, once local, are the site's own files, as an export
 * built offline serves them.
 */
import { EventEmitter } from 'node:events';
import { existsSync, mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { VariantRequest } from '../../src/main/project/media-client';
import type { RecordImportRequest } from '@shared/api';
import type { EditOperation } from '@shared/ops';

const env = vi.hoisted(() => ({ userData: '' }));

class FakeRuntime extends EventEmitter {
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
    if (!this.exited) queueMicrotask(() => this.emit('exit', 0));
    this.exited = true;
    return true;
  }
}

/** The media worker, run in this process by the code the real worker runs. */
class InlineMediaWorker extends EventEmitter {
  postMessage(m: VariantRequest) {
    void import('../../src/main/project/image-variants')
      .then(({ handleVariantRequest }) => handleVariantRequest(m))
      .then((r) => this.emit('message', r));
  }
  kill() {
    return true;
  }
}

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => env.userData, getVersion: () => '0.0.0', getAppPath: () => process.cwd() },
  BrowserWindow: class {},
  shell: { showItemInFolder: () => undefined },
  nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
  dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }), showSaveDialog: async () => ({ canceled: true }) },
  utilityProcess: { fork: (path: string) => (path.endsWith('media-worker.js') ? new InlineMediaWorker() : new FakeRuntime()) }
}));

const { stopMediaWorker } = await import('../../src/main/project/assets');
const { ProjectSession } = await import('../../src/main/project/session');
const { Controller } = await import('../../src/main/controller');
const { createFetchImage } = await import('../../src/main/sources/fetch-image');
const { stageRecordPictures } = await import('../../src/main/record-pictures');
const { createStarterState } = await import('@catalogue/starters');
const { applyOperations } = await import('@pipeline/apply');
const { csvText } = await import('@shared/csv');
const { readCsvTable } = await import('@shared/record-table');
const { generateProject } = await import('@generator/index');
const { publishedState } = await import('@engine/published-state');
const { cannedWeb, closeCannedWebs } = await import('./safe-fetch-harness');

/** A whole PNG of one colour. */
const png = (r: number) =>
  sharp({ create: { width: 64, height: 48, channels: 3, background: { r, g: 80, b: 60 } } })
    .png()
    .toBuffer();

const dirs: string[] = [];
const temp = (name: string) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), `so-record-pictures-${name}-`)));
  dirs.push(d);
  return d;
};
const controllers: Array<InstanceType<typeof Controller>> = [];
beforeEach(() => void (env.userData = temp('userdata')));
afterEach(async () => {
  for (const c of controllers.splice(0)) await c.close();
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
  await closeCannedWebs();
});
afterAll(() => stopMediaWorker());

/** The import's own staging folders, which it removes however it ends (any another run left are not this one's). */
let leftBefore = new Set<string>();
beforeEach(() => void (leftBefore = new Set(staging())));
function staging() {
  return readdirSync(tmpdir()).filter((n) => n.startsWith('siteorigin-record-pictures-') && !leftBefore.has(n));
}

/**
 * A Business site with Courses (records with a photo and a summary, each shown on its page), open, its pictures on
 * the web as `replies` serve them, every host public unless `names` says otherwise.
 */
async function opened(replies: Record<string, () => Response>, names: Record<string, string[]> = {}) {
  const dir = temp('project');
  const site = applyOperations(createStarterState('business', 'Riverside College', false), [
    {
      type: 'collection.create',
      collectionId: 'courses',
      name: 'Courses',
      kind: 'structured',
      hasBody: false,
      pages: { detail: true, archive: true },
      route: '/courses/',
      fields: {
        summary: { type: 'richtext', label: 'Summary', default: [] },
        photo: { type: 'image', label: 'Photo', default: { assetId: null, alt: '' } }
      }
    }
  ] as EditOperation[]).state;
  await (await ProjectSession.create(dir, site)).close();
  const c = new Controller(() => null);
  c.send = () => undefined;
  controllers.push(c);
  expect((await c.trustAndOpen(dir)).ok).toBe(true);
  const net = await cannedWeb(replies, { resolve: (host) => names[host] ?? ['93.184.216.34'] });
  c.remoteImageFetch = createFetchImage(net.fetch);
  const s = c.session!;
  const request = (rows: string[][], more: Partial<RecordImportRequest> = {}): RecordImportRequest => {
    const table = readCsvTable('courses.csv', csvText(rows));
    return {
      opening: c.snapshot()!.workspaceKey,
      requestId: `r-${Math.random()}`,
      collectionId: 'courses',
      table,
      mapping: table.columns.map((col) =>
        col === 'Name' ? 'title' : col === 'Slug' ? 'slug' : col === 'Published' ? 'status' : `field:${col}`
      ),
      existing: 'skip',
      newStatus: 'draft',
      matchItems: true,
      expectedRevision: s.revision,
      label: 'Import 3 courses',
      ...more
    };
  };
  return { c, s, dir, net, request };
}

const image = (bytes: Buffer) => () => new Response(new Uint8Array(bytes), { headers: { 'content-type': 'image/png' } });
const HEADER = ['Name', 'Slug', 'Published', 'summary', 'photo'];

describe('importing records with pictures by their addresses', () => {
  it('downloads each picture once into the library and lands it with the records as one change, undone in one step', async () => {
    const soil = await png(120);
    const clay = await png(200);
    const { c, s, dir, net, request } = await opened({
      'https://cdn.prod.website-files.com/65/soil.png': image(soil),
      'https://framerusercontent.com/images/clay.png': image(clay),
      'https://cdn.example.com/copy-of-it.png': image(soil)
    });
    const before = { revision: s.revision, steps: s.historyInfo().entries.length, assets: Object.keys(s.state.assets.assets).length };
    const r = await c.importRecords(
      request([
        HEADER,
        ['Soil', 'soil', 'published', '<h2>Soil</h2><p>Dig <strong>deep</strong>.</p>', 'https://cdn.prod.website-files.com/65/soil.png'],
        ['Loam', 'loam', 'published', '<p>Both.</p>', 'https://cdn.prod.website-files.com/65/soil.png'],
        ['Clay', 'clay', 'draft', '', 'https://framerusercontent.com/images/clay.png'],
        ['Silt', 'silt', 'draft', '', 'https://cdn.example.com/copy-of-it.png']
      ])
    );
    if (!r.ok) throw new Error(JSON.stringify(r));
    expect([r.creates, r.published, r.updates, r.pictures]).toEqual([4, 2, 0, 2]);
    // Each address asked for once, however many records give it.
    expect(net.asked.filter((u) => u.includes('soil.png'))).toHaveLength(1);
    const entries = Object.values(s.state.collections.courses.entries);
    const photo = (slug: string) => (entries.find((e) => e.slug === slug)!.values!.photo as { assetId: string }).assetId;
    expect(photo('soil')).toBe(photo('loam'));
    // The same picture at another address is the same image in the library.
    expect(photo('silt')).toBe(photo('soil'));
    expect(photo('soil')).not.toBe(photo('clay'));
    for (const slug of ['soil', 'clay']) {
      const asset = s.state.assets.assets[photo(slug)];
      expect(asset).toMatchObject({ kind: 'image', name: slug });
      expect(existsSync(join(dir, asset.file))).toBe(true);
    }
    expect(entries.find((e) => e.slug === 'soil')!.values!.summary).toEqual([
      { type: 'h3', spans: [{ text: 'Soil' }] },
      { type: 'p', spans: [{ text: 'Dig ' }, { text: 'deep', strong: true }, { text: '.' }] }
    ]);
    // One step in History, which takes the records and their pictures back together.
    expect(s.historyInfo().entries.length).toBe(before.steps + 1);
    expect(staging()).toEqual([]);
    await c.undo();
    expect(Object.keys(s.state.collections.courses.entries)).toHaveLength(0);
    expect(Object.keys(s.state.assets.assets)).toHaveLength(before.assets);
  });

  it('serves the pictures from the site’s own files once imported, with nothing left on the web', async () => {
    const { c, s, dir, request } = await opened({ 'https://cdn.prod.website-files.com/65/soil.png': image(await png(90)) });
    const r = await c.importRecords(request([HEADER, ['Soil', 'soil', 'published', '', 'https://cdn.prod.website-files.com/65/soil.png']]));
    expect(r.ok).toBe(true);
    // The site as it is built, with no network: its entry page shows the picture from the project's own files.
    const page = generateProject(publishedState(s.state)).get('src/routes/courses/soil/+page.svelte')!;
    expect(page).not.toContain('website-files.com');
    const files = [...page.matchAll(/\/assets\/[^"'\s,)]+/g)].map((m) => m[0]);
    expect(files.length).toBeGreaterThan(0);
    for (const f of files) expect(existsSync(join(dir, 'static', f)), f).toBe(true);
  });

  it('names every picture it can’t download by record and column, and changes nothing', async () => {
    const { c, s, request } = await opened(
      {
        'https://cdn.example.com/gone.png': () => new Response('gone', { status: 404 }),
        'https://cdn.example.com/page.png': () =>
          new Response('<!doctype html><p>Sign in</p>', { headers: { 'content-type': 'text/html' } }),
        'https://cdn.example.com/moved.png': () =>
          new Response(null, { status: 302, headers: { location: 'http://127.0.0.1/secret.png' } }),
        'https://inside.example.com/a.png': image(Buffer.from('x'))
      },
      { 'inside.example.com': ['10.0.0.8'] }
    );
    const before = { revision: s.revision, steps: s.historyInfo().entries.length };
    const r = await c.importRecords(
      request([
        HEADER,
        ['A', 'a', '', '', 'https://cdn.example.com/gone.png'],
        ['B', 'b', '', '', 'https://cdn.example.com/page.png'],
        ['C', 'c', '', '', 'https://cdn.example.com/moved.png'],
        ['D', 'd', '', '', 'https://inside.example.com/a.png'],
        ['E', 'e', '', '', 'https://cdn.example.com/gone.png']
      ])
    );
    expect(r).toEqual({
      ok: false,
      problems: [
        { message: 'Row 2, photo: cdn.example.com answered 404.', column: 4 },
        { message: 'Row 3, photo: it is not a JPEG, PNG, WebP, GIF, AVIF or SVG picture.', column: 4 },
        { message: 'Row 4, photo: its address leads to this computer or the local network, which is never read.', column: 4 },
        { message: 'Row 5, photo: its address leads to this computer or the local network, which is never read.', column: 4 },
        { message: 'Row 6, photo: cdn.example.com answered 404.', column: 4 }
      ]
    });
    expect([s.revision, s.historyInfo().entries.length]).toEqual([before.revision, before.steps]);
    expect(Object.keys(s.state.collections.courses.entries)).toHaveLength(0);
    expect(staging()).toEqual([]);
  });

  it('lands nothing once the project has changed since the review, or the import is called off', async () => {
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    const bytes = await png(30);
    const { c, s, request } = await opened({
      'https://cdn.example.com/a.png': image(bytes),
      'https://cdn.example.com/slow.png': () =>
        new Response(
          new ReadableStream({
            async start(ctl) {
              await held;
              ctl.enqueue(new Uint8Array(bytes));
              ctl.close();
            }
          }),
          { headers: { 'content-type': 'image/png' } }
        )
    });
    const stale = await c.importRecords(
      request([HEADER, ['A', 'a', '', '', 'https://cdn.example.com/a.png']], { expectedRevision: s.revision - 1 })
    );
    expect(stale).toMatchObject({ ok: false, message: expect.stringContaining('The project changed') });
    const req = request([HEADER, ['Slow', 'slow', '', '', 'https://cdn.example.com/slow.png']]);
    const going = c.importRecords(req);
    await vi.waitFor(() => expect(staging()).toHaveLength(1));
    c.cancelRecordImport(req.requestId);
    expect(await going).toEqual({ ok: false });
    release();
    expect(Object.keys(s.state.collections.courses.entries)).toHaveLength(0);
    expect(Object.keys(s.state.assets.assets).some((id) => s.state.assets.assets[id].name === 'slow')).toBe(false);
    expect(staging()).toEqual([]);
  });

  it('lands nothing when called off as the records are saved', async () => {
    const { c, s, request } = await opened({ 'https://cdn.example.com/a.png': image(await png(40)) });
    const req = request([HEADER, ['A', 'a', '', '', 'https://cdn.example.com/a.png']]);
    const steps = s.historyInfo().entries.length;
    // Cancel pressed once the pictures are in the library, as the change is about to be saved.
    const save = s.apply.bind(s);
    s.apply = ((batch, opts) => {
      c.cancelRecordImport(req.requestId);
      return save(batch, opts);
    }) as typeof s.apply;
    expect(await c.importRecords(req)).toEqual({ ok: false });
    expect(Object.keys(s.state.collections.courses.entries)).toHaveLength(0);
    expect(s.historyInfo().entries.length).toBe(steps);
  });

  it('refuses a request whose table or choices are not a review’s', async () => {
    const { c, request } = await opened({});
    const req = request([HEADER, ['A', 'a', '', '', '']]);
    const refused = { ok: false, message: 'The import can’t be read as the review gave it, so nothing was imported. Review it again.' };
    const at = (column: number, target: string) => req.mapping.map((t, i) => (i === column ? target : t));
    expect(await c.importRecords({ ...req, mapping: req.mapping.slice(1) })).toEqual(refused);
    expect(await c.importRecords({ ...req, mapping: at(3, 'field:titel') })).toEqual(refused);
    expect(await c.importRecords({ ...req, mapping: at(3, 'title') })).toEqual(refused);
    expect(await c.importRecords({ ...req, table: { ...req.table, rows: [[...req.table.rows[0], 'one more']] } })).toEqual(refused);
    expect(await c.importRecords({ ...req, collectionId: 'constructor' })).toEqual(refused);
    // Larger than any file the reader takes.
    const huge = req.table.rows[0].map((v, i) => (i === 3 ? 'x'.repeat(13_000_000) : v));
    expect(await c.importRecords({ ...req, table: { ...req.table, rows: [huge] } })).toEqual(refused);
    expect(await c.importRecords(req)).toMatchObject({ ok: true, creates: 1 });
  });

  it('counts every answer against what one import downloads, a picture or not', async () => {
    const net = await cannedWeb({ '*': () => new Response('x'.repeat(600), { headers: { 'content-type': 'text/html' } }) });
    const got = await stageRecordPictures(
      ['https://a.example.com/1.png', 'https://a.example.com/2.png', 'https://a.example.com/3.png'],
      temp('stage'),
      new AbortController().signal,
      { fetchImage: createFetchImage(net.fetch), maxBytes: 1000 }
    );
    expect(got.stopped).toBe('too-large');
    expect(got.staged.size).toBe(0);
  });

  it('leaves an entry whose picture is already the one the file gives as it is, its description kept', async () => {
    const bytes = await png(60);
    const { c, s, request } = await opened({ 'https://cdn.example.com/a.png': image(bytes) });
    expect((await c.importRecords(request([HEADER, ['A', 'a', '', '', 'https://cdn.example.com/a.png']]))).ok).toBe(true);
    const entry = Object.values(s.state.collections.courses.entries)[0];
    const assetId = (entry.values!.photo as { assetId: string }).assetId;
    expect(
      (
        await c.apply({
          operations: [
            { type: 'entry.update', collectionId: 'courses', entryId: entry.id, values: { photo: { assetId, alt: 'Soil in hand' } } }
          ]
        })
      ).ok
    ).toBe(true);
    const steps = s.historyInfo().entries.length;
    const again = await c.importRecords(request([HEADER, ['A', 'a', '', '', 'https://cdn.example.com/a.png']], { existing: 'update' }));
    if (!again.ok) throw new Error(JSON.stringify(again));
    expect([again.creates, again.updates, again.pictures]).toEqual([0, 0, 0]);
    expect(s.state.collections.courses.entries[entry.id].values!.photo).toEqual({ assetId, alt: 'Soil in hand' });
    expect(s.historyInfo().entries.length).toBe(steps);
  });

  it('names an entry made here by its slug when a record changes only its picture, so a new title leaves it (#6936)', async () => {
    const bytes = await png(60);
    const { c, s, request } = await opened({ 'https://cdn.example.com/a.png': image(bytes) });
    expect(
      (await c.apply({ operations: [{ type: 'entry.create', collectionId: 'courses', entryId: 'en_made00000001', title: 'A' }] })).ok
    ).toBe(true);
    expect(s.state.collections.courses.entries.en_made00000001.slug).toBe('a');
    const r = await c.importRecords(request([HEADER, ['A', 'a', '', '', 'https://cdn.example.com/a.png']], { existing: 'update' }));
    expect(r).toMatchObject({ ok: true, creates: 0, updates: 1 });
    expect(
      (await c.apply({ operations: [{ type: 'entry.update', collectionId: 'courses', entryId: 'en_made00000001', title: 'Another' }] })).ok
    ).toBe(true);
    expect(s.state.collections.courses.entries.en_made00000001.slug).toBe('a');
  });
});
