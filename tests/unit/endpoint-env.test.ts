/**
 * The endpoints' environment variables (#1481): names declared for SvelteKit in src/env.js (the developer's own never
 * replaced), and values kept in the project's .env, which Vite reads back exactly, and which no export, saved version
 * or preview ever carries.
 */
import { afterEach, describe, expect, it } from 'vitest';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadEnv, resolveConfig } from 'vite';
import {
  dotenvNames,
  ENV_DECLARATIONS,
  ENV_DECLARATIONS_FILE,
  ENV_NAMES_FILE,
  envNameProblem,
  envValueProblem,
  isPublicEnvName,
  LOCAL_ENV_FILE,
  readEnvNames,
  setDotenv
} from '@shared/endpoint-env';
import {
  changeEndpointVariable,
  publicEnvAlias,
  readEndpointEnvironment,
  readLocalEnvValue,
  readPublicEnvValues
} from '../../src/main/project/endpoint-env';
import { copyProjectSource } from '../../src/main/export';
import { snapshotPlace } from '../../src/main/project/snapshot-inventory';
import { isPrivateFileName } from '../../src/main/project/private-files';
import { previewFsPolicy, unwatched } from '../../src/runtime/policy';

const dirs: string[] = [];
const temp = () => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'so-endpoint-env-')));
  dirs.push(d);
  return d;
};
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));
const open = async (w: () => Promise<void>) => (await w(), true);

