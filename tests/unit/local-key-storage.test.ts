/** The local server's key as stored by the main process: a cloud provider's key is refused before anything is written. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const env = vi.hoisted(() => ({ userData: '' }));
vi.mock('electron', () => ({ app: { isPackaged: true, getPath: () => env.userData, getVersion: () => '1.0.0' } }));

import { getKey, keyValues, localEndpoint, setKey } from '../../src/main/settings';

beforeEach(() => {
  env.userData = mkdtempSync(join(tmpdir(), 'so-keys-'));
});
afterEach(() => rmSync(env.userData, { recursive: true, force: true }));

const file = () => join(env.userData, 'api-keys.json');
/** Fake keys at the length real ones have. */
const OPENAI = `sk-proj-${'Ab3_dE6-gH9'.repeat(5)}`;
const ANTHROPIC = `sk-ant-api03-${'Ab3_dE6-gH9'.repeat(5)}`;

describe('the local server key', () => {
  it('refuses a cloud key and keeps the saved key exactly as it was', async () => {
    await setKey('local', 'local-secret');
    const before = readFileSync(file(), 'utf8');
    await expect(setKey('local', OPENAI)).rejects.toThrow(/OpenAI API key/);
    await expect(setKey('local', ` ${ANTHROPIC} `)).rejects.toThrow(/Anthropic API key/);
    expect(readFileSync(file(), 'utf8')).toBe(before);
    expect((await localEndpoint()).apiKey).toBe('local-secret');
  });

  it('still stores local keys, removes them, and keeps cloud keys for their own providers', async () => {
    await setKey('local', 'sk-no-key-required');
    await setKey('openai', OPENAI);
    await setKey('anthropic', ANTHROPIC);
    expect((await getKey('local'))?.key).toBe('sk-no-key-required');
    expect((await getKey('openai'))?.key).toBe(OPENAI);
    if (process.platform !== 'win32') expect(statSync(file()).mode & 0o777).toBe(0o600);
    await setKey('local', null);
    expect(await getKey('local')).toBeNull();
    expect((await getKey('openai'))?.key).toBe(OPENAI);
    expect((await getKey('anthropic'))?.key).toBe(ANTHROPIC);
  });
});

describe('keys sent by the editor window (#1856)', () => {
  it('refuses a provider it does not know, or a key that is not text, before anything is read or written', async () => {
    await setKey('openai', OPENAI);
    const before = readFileSync(file(), 'utf8');
    for (const provider of ['__proto__', 'constructor', 'toString', 'other', 'OPENAI', 7, null, undefined])
      await expect(setKey(provider, 'sk-something')).rejects.toThrow('Unknown provider.');
    for (const key of [123, true, {}, ['k'], undefined]) await expect(setKey('anthropic', key)).rejects.toThrow(/An API key is text/);
    expect(readFileSync(file(), 'utf8')).toBe(before);
    expect(Object.keys(JSON.parse(before))).toEqual(['openai']);
  });

  it('saves a key without its surrounding space, and removes the saved one when the key is blank', async () => {
    await setKey('anthropic', `\t ${ANTHROPIC}\n`);
    expect((await getKey('anthropic'))?.key).toBe(ANTHROPIC);
    await setKey('anthropic', '   ');
    expect(await getKey('anthropic')).toBeNull();
    expect(JSON.parse(readFileSync(file(), 'utf8'))).toEqual({});
  });

  it('reads only the known providers’ text keys from a hand-edited file, and drops the rest when it saves', async () => {
    writeFileSync(file(), JSON.stringify({ openai: 42, anthropic: ANTHROPIC, local: '', other: 'stray-secret-value', constructor: 'x' }));
    expect(await getKey('openai')).toBeNull();
    expect((await getKey('anthropic'))?.key).toBe(ANTHROPIC);
    expect(await getKey('local')).toBeNull();
    // A publication is still searched for every text value the file holds, whatever it is saved under.
    expect(await keyValues()).toEqual(expect.arrayContaining([ANTHROPIC, 'stray-secret-value', 'x']));
    await setKey('openai', OPENAI);
    expect(JSON.parse(readFileSync(file(), 'utf8'))).toEqual({ anthropic: ANTHROPIC, openai: OPENAI });
  });

  it('reads a key file that holds no object as holding no keys, and saves over it', async () => {
    for (const text of ['null', '[]', '"key"', '7']) {
      writeFileSync(file(), text);
      expect(await getKey('openai')).toBeNull();
      await setKey('openai', OPENAI);
      expect(JSON.parse(readFileSync(file(), 'utf8'))).toEqual({ openai: OPENAI });
    }
  });
});
