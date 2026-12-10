// The Figma access token (#5378): kept in the app's own credential file, never told to the editor, and what the
// service makes of a link, the token and one fetch at a time.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFigmaTokenStore, FIGMA_CREDENTIALS_FILE, type FigmaTokenStore } from '../../src/main/figma/tokens';
import { createFigmaService } from '../../src/main/figma/service';
import { isPrivateFileName } from '../../src/main/project/private-files';
import type { SafeFetch } from '../../src/main/safe-fetch/types';

const TOKEN = 'figd_TestToken-123_abcdefgh';
/** Another whole token, and one for each of several saves. */
const OTHER = 'figd_AnotherToken_0987654321';
const nth = (n: string) => `figd_${n.padEnd(20, 'x')}`;
/** A credential file encrypted while protection was on, read with protection off: locked. */
const LOCKED = JSON.stringify({ encrypted: 'os-keychain', data: Buffer.from('sealed').toString('base64') });
const LINK = 'https://www.figma.com/design/AbCdEf1234567890xyzQRS/Site?node-id=1-2';
let dir = '';
const file = () => join(dir, FIGMA_CREDENTIALS_FILE);
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'so-figma-tokens-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('the Figma token store', () => {
  it('saves, replaces and removes the one token, in a file only its owner reads', async () => {
    const store = createFigmaTokenStore(file);
    expect(await store.token()).toBeNull();
    expect(await store.values()).toEqual([]);
    await store.save(`  ${TOKEN}\n`);
    expect(await store.token()).toBe(TOKEN);
    expect(JSON.parse(readFileSync(file(), 'utf8'))).toEqual({ token: TOKEN });
    if (process.platform !== 'win32') expect(statSync(file()).mode & 0o777).toBe(0o600);
    await store.save(OTHER);
    expect(await store.values()).toEqual([OTHER]);
    expect(JSON.parse(readFileSync(file(), 'utf8'))).toEqual({ token: OTHER });
    if (process.platform !== 'win32') expect(statSync(file()).mode & 0o777).toBe(0o600);
    await store.save(null);
    expect(await store.token()).toBeNull();
    expect(await store.values()).toEqual([]);
    expect(JSON.parse(readFileSync(file(), 'utf8'))).toEqual({});
  });

  it('refuses what isn’t a token, keeping the saved one', async () => {
    const store = createFigmaTokenStore(file);
    await store.save(TOKEN);
    for (const bad of ['', '   ', 'figd_two words_AbCdEfGh', 'figd_line\nbreak_AbCdEfGh', 'x'.repeat(513), 'figd_tab\there_AbCdEfGh'])
      await expect(store.save(bad), JSON.stringify(bad)).rejects.toThrow(/Paste/);
    await expect(store.save('test')).rejects.toThrow(/isn’t a whole Figma access token/);
    expect(await store.token()).toBe(TOKEN);
  });

  it('reads what the last save wrote, saves in order', async () => {
    const store = createFigmaTokenStore(file);
    const saves = [store.save(nth('one')), store.save(nth('two')), store.save(null), store.save(nth('three'))];
    const read = store.token();
    await Promise.all(saves);
    expect(await read).toBe(nth('three'));
  });

  it('says a damaged file is damaged rather than reading it as no token, and lets a new token replace it', async () => {
    const store = createFigmaTokenStore(file);
    for (const text of ['{ nope', '[]', '{"token":5}', '{"token":"a b"}', `{"token":"${OTHER}","extra":1}`]) {
      writeFileSync(file(), text);
      await expect(store.token(), text).rejects.toThrow(/damaged/);
      await expect(store.values()).rejects.toThrow(/damaged/);
    }
    await store.save(TOKEN);
    expect(await store.token()).toBe(TOKEN);
  });

  it('leaves a locked file as it is: no token saved or removed over it', async () => {
    const store = createFigmaTokenStore(file);
    writeFileSync(file(), LOCKED);
    await expect(store.token()).rejects.toThrow(/locked/);
    await expect(store.save(TOKEN)).rejects.toThrow(/locked/);
    await expect(store.save(null)).rejects.toThrow(/locked/);
    expect(readFileSync(file(), 'utf8')).toBe(LOCKED);
  });

  it('is one of the app’s credential files, kept out of every project', () => {
    expect(isPrivateFileName(FIGMA_CREDENTIALS_FILE)).toBe(true);
    expect(isPrivateFileName('figma-credentials (1).json')).toBe(true);
  });
});