describe('a variable’s name and value', () => {
  it('is a name a shell and SvelteKit take, and not one the server or JavaScript keeps', () => {
    for (const n of ['SEARCH_API_KEY', '_private', 'key2', 'PUBLIC_MAP_KEY', 'PUBLIC_API_BASE']) expect(envNameProblem(n), n).toBeNull();
    for (const n of [
      '2KEY',
      'MY-KEY',
      'MY KEY',
      '',
      'PORT',
      'origin',
      'NODE_ENV',
      'class',
      'eval',
      'arguments',
      '__proto__',
      'x'.repeat(129)
    ])
      expect(envNameProblem(n), n).not.toBeNull();
    // Vite sends its own prefix's values to the browser with any module that reads import.meta.env.
    expect(envNameProblem('VITE_SERVICE_TOKEN')).toContain('VITE_');
    expect(envNameProblem('vite_token')).toContain('VITE_');
    // A public variable's prefix is PUBLIC_ exactly (#3041): one spelled otherwise would be declared private.
    for (const n of ['public_map_key', 'Public_Map_Key']) expect(envNameProblem(n), n).toContain('in capitals');
    expect(envNameProblem('PUBLIC_')).toContain('after PUBLIC_');
    expect(isPublicEnvName('PUBLIC_MAP_KEY')).toBe(true);
    for (const n of ['MAP_KEY', 'MY_PUBLIC_KEY', 'public_key']) expect(isPublicEnvName(n), n).toBe(false);
    expect(envValueProblem('a\nb')).toContain('line breaks');
    expect(envValueProblem('x'.repeat(9000))).toContain('at most');
    expect(envValueProblem(`it's "quoted" and \`ticked\``)).toContain('all at once');
    expect(envValueProblem(`it's "quoted"`)).toBeNull();
  });

  it('is written to .env so Vite reads back exactly what was typed, leaving the file’s other lines as they were', () => {
    const dir = temp();
    const values = [
      'plain',
      'with space',
      'sk_live$abc${HOME}',
      "it's",
      'say "hi" $x',
      `it's "both"`,
      'a#b',
      'back\\slash',
      'tab\there',
      '=leading',
      ''
    ];
    let text = '# keys for local testing\nOTHER=1\n\nexport KEPT="kept value"\n';
    values.forEach((v, i) => (text = setDotenv(text, `V${i}`, v)));
    writeFileSync(join(dir, '.env'), text);
    const read = loadEnv('development', dir, '');
    values.forEach((v, i) => expect(read[`V${i}`], JSON.stringify(v)).toBe(v));
    expect(read.OTHER).toBe('1');
    expect(read.KEPT).toBe('kept value');
    expect(text.startsWith('# keys for local testing\nOTHER=1\n\nexport KEPT="kept value"\n')).toBe(true);
  });

  it('is read back for the main process as Vite reads it, to send to the host (#2522), and none for a name .env does not set', async () => {
    const dir = temp();
    const values = [
      'plain',
      'with space',
      'sk_live$abc${HOME}',
      "it's",
      'say "hi" $x',
      `it's "both"`,
      'a#b',
      'back\\slash',
      'tab\there',
      '=leading',
      ''
    ];
    let text = '# keys\nexport KEPT="kept value"\n';
    values.forEach((v, i) => (text = setDotenv(text, `V${i}`, v)));
    writeFileSync(join(dir, '.env'), text);
    const read = loadEnv('development', dir, '');
    for (const [i, v] of values.entries()) {
      expect(await readLocalEnvValue(dir, `V${i}`), JSON.stringify(v)).toBe(v);
      expect(read[`V${i}`]).toBe(v);
    }
    expect(await readLocalEnvValue(dir, 'KEPT')).toBe('kept value');
    expect(await readLocalEnvValue(dir, 'MISSING')).toBeNull();
    // Never this process's own environment: neither in place of a name .env lacks, nor over one it sets.
    process.env.SO_TEST_HOST_ONLY = 'from-process';
    process.env.V0 = 'from-process';
    try {
      expect(await readLocalEnvValue(dir, 'SO_TEST_HOST_ONLY')).toBeNull();
      expect(await readLocalEnvValue(dir, 'V0')).toBe('plain');
    } finally {
      delete process.env.SO_TEST_HOST_ONLY;
      delete process.env.V0;
    }
    expect(await readLocalEnvValue(temp(), 'V0')).toBeNull();
  });

  it('sends a hand-written `$` Vite keeps as it is, and never a value Vite makes from another variable', async () => {
    const dir = temp();
    writeFileSync(join(dir, '.env'), 'BASE=https://example.com\nPRICE=cost$10\nTRAIL=word$\nREF=${BASE}/api\nBARE=$BASE\n');
    const read = loadEnv('development', dir, '');
    for (const name of ['PRICE', 'TRAIL']) expect(await readLocalEnvValue(dir, name), name).toBe(read[name]);
    for (const name of ['REF', 'BARE']) await expect(readLocalEnvValue(dir, name), name).rejects.toThrow(/made from another variable/);
  });

  it('reads the public variables a static website is built with, once, and never a private one (#3041)', async () => {
    const dir = temp();
    // No public names: .env is not read at all, even one that couldn't be.
    mkdirSync(join(dir, LOCAL_ENV_FILE));
    expect(await readPublicEnvValues(dir, ['CRM_KEY'])).toEqual({ values: {}, missing: [] });
    rmSync(join(dir, LOCAL_ENV_FILE), { recursive: true });
    // No .env: every public one is missing.
    expect(await readPublicEnvValues(dir, ['PUBLIC_A', 'CRM_KEY', 'PUBLIC_A'])).toEqual({ values: {}, missing: ['PUBLIC_A'] });
    writeFileSync(
      join(dir, LOCAL_ENV_FILE),
      "CRM_KEY=sk_live\nPUBLIC_A=https://api.example.com/v1\nPUBLIC_COST='cost\\$10'\nPUBLIC_EMPTY=\nPUBLIC_REF=${CRM_KEY}\nPUBLIC_UNASKED=x\n"
    );
    expect(
      await readPublicEnvValues(dir, ['CRM_KEY', 'PUBLIC_A', 'PUBLIC_COST', 'PUBLIC_EMPTY', 'PUBLIC_REF', 'PUBLIC_GONE', 'public_a'])
    ).toEqual({
      values: { PUBLIC_A: 'https://api.example.com/v1', PUBLIC_COST: 'cost$10', PUBLIC_EMPTY: '' },
      missing: ['PUBLIC_REF', 'PUBLIC_GONE']
    });
    // Never through a link.
    const elsewhere = temp();
    writeFileSync(join(elsewhere, 'secrets'), 'PUBLIC_A=x\n');
    rmSync(join(dir, LOCAL_ENV_FILE));
    symlinkSync(join(elsewhere, 'secrets'), join(dir, LOCAL_ENV_FILE));
    await expect(readPublicEnvValues(dir, ['PUBLIC_A'])).rejects.toThrow(/link/);
  });

  it('never reads a value through a link, or from a .env too large to read', async () => {
    const dir = temp();
    const outside = temp();
    writeFileSync(join(outside, 'other.env'), 'SECRET=elsewhere\n');
    symlinkSync(join(outside, 'other.env'), join(dir, '.env'));
    await expect(readLocalEnvValue(dir, 'SECRET')).rejects.toThrow(/through a link|not a plain file/);
    rmSync(join(dir, '.env'));
    writeFileSync(join(dir, '.env'), `SECRET=x\nPAD=${'a'.repeat(1024 * 1024)}\n`);
    await expect(readLocalEnvValue(dir, 'SECRET')).rejects.toThrow(/too large/);
  });

  it('reads a quoted value over several lines as one, never a line inside it as a variable, and clears all of it', () => {
    const text = 'A=1\nCERT="-----BEGIN-----\nTOKENFRAGMENT=abc\n-----END-----"\nB=2\n';
    expect(dotenvNames(text)).toEqual(['A', 'CERT', 'B']);
    expect(setDotenv(text, 'CERT', null)).toBe('A=1\nB=2\n');
    expect(setDotenv(text, 'CERT', 'short')).toBe('A=1\nCERT=short\nB=2\n');
    const dir = temp();
    writeFileSync(join(dir, '.env'), setDotenv(text, 'CERT', null));
    expect(loadEnv('development', dir, '')).toMatchObject({ A: '1', B: '2' });
    expect(loadEnv('development', dir, '').TOKENFRAGMENT).toBeUndefined();
  });

  it('is changed on its own line and removed with it, the rest kept, line endings and all', () => {
    expect(setDotenv('A=1\r\nB=2\r\n', 'A', 'x')).toBe('A=x\r\nB=2\r\n');
    expect(setDotenv('A=1\nB=2\nA=3\n', 'A', null)).toBe('B=2\n');
    expect(setDotenv('A=1\nB=2\nA=3\n', 'A', 'y')).toBe('A=y\nB=2\n');
    expect(setDotenv('A=1', 'B', '2')).toBe('A=1\nB=2\n');
    expect(setDotenv('A=1\n', 'A', null)).toBe('');
    expect(dotenvNames('# c\nA=1\nexport B = 2\n  C=\nnot a line\nA=4')).toEqual(['A', 'B', 'C']);
    expect(readEnvNames('["A","A","bad-name",3,"B"]')).toEqual(['A', 'B']);
    expect(readEnvNames('{')).toEqual([]);
  });
});

