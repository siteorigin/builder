/**
 * A Google Sheet or CSV link as a source (#4556), read by the sync worker through safe-fetch on a network of the test's:
 * Google's export redirect is followed to another server, a sheet that isn't shared says how to share it, nothing on
 * this computer or the local network is ever asked, and a sample shows the table it read.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { runSync, type ImageFetcher } from '../../src/main/sources/run';
import { ADAPTERS } from '../../src/main/sources/adapters';
import type { SyncReply, SyncRequest } from '../../src/main/sources/protocol';
import type { SafeFetch } from '../../src/main/safe-fetch/types';
import { cannedWeb, closeCannedWebs, testNetwork } from './safe-fetch-harness';

afterEach(() => closeCannedWebs());

const ID = '1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-abcd';
const EXPORT = `https://docs.google.com/spreadsheets/d/${ID}/export?format=csv&gid=7`;
const CDN = 'https://doc-0g-1c-sheets.googleusercontent.com/export/abc?format=csv&gid=7';
const STORES =
  'Store ID,Name,Opens,Open late,Site\r\nS-001,Harbour St,2026-01-05,TRUE,https://example.com/harbour\r\nS-002,"Hill, The",2026-02-11,false,\r\n';

const noImages: ImageFetcher = async () => {
  throw new Error('no picture is fetched here');
};

const text = (body: string, status = 200, type = 'text/csv; charset=utf-8') =>
  new Response(body, { status, headers: { 'content-type': type } });

const request = (url: string, more: Partial<SyncRequest> = {}): SyncRequest => ({
  id: 1,
  adapter: 'csv',
  config: { url },
  mapping: { externalId: 'Store ID', title: 'Name' },
  secrets: {},
  known: {},
  mode: 'sample',
  ...more
});

const run = (req: SyncRequest, safeFetch: SafeFetch) => runSync(req, { adapters: ADAPTERS, fetchImage: noImages, safeFetch });
const failure = (r: SyncReply) => (r.ok ? null : { code: r.code, detail: r.detail ?? '' });

describe('a Google Sheet or CSV link as a source (#4556)', () => {
  it('follows Google’s export to where it is sent from, and reads its rows by their columns', async () => {
    const web = await cannedWeb({
      [EXPORT]: () => new Response(null, { status: 307, headers: { location: CDN } }),
      [CDN]: () => text(STORES)
    });
    const r = await run(request(EXPORT), web.fetch);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(web.asked).toEqual([EXPORT, CDN]);
    expect(r.records.map((x) => [x.externalId, x.title])).toEqual([
      ['S-001', 'Harbour St'],
      ['S-002', 'Hill, The']
    ]);
    expect(r.raw?.[0]).toEqual({
      'Store ID': 'S-001',
      Name: 'Harbour St',
      Opens: '2026-01-05',
      'Open late': 'TRUE',
      Site: 'https://example.com/harbour'
    });
    expect(r.table).toEqual({
      delimiter: ',',
      headerRow: 1,
      rows: 2,
      columns: [
        { label: 'Store ID', path: 'Store ID', type: 'text' },
        { label: 'Name', path: 'Name', type: 'text' },
        { label: 'Opens', path: 'Opens', type: 'date' },
        { label: 'Open late', path: 'Open late', type: 'boolean' },
        { label: 'Site', path: 'Site', type: 'url' }
      ]
    });
  });

  it('reads a spreadsheet’s TRUE and FALSE into a true-or-false field', async () => {
    const web = await cannedWeb({ [EXPORT]: () => text(STORES) });
    const r = await run(
      request(EXPORT, { mapping: { externalId: 'Store ID', title: 'Name', values: { late: 'Open late' } }, fields: { late: 'boolean' } }),
      web.fetch
    );
    expect(r.ok && r.records.map((x) => x.values?.late)).toEqual([true, false]);
  });

  it('reads a TSV export by its tabs, and a file written with semicolons by them', async () => {
    const tsv = `https://docs.google.com/spreadsheets/d/${ID}/export?format=tsv`;
    const semi = 'https://data.example.org/menu.csv';
    const web = await cannedWeb({
      [tsv]: () => text('id\ttitle\tprice\na\tSoup, of the day\t4.50\n', 200, 'text/tab-separated-values'),
      [semi]: () => text('id;title;price\r\na;Soup, of the day;4,50\r\n')
    });
    const mapping = { externalId: 'id', title: 'title' };
    const t = await run(request(tsv, { mapping }), web.fetch);
    expect(t.ok && [t.table?.delimiter, t.records[0].title, t.table?.columns[2].type]).toEqual(['\t', 'Soup, of the day', 'number']);
    const s = await run(request(semi, { mapping }), web.fetch);
    expect(s.ok && [s.table?.delimiter, s.records[0].title, s.table?.columns[2].type]).toEqual([';', 'Soup, of the day', 'text']);
  });

  it('says how to share a sheet that sends Google’s sign-in, refuses, or sends a page', async () => {
    const signIn = 'https://accounts.google.com/v3/signin/identifier?continue=x';
    for (const answer of [
      () => new Response(null, { status: 302, headers: { location: signIn } }),
      () => text('', 401),
      () => text('', 403),
      () => text('<!DOCTYPE html><html><body>Sign in</body></html>', 200, 'text/html')
    ]) {
      const web = await cannedWeb({ [EXPORT]: answer, [signIn]: () => text('never asked') });
      expect(failure(await run(request(EXPORT), web.fetch))).toEqual({ code: 'sheet-private', detail: '' });
      // Google's sign-in is never asked.
      expect(web.asked).toEqual([EXPORT]);
      await closeCannedWebs();
    }
  });

  it('says a page or a refusal from any other address in words of its own', async () => {
    const file = 'https://data.example.org/stores.csv';
    const page = await cannedWeb({ [file]: () => text('<html><body>Stores</body></html>', 200, 'text/html') });
    expect(failure(await run(request(file), page.fetch))).toMatchObject({ code: 'failed', detail: expect.stringContaining('a web page') });
    const refused = await cannedWeb({ [file]: () => text('', 403) });
    expect(failure(await run(request(file), refused.fetch))).toMatchObject({
      code: 'failed',
      detail: expect.stringContaining('isn’t public')
    });
  });

  it('never takes part of a file for the whole of it', async () => {
    const web = await cannedWeb({ [EXPORT]: () => text(STORES, 206) });
    expect(failure(await run(request(EXPORT), web.fetch))).toMatchObject({ code: 'failed' });
  });

  it('never asks this computer or the local network, by a name that leads there or a redirect', async () => {
    const lan = testNetwork({ resolve: { 'data.example.org': ['10.0.0.5'] } });
    expect(failure(await run(request('https://data.example.org/stores.csv'), lan.fetch))).toMatchObject({
      code: 'failed',
      detail: expect.stringContaining('private network')
    });
    expect(lan.dialled).toEqual([]);
    const web = await cannedWeb(
      {
        'https://data.example.org/stores.csv': () =>
          new Response(null, { status: 302, headers: { location: 'https://router.example.org/' } })
      },
      { resolve: { 'data.example.org': ['93.184.216.34'], 'router.example.org': ['192.168.1.1'] } }
    );
    expect(failure(await run(request('https://data.example.org/stores.csv'), web.fetch))).toMatchObject({ code: 'failed' });
    expect(web.dialled.map((d) => d.host)).toEqual(['data.example.org']);
    // An address written as one is refused before anything is asked.
    const none = testNetwork();
    expect(failure(await run(request('https://192.168.1.1/stores.csv'), none.fetch))).toMatchObject({ code: 'failed' });
    expect(none.dialled).toEqual([]);
  });

  it('shows the table a failed sample read, so its ID column can be chosen', async () => {
    const web = await cannedWeb({ [EXPORT]: () => text(STORES) });
    const r = await run(request(EXPORT, { mapping: {} }), web.fetch);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.code).toBe('invalid');
    expect(r.table?.columns.map((c) => c.label)).toEqual(['Store ID', 'Name', 'Opens', 'Open late', 'Site']);
    // A sync shows none: only a sample does.
    const synced = await run(request(EXPORT, { mapping: {}, mode: 'sync' }), web.fetch);
    expect(!synced.ok && synced.table).toBeUndefined();
  });

  it('stops a sync on rows with the same ID, or none, so no entry is taken for removed', async () => {
    const same = await cannedWeb({ [EXPORT]: () => text('Store ID,Name\r\nS-1,A\r\nS-1,B\r\n') });
    expect(failure(await run(request(EXPORT, { mode: 'sync' }), same.fetch))).toMatchObject({
      code: 'invalid',
      detail: 'two records have the same ID'
    });
    await closeCannedWebs();
    const blank = await cannedWeb({ [EXPORT]: () => text('Store ID,Name\r\nS-1,A\r\n,B\r\n') });
    expect(failure(await run(request(EXPORT, { mode: 'sync' }), blank.fetch))).toMatchObject({ code: 'invalid' });
  });

  it('stops on a column its mapping reads that the sheet no longer has, even with only its header row', async () => {
    const renamed = await cannedWeb({ [EXPORT]: () => text('Store ID,Name,Telephone\r\nS-1,A,555\r\n') });
    const phone = { externalId: 'Store ID', title: 'Name', values: { phone: 'Phone' } };
    const r = await run(request(EXPORT, { mapping: phone, fields: { phone: 'string' }, mode: 'sync' }), renamed.fetch);
    expect(failure(r)).toEqual({ code: 'invalid', detail: 'the sheet has no column Phone, which its mapping reads' });
    await closeCannedWebs();
    // A sheet with only its header row has no records, and says so only when its columns are the ones read.
    const header = await cannedWeb({
      [EXPORT]: () => text('Store ID,Name\r\n'),
      'https://data.example.org/renamed.csv': () => text('Code,Name\r\n')
    });
    const empty = await run(request(EXPORT, { mode: 'sync' }), header.fetch);
    expect(empty.ok && empty.records).toEqual([]);
    expect(failure(await run(request('https://data.example.org/renamed.csv', { mode: 'sync' }), header.fetch))).toMatchObject({
      code: 'invalid',
      detail: expect.stringContaining('no column Store ID')
    });
  });

  it('refuses a table whose columns can’t be told apart, or that has more rows than a sync reads', async () => {
    const twice = await cannedWeb({ [EXPORT]: () => text('id,title,id\r\n1,a,2\r\n') });
    expect(failure(await run(request(EXPORT), twice.fetch))).toMatchObject({
      code: 'invalid',
      detail: expect.stringContaining('two columns')
    });
    await closeCannedWebs();
    const many = await cannedWeb({
      [EXPORT]: () => text(`id,title\r\n${Array.from({ length: 5001 }, (_, i) => `${i},t`).join('\r\n')}\r\n`)
    });
    expect(failure(await run(request(EXPORT), many.fetch))).toMatchObject({ code: 'too-large' });
  });

  it('lets a converter convert the rows, but never ask the sheet’s server for more', async () => {
    const web = await cannedWeb({ [EXPORT]: () => text(STORES) });
    const convert = await run(
      request(EXPORT, {
        mapping: undefined,
        converter:
          'export function convert(items) { return items.map((i) => ({ externalId: i["Store ID"], title: i.Name.toUpperCase() })); }'
      }),
      web.fetch
    );
    expect(convert.ok && convert.records.map((x) => x.title)).toEqual(['HARBOUR ST', 'HILL, THE']);
    const fetchAll = await run(
      request(EXPORT, {
        mapping: undefined,
        converter:
          'export async function fetchAll(h) { return h.fetchJson("/other"); }\nexport function convert(items) { return items.map((i) => ({ externalId: i.id, title: i.t })); }'
      }),
      web.fetch
    );
    expect(failure(fetchAll)).toMatchObject({ code: 'converter', detail: expect.stringContaining('asks for no more') });
    expect(web.asked).toEqual([EXPORT]);
  });
});