describe('the Figma service', () => {
  const FRAME = { type: 'FRAME', name: 'Pricing', children: [] };
  const answering =
    (calls: string[], wait?: Promise<void>, status = 200, signals: AbortSignal[] = []): SafeFetch =>
    async (url, o) => {
      calls.push(`${url} ${o.headers?.['X-Figma-Token']}`);
      if (o.signal) signals.push(o.signal);
      await wait;
      if (status !== 200)
        return { ok: false, code: 'http-status', status, message: 'x', host: 'api.figma.com', redirected: false } as const;
      return {
        ok: true,
        url,
        status: 200,
        contentType: 'application/json',
        sniffed: 'text',
        size: 0,
        redirected: false,
        bytes: Buffer.from(JSON.stringify({ nodes: { '1:2': { document: FRAME } } }))
      };
    };

  it('tells whether a token is saved, never the token', async () => {
    const service = createFigmaService({ store: createFigmaTokenStore(file), fetch: answering([]) });
    expect(await service.tokenStatus()).toEqual({ ok: true, saved: false });
    const saved = await service.setToken(TOKEN);
    expect(saved).toEqual({ ok: true, saved: true });
    expect(JSON.stringify(saved)).not.toContain(TOKEN);
    expect(await service.setToken('two words')).toEqual({ ok: false, message: expect.stringMatching(/on one line/) });
    expect(await service.tokenStatus()).toEqual({ ok: true, saved: true });
    expect(await service.setToken(null)).toEqual({ ok: true, saved: false });
    writeFileSync(file(), '{ nope');
    expect(await service.tokenStatus()).toEqual({ ok: false, message: expect.stringMatching(/damaged/) });
    // A damaged file can be removed; a locked one is left, and says so for a removal.
    expect(await service.setToken(null)).toEqual({ ok: true, saved: false });
    writeFileSync(file(), LOCKED);
    expect(await service.setToken(null)).toEqual({ ok: false, message: expect.stringMatching(/locked/) });
  });

  it('reads the link before anything else, and asks for a token before fetching', async () => {
    const calls: string[] = [];
    const store = createFigmaTokenStore(file);
    let reads = 0;
    const counted = { ...store, token: () => (reads++, store.token()) };
    const service = createFigmaService({ store: counted, fetch: answering(calls) });
    expect(await service.fetchFrame('https://example.com/x')).toMatchObject({ ok: false, problem: 'link' });
    expect(await service.fetchFrame('https://example.com/x', TOKEN)).toMatchObject({ ok: false, problem: 'link' });
    expect(reads).toBe(0);
    expect(await service.fetchFrame(LINK, 'test')).toMatchObject({ ok: false, problem: 'token', message: expect.stringMatching(/whole/) });
    expect(await service.fetchFrame(LINK)).toEqual({
      ok: false,
      problem: 'token',
      message: 'Paste your Figma access token to import from a link.'
    });
    expect(calls).toEqual([]);
    await service.setToken(TOKEN);
    expect(await service.fetchFrame(LINK)).toEqual({ ok: true, node: FRAME });
    expect(calls).toEqual([`https://api.figma.com/v1/files/AbCdEf1234567890xyzQRS/nodes?ids=1%3A2 ${TOKEN}`]);
  });

  it('fetches with a token just typed, and keeps it only once Figma has taken it', async () => {
    const store = createFigmaTokenStore(file);
    await store.save(TOKEN);
    const calls: string[] = [];
    // Refused: the working token stays.
    const refusing = createFigmaService({ store, fetch: answering(calls, undefined, 403) });
    const refused = await refusing.fetchFrame(LINK, `  ${OTHER} `);
    expect(refused).toMatchObject({ ok: false, problem: 'token' });
    expect(refused).not.toHaveProperty('kept');
    expect(calls).toEqual([expect.stringMatching(new RegExp(` ${OTHER}$`))]);
    expect(await store.token()).toBe(TOKEN);
    // Never reached Figma: not kept either.
    const down = createFigmaService({ store, fetch: answering([], undefined, 502) });
    expect(await down.fetchFrame(LINK, OTHER)).toMatchObject({ ok: false, problem: 'network' });
    expect(await store.token()).toBe(TOKEN);
    // Taken, though the frame wasn't found: kept, and the answer says so.
    const missing = createFigmaService({ store, fetch: answering([], undefined, 404) });
    expect(await missing.fetchFrame(LINK, OTHER)).toMatchObject({ ok: false, problem: 'file', kept: true });
    expect(await store.token()).toBe(OTHER);
    // Taken with the frame: kept, and the frame comes back without it.
    await store.save(null);
    const ok = createFigmaService({ store, fetch: answering([]) });
    const got = await ok.fetchFrame(LINK, TOKEN);
    expect(got).toEqual({ ok: true, node: FRAME, kept: true });
    expect(JSON.stringify(got)).not.toContain(TOKEN);
    expect(await store.token()).toBe(TOKEN);
    // With the saved token, nothing is saved or said about keeping.
    expect(await ok.fetchFrame(LINK)).toEqual({ ok: true, node: FRAME });
    // A locked file isn't written over, and the answer says the token wasn't kept; the frame still comes in.
    writeFileSync(file(), LOCKED);
    expect(await ok.fetchFrame(LINK, OTHER)).toEqual({ ok: true, node: FRAME, kept: false });
    expect(readFileSync(file(), 'utf8')).toBe(LOCKED);
  });

  it('never keeps a token typed for a fetch called off, or over a token saved or removed since it began', async () => {
    const store = createFigmaTokenStore(file);
    await store.save(TOKEN);
    // Each save waits its turn here, after Figma has answered, as a slow disk does.
    let release!: () => void;
    let asked = 0;
    const slow = (): FigmaTokenStore => {
      const gate = new Promise<void>((r) => (release = r));
      return { ...store, save: async (t, still) => (asked++, await gate, store.save(t, still)) };
    };
    const settle = async (n: number) => {
      for (let i = 0; i < 10 && asked < n; i++) await new Promise((r) => setTimeout(r, 0));
      expect(asked).toBe(n);
    };
    // Called off once Figma had answered, while its token waited to be saved.
    let service = createFigmaService({ store: slow(), fetch: answering([]) });
    const cancelled = service.fetchFrame(LINK, OTHER);
    await settle(1);
    service.cancelFetch();
    release();
    expect(await cancelled).toMatchObject({ ok: true, kept: false });
    expect(await store.token()).toBe(TOKEN);
    // The saved token removed meanwhile stays removed.
    service = createFigmaService({ store: slow(), fetch: answering([]) });
    const raced = service.fetchFrame(LINK, OTHER);
    await settle(2);
    const removed = service.setToken(null);
    await settle(3);
    release();
    expect(await raced).toMatchObject({ ok: true, kept: false });
    expect(await removed).toEqual({ ok: true, saved: false });
    expect(await store.token()).toBeNull();
  });

  it('calls off the fetch under way, keeping nothing, so another may start at once', async () => {
    const store = createFigmaTokenStore(file);
    const calls: string[] = [];
    const signals: AbortSignal[] = [];
    const service = createFigmaService({ store, fetch: answering(calls, new Promise<void>(() => {}), 200, signals) });
    void service.fetchFrame(LINK, TOKEN);
    for (let i = 0; i < 5 && !signals.length; i++) await new Promise((r) => setTimeout(r, 0));
    service.cancelFetch();
    expect(signals[0].aborted).toBe(true);
    // The guard is free at once, before the first has answered.
    void service.fetchFrame(LINK, TOKEN);
    for (let i = 0; i < 5 && signals.length < 2; i++) await new Promise((r) => setTimeout(r, 0));
    expect(calls).toHaveLength(2);
    expect(signals[1].aborted).toBe(false);
    service.cancelFetch();
    // A token sent with a fetch called off is never kept.
    expect(await store.token()).toBeNull();
  });

  it('fetches one frame at a time', async () => {
    const calls: string[] = [];
    let release!: () => void;
    const wait = new Promise<void>((r) => (release = r));
    const store = createFigmaTokenStore(file);
    await store.save(TOKEN);
    const service = createFigmaService({ store, fetch: answering(calls, wait) });
    const first = service.fetchFrame(LINK);
    for (let i = 0; i < 5 && !calls.length; i++) await new Promise((r) => setTimeout(r, 0));
    expect(calls).toHaveLength(1);
    expect(await service.fetchFrame(LINK)).toMatchObject({ ok: false, problem: 'busy' });
    release();
    expect(await first).toMatchObject({ ok: true });
    expect(await service.fetchFrame(LINK)).toMatchObject({ ok: true });
    expect(calls).toHaveLength(2);
    // Released after a failure too.
    const failing = createFigmaService({ store, fetch: answering(calls, undefined, 500) });
    expect(await failing.fetchFrame(LINK)).toMatchObject({ ok: false, problem: 'network' });
    expect(await failing.fetchFrame(LINK)).toMatchObject({ ok: false, problem: 'network' });
  });

  it('says saved credentials it can’t read are the token’s problem, asking Figma nothing', async () => {
    const calls: string[] = [];
    const service = createFigmaService({ store: createFigmaTokenStore(file), fetch: answering(calls) });
    writeFileSync(file(), '{"token":"a b"}');
    expect(await service.fetchFrame(LINK)).toMatchObject({ ok: false, problem: 'token', message: expect.stringMatching(/damaged/) });
    writeFileSync(file(), LOCKED);
    expect(await service.fetchFrame(LINK)).toMatchObject({ ok: false, problem: 'token', message: expect.stringMatching(/locked/) });
    expect(calls).toEqual([]);
  });
});
