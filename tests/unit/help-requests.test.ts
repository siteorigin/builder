/**
 * The editor's Help requests (#5805), from the preload's bridge through the IPC boundary to the app's one Help service
 * and its search thread: browsing and searching answer before any theme is verified, outside the project open, and say
 * apart a search with no match, a section that isn't there and Help that can't be read. A request that isn't one is
 * refused before anything runs, without repeating what was typed; and a search given up, or whose page has gone,
 * neither answers with hits nor holds up the next.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { IpcMainInvokeEvent } from 'electron';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HELP_REF_MAX } from '@shared/help-docs/ref';
import { searchHelp } from '@shared/help-docs/search';
import { HELP_QUERY_MAX, type HelpSearchHit } from '@shared/help-docs/types';
import { IpcPayloadError } from '@shared/ipc-contract';
import { loadHelpEngine } from '../../src/main/help/engine';
import { createHelpRequests } from '../../src/main/help/requests';
import { createHelpService, HELP_SEARCH_QUEUE_LIMIT, type HelpService } from '../../src/main/help/service';
import { createHandle } from '../../src/main/ipc-handle';
import { createBridge } from '../../src/preload/bridge';
import { HELP_BUNDLE, HELP_VERSION, helpFiles } from './helpers/help-bundle';
import { HelpThread } from './helpers/help-thread';
import { mainSource } from './helpers/main-source';

const tick = () => new Promise((resolve) => setImmediate(resolve));
const services: HelpService[] = [];
afterEach(() => {
  for (const s of services.splice(0)) s.stop();
});

/** The bridge's Help over the app's own boundary and service, the theme packs never verified and a project open. */
function app() {
  const files = new Map(Object.entries(helpFiles()).map(([name, text]) => [join('/help', name), text]));
  const readText = async (path: string) => {
    const text = files.get(path);
    if (text === undefined) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
    return text;
  };
  const threads: HelpThread[] = [];
  const control = { hold: false };
  const spawn = vi.fn(() => {
    const thread = new HelpThread((resources) => loadHelpEngine(resources, { readText }));
    thread.holdReplies = control.hold;
    threads.push(thread);
    return thread;
  });
  const service = createHelpService({ resources: { dir: '/help', appVersion: HELP_VERSION }, spawn, readText });
  services.push(service);
  const requests = createHelpRequests(service);

  const listeners = new Map<string, (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown>();
  const trace: string[] = [];
  const sender = { editor: true };
  const admit = vi.fn(
    () =>
      <T>(run: () => T) =>
        run()
  );
  const after = vi.fn(() => new Promise<never>(() => undefined));
  const handle = createHandle({
    ipcMain: { handle: (channel: string, listener: never) => void listeners.set(channel, listener) } as never,
    authorize: () => {
      if (!sender.editor) throw new Error('Unauthorized sender');
    },
    after,
    trace: (area, message) => void trace.push(`${area}: ${message}`),
    traced: String,
    quiet: new Set(),
    admit
  });
  const always = { anytime: true, deviceOnly: true };
  handle('help:list', (locale) => requests.list(locale), always);
  handle('help:read', (ref, locale) => requests.read(ref, locale), always);
  handle('help:search', (request) => requests.search(request), always);
  handle('help:cancelSearch', (requestId) => requests.cancelSearch(requestId), always);
  const help = createBridge(async (channel, ...args) => listeners.get(channel)!({} as IpcMainInvokeEvent, ...args)).namespace('help');
  return { help, requests, service, files, threads, spawn, control, trace, sender, admit, after };
}

const ask = (requestId: string, text: string, extra: object = {}) => ({ requestId, text, locale: 'en' as const, ...extra });
const found = (text: string) => ({ status: 'ok', hits: searchHelp(HELP_BUNDLE, { text, locale: 'en' }) });

describe('browsing and searching Help from the editor', () => {
  it('answers before the themes are verified and outside the project, starting a thread only to search', async () => {
    const { help, spawn, admit, after } = app();
    const listed = await help.list('ar');
    if (listed.status !== 'ok') throw new Error(listed.status);
    expect(listed.sections.map((s) => s.ref)).toEqual(HELP_BUNDLE.catalogue.sections.map((s) => s.ref));
    // Every section listed opens by the reference it is listed with.
    for (const { ref } of listed.sections) await expect(help.read(ref, 'ar')).resolves.toMatchObject({ status: 'ok', section: { ref } });
    await expect(help.read('importing.wordpress#existing-project', 'ar')).resolves.toMatchObject({
      section: { heading: 'الاستيراد إلى هذا المشروع', locale: 'ar' }
    });
    expect(spawn).not.toHaveBeenCalled();

    const answer = await help.search(ask('a', 'wordpress'));
    expect(answer).toEqual(found('wordpress'));
    expect(answer.status === 'ok' && answer.hits.length).toBeGreaterThan(1);
    await expect(help.search(ask('b', 'wordpress', { limit: 1 }))).resolves.toMatchObject({ hits: [{ rank: 1 }] });
    await expect(help.search(ask('c', 'wordpress', { limit: 10 }))).resolves.toEqual(found('wordpress'));
    // In the locale asked for: words only the Arabic article has.
    const arabic = await help.search({ ...ask('d', 'ووردبريس'), locale: 'ar' });
    expect(arabic).toEqual({ status: 'ok', hits: searchHelp(HELP_BUNDLE, { text: 'ووردبريس', locale: 'ar' }) });
    expect(arabic).toMatchObject({ hits: [{ articleTitle: 'استيراد موقع ووردبريس' }] });
    expect(spawn).toHaveBeenCalledTimes(1);
    expect(after).not.toHaveBeenCalled();
    expect(admit).not.toHaveBeenCalled();
  });

  it('says apart no match, a section that isn’t there, and Help that can’t be read, and recovers', async () => {
    const { help, files } = app();
    await expect(help.search(ask('a', 'zxqvbnm'))).resolves.toEqual({ status: 'ok', hits: [] });
    await expect(help.search(ask('b', '?!'))).resolves.toEqual({ status: 'ok', hits: [] });
    await expect(help.read('importing.wordpress#gone', 'en')).resolves.toEqual({ status: 'missing', ref: 'importing.wordpress#gone' });
    const manifest = join('/help', 'manifest.json');
    const text = files.get(manifest)!;
    files.delete(manifest);
    await expect(help.list('en')).resolves.toEqual({ status: 'unavailable' });
    await expect(help.read('importing.wordpress', 'en')).resolves.toEqual({ status: 'unavailable' });
    files.set(manifest, text);
    await expect(help.list('en')).resolves.toMatchObject({ status: 'ok' });
  });

  it('says a search can’t be made while its index is missing, browsing all the same, and searches once it is back', async () => {
    const { help, files } = app();
    const index = join('/help', 'index.json');
    const text = files.get(index)!;
    files.delete(index);
    await expect(help.search(ask('a', 'wordpress'))).resolves.toEqual({ status: 'unavailable' });
    await expect(help.read('importing.wordpress', 'en')).resolves.toMatchObject({ status: 'ok' });
    files.set(index, text);
    await expect(help.search(ask('a', 'wordpress'))).resolves.toEqual(found('wordpress'));
  });
});

describe('a Help request that isn’t one', () => {
  it('is refused before anything runs, and nothing typed is repeated or traced', async () => {
    const { help, service, trace } = app();
    const asked = [vi.spyOn(service, 'list'), vi.spyOn(service, 'read'), vi.spyOn(service, 'search')];
    const secret = 'my private question';
    const bad: Array<() => Promise<unknown>> = [
      () => help.list('fr' as never),
      () => help.list(undefined as never),
      () => help.read('importing.wordpress', 'system' as never),
      ...['', '../../etc/passwd', '/help/content.json', 'file:///etc/passwd', 'https://example.com', 'a#b#c', 'A.b', 7, null].map(
        (ref) => () => help.read(ref as never, 'en')
      ),
      () => help.read('a'.repeat(HELP_REF_MAX + 1), 'en'),
      () => help.search(secret as never),
      () => help.search(ask('', secret)),
      () => help.search(ask('i'.repeat(101), secret)),
      () => help.search({ text: secret, locale: 'en' } as never),
      () => help.search({ ...ask('a', secret), locale: 'xx' as never }),
      () => help.search({ ...ask('a', secret), text: 7 as never }),
      () => help.search(ask('a', '')),
      () => help.search(ask('a', ' \n ')),
      () => help.search(ask('a', secret.padEnd(HELP_QUERY_MAX + 1, '.'))),
      ...[0, 11, 1.5, -1, Number.NaN, Infinity, '3'].map((limit) => () => help.search(ask('a', secret, { limit }))),
      () => help.cancelSearch(7 as never),
      () => help.cancelSearch(''),
      () => help.cancelSearch('i'.repeat(101))
    ];
    for (const send of bad) {
      const refusal = await send().then(
        () => null,
        (e: unknown) => e
      );
      expect(refusal, String(send)).toBeInstanceOf(IpcPayloadError);
      expect(String(refusal)).not.toContain(secret);
    }
    for (const spy of asked) expect(spy).not.toHaveBeenCalled();
    // As long as a search may be is a search.
    await expect(help.search(ask('a', secret.padEnd(HELP_QUERY_MAX, '.')))).resolves.toMatchObject({ status: 'ok' });
    expect(trace.length).toBeGreaterThan(bad.length);
    expect(trace.join('\n')).not.toContain(secret);
  });

  it('is refused from anywhere but the editor’s page', async () => {
    const { help, sender, service } = app();
    const list = vi.spyOn(service, 'list');
    sender.editor = false;
    await expect(help.list('en')).rejects.toThrow('Unauthorized sender');
    await expect(help.search(ask('a', 'wordpress'))).rejects.toThrow('Unauthorized sender');
    expect(list).not.toHaveBeenCalled();
  });
});

describe('a search under way', () => {
  it('given up, answers cancelled at once, and a later one gets its own hits alone', async () => {
    const { help, control, threads } = app();
    control.hold = true;
    const slow = help.search(ask('a', 'wordpress'));
    await tick();
    await expect(help.cancelSearch('a')).resolves.toBe(true);
    await expect(slow).resolves.toEqual({ status: 'cancelled' });
    await expect(help.cancelSearch('a')).resolves.toBe(false);
    // Its ID is free again, though the thread is still at the search given up.
    const later = help.search(ask('a', 'backup'));
    await tick();
    threads[0].holdReplies = false;
    threads[0].release();
    await expect(later).resolves.toEqual(found('backup'));
    expect(threads).toHaveLength(1);
  });

  it('given up as its hits arrive, still answers cancelled', async () => {
    let answer!: (hits: HelpSearchHit[]) => void;
    const requests = createHelpRequests({
      list: vi.fn(),
      read: vi.fn(),
      search: () => new Promise((resolve) => (answer = resolve))
    });
    const asked = requests.search(ask('a', 'wordpress'));
    answer(searchHelp(HELP_BUNDLE, { text: 'wordpress', locale: 'en' }));
    // Found, and given up before the answer has left.
    expect(requests.cancelSearch('a')).toBe(true);
    await expect(asked).resolves.toEqual({ status: 'cancelled' });
  });

  it('keeps its ID, and one asked while the line is full is told so', async () => {
    const { help, control, threads } = app();
    control.hold = true;
    const first = help.search(ask('a', 'wordpress'));
    await tick();
    await expect(help.search(ask('a', 'backup'))).resolves.toEqual({ status: 'busy' });
    const waiting = Array.from({ length: HELP_SEARCH_QUEUE_LIMIT }, (_, i) => help.search(ask(`w${i}`, `pictures ${i}`)));
    await expect(help.search(ask('z', 'backup'))).resolves.toEqual({ status: 'busy' });
    threads[0].holdReplies = false;
    threads[0].release();
    await expect(first).resolves.toEqual(found('wordpress'));
    for (const a of await Promise.all(waiting)) expect(a.status).toBe('ok');
  });

  it('ends with the page that asked: the next page’s searches have its IDs and its places in line', async () => {
    const { help, requests, control, threads } = app();
    control.hold = true;
    const old = Array.from({ length: HELP_SEARCH_QUEUE_LIMIT + 1 }, (_, i) => help.search(ask(`${i}`, `wordpress ${i}`)));
    await tick();
    requests.releaseAll();
    // The new page counts its own searches from 0 too, and asks before the old ones have settled.
    const fresh = help.search(ask('0', 'backup'));
    for (const a of await Promise.all(old)) expect(a).toEqual({ status: 'cancelled' });
    // The old search's end leaves the new one by that ID alone: it can still be given up.
    await expect(help.search(ask('0', 'pictures'))).resolves.toEqual({ status: 'busy' });
    threads[0].holdReplies = false;
    threads[0].release();
    await expect(fresh).resolves.toEqual(found('backup'));
  });

  it('is cancelled by quitting, and nothing is read or searched after', async () => {
    const { help, service, control, spawn } = app();
    control.hold = true;
    const open = help.search(ask('a', 'wordpress'));
    await tick();
    service.stop();
    await expect(open).resolves.toEqual({ status: 'cancelled' });
    await expect(help.search(ask('b', 'wordpress'))).resolves.toEqual({ status: 'cancelled' });
    await expect(help.list('en')).resolves.toEqual({ status: 'unavailable' });
    expect(spawn).toHaveBeenCalledTimes(1);
  });
});

describe('the app’s own Help', () => {
  const main = mainSource();
  it('is one service, stopped on quit, whose searches end with the editor’s page', () => {
    expect(main.match(/\bcreateHelpService\(/g)).toHaveLength(1);
    const index = readFileSync('src/main/index.ts', 'utf8');
    const at = index.indexOf("app.on('will-quit'");
    expect(at).toBeGreaterThan(0);
    const quit = index.slice(at, index.indexOf('\n});', at));
    expect(quit).toContain('help.stop();');
    for (const event of ['render-process-gone', 'did-navigate', 'closed']) {
      const at = main.search(
        new RegExp(`self\\.(webContents\\.)?on\\('${event}', \\([^)]*\\) => \\{\\n[^]{0,2500}?\\n    helpRequests\\.releaseAll\\(\\);`)
      );
      expect(at, event).toBeGreaterThan(0);
    }
  });

  it('answers every request at once and outside the project open', () => {
    for (const method of ['list', 'read', 'search', 'cancelSearch'])
      expect(main).toMatch(new RegExp(`handle\\('help:${method}', [^;]*\\{ anytime: true, deviceOnly: true \\}\\);`));
  });
});
