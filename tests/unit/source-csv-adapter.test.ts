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
import { syncFailureMessage } from '../../src/main/sources/client';
import { cannedWeb, closeCannedWebs, testNetwork } from './safe-fetch-harness';

afterEach(() => closeCannedWebs());

const ID = '1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-abcd';
const EXPORT = `https://docs.google.com/spreadsheets/d/${ID}/export?format=csv&gid=7`;
const CDN = 'https://doc-0g-1c-sheets.googleusercontent.com/export/abc?format=csv&gid=7';
const STORES =
  'Store ID,Name,Opens,Open late,Site\r\nS-001,Harbour St,2026-01-05,TRUE,https://example.com/harbour\r\nS-002,"Hill, The",2026-02-11,FALSE,\r\n';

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
    expect(r.raw?.[1]).toEqual({ 'Store ID': 'S-002', Name: 'Hill, The', Opens: '2026-02-11', 'Open late': 'FALSE', Site: '' });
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

  it('reads a blank cell of a typed field as no value, and still says one that isn’t of its type', async () => {
    const mapping = { externalId: 'id', title: 'title', values: { price: 'price' } };
    const web = await cannedWeb({ [EXPORT]: () => text('id,title,price\r\n1,One,12\r\n2,Two,\r\n') });
    const r = await run(request(EXPORT, { mapping, fields: { price: 'number' } }), web.fetch);
    expect(r.ok && r.records.map((x) => x.values?.price)).toEqual([12, undefined]);
    await closeCannedWebs();
    const wrong = await cannedWeb({ [EXPORT]: () => text('id,title,price\r\n1,One,twelve\r\n') });
    expect(failure(await run(request(EXPORT, { mapping, fields: { price: 'number' } }), wrong.fetch))).toMatchObject({
      code: 'invalid',
      detail: expect.stringContaining('is not')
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
    await closeCannedWebs();
    // What the address says wins over what the first row looks like: a TSV export whose header holds commas, and
    // Google's CSV export (always commas) whose header holds semicolons.
    const said = await cannedWeb({
      [tsv]: () => text('id\ttitle\tnotes, and more, and more, and more\na\tSoup\tx\n', 200, 'text/plain'),
      [EXPORT]: () => text('id,title,Hours;note;zone;days\r\na,Soup,9-5;x;y;z\r\n')
    });
    const tabs = await run(request(tsv, { mapping }), said.fetch);
    expect(tabs.ok && [tabs.table?.delimiter, tabs.table?.columns.length]).toEqual(['\t', 3]);
    const commas = await run(request(EXPORT, { mapping }), said.fetch);
    expect(commas.ok && [commas.table?.delimiter, commas.records[0].title]).toEqual([',', 'Soup']);
    await closeCannedWebs();
    // Where a link led says so too.
    const short = 'https://data.example.org/menu';
    const led = await cannedWeb({
      [short]: () => new Response(null, { status: 302, headers: { location: 'https://files.example.org/menu.tsv' } }),
      'https://files.example.org/menu.tsv': () => text('id\ttitle\tnotes, and more, and more, and more\na\tSoup\tx\n', 200, 'text/plain')
    });
    const followed = await run(request(short, { mapping }), led.fetch);
    expect(followed.ok && [followed.table?.delimiter, followed.records[0].title]).toEqual(['\t', 'Soup']);
  });

  it('reads a file in the encoding it says, or by its byte order mark, and never guesses at one it can’t read', async () => {
    const latin = Buffer.from('id,title\r\ncaf\xe9,Caf\xe9\r\n', 'latin1');
    const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('id,title\r\nü,Über\r\n', 'utf16le')]);
    const web = await cannedWeb({
      'https://data.example.org/latin.csv': () => new Response(latin, { headers: { 'content-type': 'text/csv; charset=windows-1252' } }),
      'https://data.example.org/utf16.csv': () => new Response(utf16, { headers: { 'content-type': 'text/csv' } }),
      'https://data.example.org/stores.csv': () => new Response(latin, { headers: { 'content-type': 'text/csv' } })
    });
    const mapping = { externalId: 'id', title: 'title' };
    const declared = await run(request('https://data.example.org/latin.csv', { mapping }), web.fetch);
    expect(declared.ok && declared.records[0].externalId).toBe('café');
    const marked = await run(request('https://data.example.org/utf16.csv', { mapping }), web.fetch);
    expect(marked.ok && marked.records[0].title).toBe('Über');
    // Undeclared and not UTF-8: an ID read as other characters would be another entry.
    expect(failure(await run(request('https://data.example.org/stores.csv', { mapping }), web.fetch))).toMatchObject({
      code: 'invalid',
      detail: expect.stringContaining('CSV UTF-8')
    });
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
    // Said in words that tell the author what to do, in a Test and in a sync's status.
    expect(syncFailureMessage('Stores', 'sheet-private')).toContain('set General access to “Anyone with the link” with the Viewer role');
    // Google's refusal where a link redirected to its export, and its page sent as one, whatever comes first.
    const alias = 'https://data.example.org/stores';
    const via = await cannedWeb({
      [alias]: () => new Response(null, { status: 302, headers: { location: CDN } }),
      [CDN]: () => text('', 403),
      [EXPORT]: () => text(`<!-- ${'x'.repeat(5000)} --><html><body>Sign in</body></html>`, 200, 'text/html; charset=utf-8')
    });
    expect(failure(await run(request(alias), via.fetch))).toMatchObject({ code: 'sheet-private' });
    expect(failure(await run(request(EXPORT), via.fetch))).toMatchObject({ code: 'sheet-private' });
    await closeCannedWebs();
    // Google's error in tags, sent as plain text, is never a table.
    const denied = await cannedWeb({
      [EXPORT]: () => text('<?xml version="1.0"?><Error><Code>AccessDenied</Code></Error>', 200, 'text/plain')
    });
    expect(failure(await run(request(EXPORT), denied.fetch))).toMatchObject({ code: 'sheet-private' });
  });

  it('reads a file whose address only looks like a sign-in, on a port of its own, or whose header starts like a tag', async () => {
    const odd = 'https://data.example.org:8443/ServiceLogin/report.csv';
    for (const type of ['text/csv', 'text/plain']) {
      await closeCannedWebs();
      const web = await cannedWeb({ [odd]: () => text('<Name>,id,title\r\nx,1,One\r\n', 200, type) });
      const r = await run(request(odd, { mapping: { externalId: 'id', title: 'title' } }), web.fetch);
      expect(r.ok && r.records[0].title, type).toBe('One');
    }
  });

  it('says a page or a refusal from any other address in words of its own', async () => {
    const file = 'https://data.example.org/stores.csv';
    for (const type of ['text/html', 'text/plain']) {
      await closeCannedWebs();
      const page = await cannedWeb({ [file]: () => text('<html><body>Stores</body></html>', 200, type) });
      expect(failure(await run(request(file), page.fetch)), type).toMatchObject({
        code: 'failed',
        detail: expect.stringContaining('a web page')
      });
    }
    for (const status of [401, 403]) {
      await closeCannedWebs();
      const refused = await cannedWeb({ [file]: () => text('', status) });
      expect(failure(await run(request(file), refused.fetch))).toEqual({
        code: 'failed',
        detail: `the server answered ${status}, so the file isn’t public`
      });
    }
  });

  it('never takes part of a file for the whole of it', async () => {
    const file = 'https://data.example.org/stores.csv';
    const web = await cannedWeb({ [file]: () => text('Store ID,Name\r\nS-001,Harbour St\r\n', 206) });
    expect(failure(await run(request(file, { mode: 'sync' }), web.fetch))).toEqual({
      code: 'failed',
      detail: 'the server answered 206, not with the whole file'
    });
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
    expect(failure(await run(request(EXPORT, { mode: 'sync' }), blank.fetch))).toMatchObject({
      code: 'invalid',
      detail: expect.stringContaining('no ID')
    });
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
    // Its ID and title there, but not a field's column.
    expect(failure(await run(request(EXPORT, { mapping: phone, fields: { phone: 'string' }, mode: 'sync' }), header.fetch))).toEqual({
      code: 'invalid',
      detail: 'the sheet has no column Phone, which its mapping reads'
    });
  });

  it('refuses a table whose columns can’t be told apart, or that has more rows than a sync reads', async () => {
    const twice = await cannedWeb({ [EXPORT]: () => text('id,title,id\r\n1,a,2\r\n') });
    expect(failure(await run(request(EXPORT), twice.fetch))).toMatchObject({
      code: 'invalid',
      detail: expect.stringContaining('two columns')
    });
    await closeCannedWebs();
    const most = await cannedWeb({
      [EXPORT]: () => text(`id,title\r\n${Array.from({ length: 5000 }, (_, i) => `${i},t`).join('\r\n')}\r\n`)
    });
    const whole = await run(request(EXPORT, { mapping: { externalId: 'id', title: 'title' }, mode: 'sync' }), most.fetch);
    expect(whole.ok && whole.records.length).toBe(5000);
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
    expect(failure(fetchAll)).toMatchObject({ code: 'converter', detail: expect.stringContaining('take out its fetchAll') });
    // One that reads nothing at all would read as every entry removed.
    const none = await run(
      request(EXPORT, {
        mapping: undefined,
        mode: 'sync',
        converter: 'export async function fetchAll() { return []; }\nexport function convert(items) { return items; }'
      }),
      web.fetch
    );
    expect(failure(none)).toMatchObject({ code: 'converter', detail: expect.stringContaining('take out its fetchAll') });
    // A script that can't be read is said as one, not as one reading its own way.
    const broken = await run(
      request(EXPORT, { mapping: undefined, converter: '// fetchAll\nexport function convert(items) { return items' }),
      web.fetch
    );
    expect(failure(broken)?.detail).not.toContain('fetchAll');
    // However it is spelled.
    const escaped = await run(
      request(EXPORT, {
        mapping: undefined,
        mode: 'sync',
        converter: 'export async function f\\u0065tchAll() { return []; }\nexport function convert(items) { return items; }'
      }),
      web.fetch
    );
    expect(failure(escaped)).toMatchObject({ code: 'converter', detail: expect.stringContaining('take out its fetchAll') });
    expect(web.asked).toEqual([EXPORT]);
  });
});