describe('the project’s environment', () => {
  it('declares a variable for SvelteKit and keeps its value in a private .env, saying only whether it has one', async () => {
    const dir = temp();
    const r = await changeEndpointVariable(dir, { name: 'SEARCH_KEY', declare: true, value: 'sk_live_123' }, open);
    expect(r).toEqual({
      ok: true,
      changed: true,
      environment: { variables: [{ name: 'SEARCH_KEY', local: true, declared: true }], declarations: 'managed' }
    });
    expect(JSON.stringify(r)).not.toContain('sk_live_123');
    expect(JSON.parse(readFileSync(join(dir, ENV_NAMES_FILE), 'utf8'))).toEqual(['SEARCH_KEY']);
    expect(readFileSync(join(dir, ENV_DECLARATIONS_FILE), 'utf8')).toBe(ENV_DECLARATIONS);
    expect(loadEnv('development', dir, '').SEARCH_KEY).toBe('sk_live_123');
    if (process.platform !== 'win32') expect(statSync(join(dir, LOCAL_ENV_FILE)).mode & 0o777).toBe(0o600);
    // Nothing left behind by the write.
    expect(readdirSync(dir).filter((f) => f.endsWith('.tmp'))).toEqual([]);
    // A second variable, declared with no value here, and a value cleared.
    await changeEndpointVariable(dir, { name: 'MAIL_TOKEN', declare: true }, open);
    const cleared = await changeEndpointVariable(dir, { name: 'SEARCH_KEY', value: null }, open);
    expect(cleared).toMatchObject({
      ok: true,
      changed: true,
      environment: {
        variables: [
          { name: 'SEARCH_KEY', local: false, declared: true },
          { name: 'MAIL_TOKEN', local: false, declared: true }
        ]
      }
    });
    expect(existsSync(join(dir, LOCAL_ENV_FILE))).toBe(false);
    expect(await changeEndpointVariable(dir, { name: 'MAIL_TOKEN', declare: true }, open)).toMatchObject({ ok: true, changed: false });
  });

  it('declares a PUBLIC_ variable public, for $app/env/public, and every other private (#3041)', async () => {
    const dir = temp();
    await changeEndpointVariable(dir, { name: 'CRM_KEY', declare: true }, open);
    const r = await changeEndpointVariable(dir, { name: 'PUBLIC_MAP_KEY', declare: true, value: 'pk_123' }, open);
    expect(r).toMatchObject({
      ok: true,
      changed: true,
      environment: {
        variables: [
          { name: 'CRM_KEY', declared: true, local: false },
          { name: 'PUBLIC_MAP_KEY', declared: true, local: true }
        ]
      }
    });
    expect(readEnvNames(readFileSync(join(dir, ENV_NAMES_FILE), 'utf8'))).toEqual(['CRM_KEY', 'PUBLIC_MAP_KEY']);
    // The src/env.js written, run as SvelteKit runs it, with its two imports given.
    const text = readFileSync(join(dir, ENV_DECLARATIONS_FILE), 'utf8');
    expect(text).toBe(ENV_DECLARATIONS);
    const body = text
      .replace("import { defineEnvVars } from '@sveltejs/kit/env';", 'const defineEnvVars = (v) => v;')
      .replace("import names from './env-names.json';", `const names = ${readFileSync(join(dir, ENV_NAMES_FILE), 'utf8')};`)
      .replace('export const variables =', 'return');
    // oxlint-disable-next-line typescript/no-implied-eval -- runs the generated code under test
    const variables = new Function(body)() as Record<string, { public: boolean; schema: (v: string | undefined) => unknown }>;
    expect(Object.keys(variables)).toEqual(['CRM_KEY', 'PUBLIC_MAP_KEY']);
    expect(variables.PUBLIC_MAP_KEY.public).toBe(true);
    expect(variables.CRM_KEY.public).toBe(false);
    // Optional, as before: a build with none set still succeeds.
    expect(variables.PUBLIC_MAP_KEY.schema(undefined)).toBeUndefined();
    // A PUBLIC_ name .env sets but nothing declares is listed to declare, like any other.
    writeFileSync(join(dir, LOCAL_ENV_FILE), 'PUBLIC_MAP_KEY=pk_123\nPUBLIC_FEED_URL=https://example.com/feed.json\n');
    expect((await readEndpointEnvironment(dir)).variables).toContainEqual({ name: 'PUBLIC_FEED_URL', local: true, declared: false });
  });

  it('takes the declarations away with the last variable, and lists one .env sets but nothing declares', async () => {
    const dir = temp();
    await changeEndpointVariable(dir, { name: 'A_KEY', declare: true, value: 'one' }, open);
    writeFileSync(join(dir, LOCAL_ENV_FILE), `${readFileSync(join(dir, LOCAL_ENV_FILE), 'utf8')}LOOSE=1\n`);
    expect((await readEndpointEnvironment(dir)).variables).toEqual([
      { name: 'A_KEY', local: true, declared: true },
      { name: 'LOOSE', local: true, declared: false }
    ]);
    await changeEndpointVariable(dir, { name: 'A_KEY', declare: false, value: null }, open);
    expect(existsSync(join(dir, ENV_NAMES_FILE))).toBe(false);
    expect(existsSync(join(dir, ENV_DECLARATIONS_FILE))).toBe(false);
    expect(readFileSync(join(dir, LOCAL_ENV_FILE), 'utf8')).toBe('LOOSE=1\n');
  });

  it('never replaces a src/env.js of the developer’s own', async () => {
    const dir = temp();
    mkdirSync(join(dir, 'src'));
    const own = "import { defineEnvVars } from '@sveltejs/kit/env';\nexport const variables = defineEnvVars({ API_URL: {} });\n";
    writeFileSync(join(dir, ENV_DECLARATIONS_FILE), own);
    const r = await changeEndpointVariable(dir, { name: 'TOKEN', declare: true }, open);
    expect(r).toMatchObject({ ok: true, environment: { declarations: 'own' } });
    expect(readFileSync(join(dir, ENV_DECLARATIONS_FILE), 'utf8')).toBe(own);
    await changeEndpointVariable(dir, { name: 'TOKEN', declare: false }, open);
    expect(readFileSync(join(dir, ENV_DECLARATIONS_FILE), 'utf8')).toBe(own);
  });

  it('counts a src/env.ts, or a src/env folder, as the developer’s own declarations, and writes no src/env.js beside it', async () => {
    for (const own of ['src/env.ts', 'src/env/index.js']) {
      const dir = temp();
      mkdirSync(join(dir, own, '..'), { recursive: true });
      writeFileSync(join(dir, own), 'export const variables = {};\n');
      expect(await changeEndpointVariable(dir, { name: 'TOKEN', declare: true }, open)).toMatchObject({
        ok: true,
        environment: { declarations: 'own' }
      });
      expect(existsSync(join(dir, ENV_DECLARATIONS_FILE)), own).toBe(false);
    }
  });

  it('keeps .env within what it can read back', async () => {
    const dir = temp();
    for (let i = 0; i < 127; i++)
      expect((await changeEndpointVariable(dir, { name: `K${i}`, value: 'v'.repeat(8192) }, open)).ok, `K${i}`).toBe(true);
    expect(await changeEndpointVariable(dir, { name: 'ONE_MORE', value: 'v'.repeat(8192) }, open)).toMatchObject({
      ok: false,
      message: expect.stringContaining('larger than')
    });
    // A .env grown past what it can read refuses a removal whole too.
    const big = temp();
    await changeEndpointVariable(big, { name: 'KEEP', declare: true }, open);
    writeFileSync(join(big, '.env'), `KEEP=${'v'.repeat(1024 * 1024)}\n`);
    expect(await changeEndpointVariable(big, { name: 'KEEP', declare: false, value: null }, open)).toMatchObject({ ok: false });
    expect(JSON.parse(readFileSync(join(big, ENV_NAMES_FILE), 'utf8'))).toEqual(['KEEP']);
    // Refused whole: not declared either.
    expect(await changeEndpointVariable(dir, { name: 'ONE_MORE', declare: true, value: 'v'.repeat(8192) }, open)).toMatchObject({
      ok: false
    });
    expect(existsSync(join(dir, ENV_NAMES_FILE))).toBe(false);
    expect((await readEndpointEnvironment(dir)).variables.length).toBe(127);
  });

  it('refuses a bad change, a .env reached through a link, and a project it may no longer write', async () => {
    const dir = temp();
    expect(await changeEndpointVariable(dir, { name: 'PORT', declare: true }, open)).toMatchObject({ ok: false });
    expect(await changeEndpointVariable(dir, { name: 'OK', value: 'a\nb' }, open)).toMatchObject({ ok: false });
    expect(await changeEndpointVariable(dir, { name: 'OK', declare: true }, async () => false)).toMatchObject({ ok: false });
    expect(existsSync(join(dir, ENV_NAMES_FILE))).toBe(false);
    const elsewhere = temp();
    writeFileSync(join(elsewhere, 'secrets'), 'X=1\n');
    symlinkSync(join(elsewhere, 'secrets'), join(dir, LOCAL_ENV_FILE));
    expect(await changeEndpointVariable(dir, { name: 'OK', value: 'v' }, open)).toMatchObject({
      ok: false,
      message: expect.stringContaining('.env')
    });
    expect(readFileSync(join(elsewhere, 'secrets'), 'utf8')).toBe('X=1\n');
  });

  it('never serves the local values, by Vite’s own reading of the policy, whatever SvelteKit’s output folder is called', async () => {
    const dir = temp();
    const config = await resolveConfig({ configFile: false, root: dir, logLevel: 'silent', server: { fs: previewFsPolicy(dir) } }, 'serve');
    const deny = (config as unknown as { fsDenyGlob: (p: string) => boolean }).fsDenyGlob;
    // Nor a server's build for a host (#2523), whose server code has the values built in.
    for (const f of [
      '.env',
      '.env.development.local',
      '.env.a1b2c3.tmp',
      '.svelte-kit/generated/dev/env/config.js',
      '.svelte-kit/generated/dev/env/private/server.js',
      'kit-cache/generated/dev/env/config.js',
      '.svelte-kit/generated/build/env/config.js',
      '.vercel/output/functions/x.func/index.js',
      '.netlify/v1/server/index.js',
      '.svelte-kit/cloudflare/worker/server/index.js',
      '.wrangler/deploy/config.json'
    ])
      expect(deny(`${dir}/${f}`), f).toBe(true);
    for (const f of [
      '.svelte-kit/generated/dev/env/public/client.js',
      'src/env.js',
      'src/env-names.json',
      'src/routes/api/search/+server.ts'
    ])
      expect(deny(`${dir}/${f}`), f).toBe(false);
  });

  it('leaves SvelteKit’s generated environment out of a copy of the project, wherever its output folder is', async () => {
    const dir = temp();
    for (const f of [
      'kit-cache/generated/dev/env/config.js',
      'kit-cache/generated/dev/env/private/server.js',
      'kit-cache/generated/dev/env/service-worker.js',
      'kit-cache/generated/client/app.js',
      'src/routes/+page.svelte',
      'src/lib/generated/build/env/schema.js'
    ]) {
      mkdirSync(join(dir, f, '..'), { recursive: true });
      writeFileSync(join(dir, f), 'x');
    }
    const copy = join(temp(), 'copy');
    await copyProjectSource(dir, copy);
    expect(existsSync(join(copy, 'kit-cache/generated/dev/env/config.js'))).toBe(false);
    expect(existsSync(join(copy, 'kit-cache/generated/dev/env/private/server.js'))).toBe(false);
    // In the preview it holds the public variables' values from .env (#3041).
    expect(existsSync(join(copy, 'kit-cache/generated/dev/env/service-worker.js'))).toBe(false);
    expect(existsSync(join(copy, 'kit-cache/generated/client/app.js'))).toBe(true);
    expect(existsSync(join(copy, 'src/routes/+page.svelte'))).toBe(true);
    // A file of the developer's own in a folder named like it is theirs.
    expect(existsSync(join(copy, 'src/lib/generated/build/env/schema.js'))).toBe(true);
  });

  it('keeps .env and its temporary copies out of exports, saved versions and the preview, while the declarations go with the project', async () => {
    const dir = temp();
    await changeEndpointVariable(dir, { name: 'SEARCH_KEY', declare: true, value: 'sk_live_123' }, open);
    for (const name of ['.env', '.env.a1b2c3d4e5f6.tmp']) {
      expect(isPrivateFileName(name), name).toBe(true);
      expect(snapshotPlace(name), name).toEqual({ kind: 'excluded', reason: 'private' });
    }
    expect(snapshotPlace(ENV_NAMES_FILE)).toEqual({ kind: 'tree' });
    expect(snapshotPlace(ENV_DECLARATIONS_FILE)).toEqual({ kind: 'tree' });
    const copy = join(temp(), 'copy');
    await copyProjectSource(dir, copy);
    expect(existsSync(join(copy, LOCAL_ENV_FILE))).toBe(false);
    expect(existsSync(join(copy, ENV_NAMES_FILE))).toBe(true);
    expect(existsSync(join(copy, ENV_DECLARATIONS_FILE))).toBe(true);
    // The preview serves none of it, nor the modules SvelteKit writes the private values into as it reads them.
    const deny = previewFsPolicy(dir).deny;
    expect(deny).toEqual(expect.arrayContaining(['.env', '.env.*', '**/generated/*/env/config.js', '**/generated/*/env/private/**']));
  });

  it('is not watched by the dev server at the project’s top, which the editor restarts for itself', () => {
    const ignored = unwatched('/work/site', 'darwin');
    for (const p of ['/work/site/.env', '/work/site/.env.local', '/work/site/.env.development.local', '/work/site/.env.a1b2.tmp'])
      expect(ignored(p), p).toBe(true);
    for (const p of [
      '/work/site/src/.env',
      '/work/site/src/env.js',
      '/work/site/src/env-names.json',
      '/work/site/.envrc-notes/x',
      '/work/site/environment.js'
    ])
      expect(ignored(p), p).toBe(false);
    expect(unwatched('C:\\Users\\Ana\\site', 'win32')('C:/Users/Ana/site/.ENV')).toBe(true);
  });

  it('finds every public variable the preview could make from a private one, and none where nothing refers to it (#3045)', async () => {
    const MARK = 'tok-private-marker-1234';
    const cases: Array<[Record<string, string>, string | null]> = [
      [{ '.env': 'VITE_SHOWN=${CMS_TOKEN}\n' }, 'VITE_SHOWN'],
      [{ '.env.local': 'VITE_SHOWN=${CMS_TOKEN:-fallback}\n' }, 'VITE_SHOWN'],
      [{ '.env.development': 'PUBLIC_SHOWN=pre-$CMS_TOKEN\n' }, 'PUBLIC_SHOWN'],
      [{ '.env.development.local': 'VITE_SHOWN="first line\n${CMS_TOKEN}"\n' }, 'VITE_SHOWN'],
      // Through a private variable made from it, an escaped reference the preview turns into one included.
      [{ '.env': 'MIDDLE=${CMS_TOKEN}\n', '.env.local': 'VITE_SHOWN=${MIDDLE}\n' }, 'VITE_SHOWN'],
      [{ '.env': 'MID=\\${CMS_TOKEN}\nVITE_SHOWN=${CMS_TOKEN}\nVITE_SHOWN=prefix-${MID}\n' }, 'VITE_SHOWN'],
      [{ '.env': 'OUTER=${CMS_TOKEN:-${OTHER}}\nVITE_SHOWN=$OUTER\n' }, 'VITE_SHOWN'],
      [{ '.env': 'MID KEY=${CMS_TOKEN}\nVITE_SHOWN=${MID KEY}\n' }, 'VITE_SHOWN'],
      // A reference made as it is expanded, from a `$` given elsewhere and the name written after it.
      [{ '.env': 'VITE_SHOWN=${UNSET_IN_THIS_TEST_3045:-$}CMS_TOKEN\n' }, 'VITE_SHOWN'],
      // Wider than the preview, never narrower: a reference in a comment, an escaped one, one replaced by a later file.
      [{ '.env': 'VITE_SHOWN=ok # ${CMS_TOKEN}\n' }, 'VITE_SHOWN'],
      [{ '.env': 'VITE_SHOWN=\\${CMS_TOKEN}\n' }, 'VITE_SHOWN'],
      [{ '.env': 'VITE_SHOWN=${CMS_TOKEN}\n', '.env.local': 'VITE_SHOWN=off\n' }, 'VITE_SHOWN'],
      // Not: a longer name, a key no reference can be, a private variable, or nothing at all.
      [{ '.env': 'VITE_SHOWN=${CMS_TOKENS}\n' }, null],
      [{ '.env': 'DEV[=${CMS_TOKEN}\nVITE_SHOWN=${DEV}\n' }, null],
      [{ '.env': 'SERVER_ONLY=${CMS_TOKEN}\n' }, null],
      [{}, null]
    ];
    for (const [files, alias] of cases) {
      const dir = temp();
      writeFileSync(join(dir, '.env'), `CMS_TOKEN=${MARK}\n${files['.env'] ?? ''}`);
      for (const [f, text] of Object.entries(files)) if (f !== '.env') writeFileSync(join(dir, f), text);
      const label = JSON.stringify(files);
      expect(await publicEnvAlias(dir, 'CMS_TOKEN'), label).toBe(alias);
      // As the preview itself reads them: wherever the value reaches a public variable, one is found.
      if (Object.values(loadEnv('development', dir, ['VITE_', 'PUBLIC_'])).some((v) => v.includes(MARK)))
        expect(alias, label).not.toBeNull();
    }
    // A long chain written backwards is followed once, not scanned again for each link.
    const long = temp();
    const chain = Array.from({ length: 3500 }, (_, i) => `K${3500 - i}=\${${3500 - i === 1 ? 'CMS_TOKEN' : `K${3499 - i}`}}`);
    writeFileSync(join(long, '.env'), `CMS_TOKEN=${MARK}\n${chain.join('\n')}\nVITE_SHOWN=\${K3500}\n`);
    const started = performance.now();
    expect(await publicEnvAlias(long, 'CMS_TOKEN')).toBe('VITE_SHOWN');
    // Nor is a long run of blank lines read again from each one.
    writeFileSync(join(long, '.env'), `CMS_TOKEN=${MARK}\n${'\n'.repeat(40_000)}# trailing comment\n`);
    expect(await publicEnvAlias(long, 'CMS_TOKEN')).toBeNull();
    expect(performance.now() - started).toBeLessThan(1000);
    // A file it cannot read cannot be said to hold none.
    const dir = temp();
    writeFileSync(join(dir, '.env'), 'CMS_TOKEN=x\n');
    mkdirSync(join(dir, '.env.local'));
    await expect(publicEnvAlias(dir, 'CMS_TOKEN')).rejects.toThrow('.env.local is not a plain file in the project');
  });
});
