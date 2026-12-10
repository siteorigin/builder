// The Figma access token (#5378): kept in the app's own credential file, never told to the editor, and what the
// service makes of a link, the token and one fetch at a time.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFigmaTokenStore, FIGMA_CREDENTIALS_FILE } from '../../src/main/figma/tokens';
import { createFigmaService } from '../../src/main/figma/service';
import { isPrivateFileName } from '../../src/main/project/private-files';
import type { SafeFetch } from '../../src/main/safe-fetch/types';

const TOKEN = 'figd_TestToken-123_abc';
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
    await store.save('figd_another');
    expect(await store.values()).toEqual(['figd_another']);
    await store.save(null);
    expect(await store.token()).toBeNull();
    expect(await store.values()).toEqual([]);
  });

  it('refuses what isn’t a token, keeping the saved one', async () => {
    const store = createFigmaTokenStore(file);
    await store.save(TOKEN);
    for (const bad of ['', '   ', 'two words', 'line\nbreak', 'x'.repeat(513), 'tab\there'])
      await expect(store.save(bad), JSON.stringify(bad)).rejects.toThrow(/Paste/);
    expect(await store.token()).toBe(TOKEN);
  });

  it('reads what the last save wrote, saves in order', async () => {
    const store = createFigmaTokenStore(file);
    const saves = [store.save('figd_one'), store.save('figd_two'), store.save(null), store.save('figd_three')];
    const read = store.token();
    await Promise.all(saves);
    expect(await read).toBe('figd_three');
  });

  it('says a damaged file is damaged rather than reading it as no token, and lets a new token replace it', async () => {
    const store = createFigmaTokenStore(file);
    for (const text of ['{ nope', '[]', '{"token":5}', '{"token":"a b"}', '{"token":"figd_x","extra":1}']) {
      writeFileSync(file(), text);
      await expect(store.token(), text).rejects.toThrow(/damaged/);
      await expect(store.values()).rejects.toThrow(/damaged/);
    }
    await store.save(TOKEN);
    expect(await store.token()).toBe(TOKEN);
  });

  it('is one of the app’s credential files, kept out of every project', () => {
    expect(isPrivateFileName(FIGMA_CREDENTIALS_FILE)).toBe(true);
    expect(isPrivateFileName('figma-credentials (1).json')).toBe(true);
  });
});

describe('the Figma service', () => {
  const FRAME = { type: 'FRAME', name: 'Pricing', children: [] };
  const answering =
    (calls: string[], wait?: Promise<void>): SafeFetch =>
    async (url, o) => {
      calls.push(`${url} ${o.headers?.['X-Figma-Token']}`);
      await wait;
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
  });

  it('reads the link before anything else, and asks for a token before fetching', async () => {
    const calls: string[] = [];
    const service = createFigmaService({ store: createFigmaTokenStore(file), fetch: answering(calls) });
    expect(await service.fetchFrame('https://example.com/x')).toMatchObject({ ok: false, problem: 'link' });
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

  it('fetches one frame at a time', async () => {
    const calls: string[] = [];
    let release!: () => void;
    const wait = new Promise<void>((r) => (release = r));
    const store = createFigmaTokenStore(file);
    await store.save(TOKEN);
    const service = createFigmaService({ store, fetch: answering(calls, wait) });
    const first = service.fetchFrame(LINK);
    expect(await service.fetchFrame(LINK)).toMatchObject({ ok: false, problem: 'busy' });
    release();
    expect(await first).toMatchObject({ ok: true });
    expect(await service.fetchFrame(LINK)).toMatchObject({ ok: true });
    expect(calls).toHaveLength(2);
  });

  it('says saved credentials it can’t read are the token’s problem', async () => {
    writeFileSync(file(), '{"token":"a b"}');
    const service = createFigmaService({ store: createFigmaTokenStore(file), fetch: answering([]) });
    expect(await service.fetchFrame(LINK)).toMatchObject({ ok: false, problem: 'token', message: expect.stringMatching(/damaged/) });
  });
});
