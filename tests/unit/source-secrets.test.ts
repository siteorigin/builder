/**
 * The secrets external sources sign in with (#676): kept in the user's own source-secrets.json, readable only by their
 * account and never by the project; named, by project and by its folder, so two projects keep their own, and so do two
 * copies of one project (#1543); linked to an endpoint variable, whose value in .env they then sign in with (#3045);
 * and taken out of anything a source says before it is shown.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSecretStore } from '../../src/main/sources/secrets';
import { createApprovalStore } from '../../src/main/sources/approvals';
import type { SourceDoc } from '@shared/types';
import { redactSecrets } from '../../src/main/sources/redact';
import { holdsSecretValue } from '@shared/sources';

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));
function store() {
  const dir = mkdtempSync(join(tmpdir(), 'so-secrets-'));
  dirs.push(dir);
  const file = join(dir, 'source-secrets.json');
  const all = createSecretStore(() => file);
  return { file, all, here: join(dir, 'work'), secrets: all.in(join(dir, 'work')) };
}

describe('the source secret store', () => {
  it('keeps each project’s secrets apart, readable only by the user, and hands out only those asked for', async () => {
    const { file, here, secrets } = store();
    await secrets.set('proj_a', 'token', '  tok-aaaa-1111  ');
    await secrets.set('proj_a', 'other', 'tok-not-asked');
    await secrets.set('proj_b', 'token', 'tok-bbbb-2222');
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(await secrets.names('proj_a')).toEqual(['other', 'token']);
    expect(await secrets.resolve('proj_a', ['token'])).toEqual({ token: 'tok-aaaa-1111' });
    expect(await secrets.resolve('proj_b', ['token'])).toEqual({ token: 'tok-bbbb-2222' });
    await expect(secrets.resolve('proj_a', ['token', 'missing'])).rejects.toThrow('The secret "missing" is not saved for this project.');
    await secrets.set('proj_a', 'other', null);
    // Replaced, the file is still the user's alone.
    await secrets.set('proj_a', 'token', 'tok-aaaa-3333');
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600);
    await secrets.set('proj_a', 'token', null);
    expect(await secrets.names('proj_a')).toEqual([]);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ proj_b: { [here]: { token: 'tok-bbbb-2222' } } });
  });

  it('keeps a copy of a project in another folder apart from the original, and takes out what either keeps (#1543)', async () => {
    const { file, all, here: original, secrets } = store();
    const copy = all.in(join(original, '..', 'copy'));
    await secrets.set('proj', 'audience', 'published-token');
    // The copy carries the project's ID, not its folder: it has nothing saved until it is given its own.
    expect(await copy.names('proj')).toEqual([]);
    await expect(copy.resolve('proj', ['audience'])).rejects.toThrow('The secret "audience" is not saved for this project.');
    await copy.set('proj', 'audience', 'staging-token');
    // Saving it there leaves what the original signs in with as it was, and forgetting it there forgets nothing here.
    expect(await secrets.resolve('proj', ['audience'])).toEqual({ audience: 'published-token' });
    expect(await copy.resolve('proj', ['audience'])).toEqual({ audience: 'staging-token' });
    // What is taken out of what a source says is every value of the project's, wherever its copies are.
    expect((await secrets.values('proj')).sort()).toEqual(['published-token', 'staging-token']);
    expect((await copy.values('proj')).sort()).toEqual(['published-token', 'staging-token']);
    await copy.set('proj', 'audience', null);
    expect(await secrets.resolve('proj', ['audience'])).toEqual({ audience: 'published-token' });
    expect(await copy.names('proj')).toEqual([]);
    // A folder with nothing left is gone from the file; the original's stays.
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ proj: { [original]: { audience: 'published-token' } } });
    // Two changes at once, one in each folder, lose neither; one value kept in both is taken out once.
    await Promise.all([
      secrets.set('proj', 'other', 'value-here'),
      copy.set('proj', 'other', 'value-there'),
      copy.set('proj', 'audience', 'published-token')
    ]);
    expect(await secrets.resolve('proj', ['audience', 'other'])).toEqual({ audience: 'published-token', other: 'value-here' });
    expect(await copy.resolve('proj', ['audience', 'other'])).toEqual({ audience: 'published-token', other: 'value-there' });
    expect((await copy.values('proj')).sort()).toEqual(['published-token', 'value-here', 'value-there']);
    await expect(all.in('relative/folder').set('proj', 'audience', 'value-1')).rejects.toThrow(/folder/);
  });

  it('loses neither of two changes made at once', async () => {
    const { secrets } = store();
    await Promise.all([
      secrets.set('p', 'one', 'value-1'),
      secrets.set('p', 'two', 'value-2'),
      secrets.set('q', 'one', 'value-3'),
      secrets.set('p', 'two', 'value-2b')
    ]);
    expect(await secrets.resolve('p', ['one', 'two'])).toEqual({ one: 'value-1', two: 'value-2b' });
    expect(await secrets.values('q')).toEqual(['value-3']);
  });

  it('refuses a bad name or value before anything is written, and never writes over a damaged file', async () => {
    const { file, here, secrets } = store();
    await expect(secrets.set('p', '1token', 'value-1')).rejects.toThrow(/name/);
    await expect(secrets.set('p', 'constructor', 'value-1')).rejects.toThrow(/name/);
    await expect(secrets.set('p', 'token', 'abc')).rejects.toThrow('A secret is at least 4 characters.');
    expect(() => statSync(file)).toThrow();
    writeFileSync(file, '{"other": {"token": "keep-me"}');
    await expect(secrets.set('p', 'token', 'value-1')).rejects.toThrow(/damaged/);
    await expect(secrets.names('p')).rejects.toThrow(/damaged/);
    expect(readFileSync(file, 'utf8')).toBe('{"other": {"token": "keep-me"}');
    // Sound JSON holding what no change could save (a value that is no text, or too short to be taken out of what a
    // source says) is damaged too, and so are secrets kept for no folder.
    for (const damaged of [
      { other: { [here]: { token: 42 } } },
      { other: { [here]: { token: 'abc' } } },
      { other: { token: 'value-1' } },
      { other: { work: { token: 'value-1' } } },
      { '': { [here]: { token: 'value-1' } } }
    ].map((d) => JSON.stringify(d))) {
      writeFileSync(file, damaged);
      await expect(secrets.resolve('other', ['token'])).rejects.toThrow(/damaged/);
      await expect(secrets.set('p', 'token', 'value-1')).rejects.toThrow(/damaged/);
      expect(readFileSync(file, 'utf8')).toBe(damaged);
    }
  });
});

describe('a source secret linked to an endpoint variable (#3045)', () => {
  /** A project folder with `.env` as given. */
  function folder(at: string, dotenv: string | null) {
    mkdirSync(at, { recursive: true });
    if (dotenv !== null) writeFileSync(join(at, '.env'), dotenv);
    return at;
  }

  it('signs in with the variable’s value in .env as it is when asked, so changing it there changes it for the source', async () => {
    const { file, here, secrets } = store();
    // Named otherwise than the secret, and beside a variable named as the secret is: the link says which one.
    folder(here, 'SHARED_KEY=tok-shared-1111\nCMS_TOKEN=tok-not-this-one\n');
    await secrets.set('proj', 'cms-token', { env: 'SHARED_KEY' });
    await secrets.set('proj', 'other', 'tok-own-2222');
    // The link names the variable and holds no value: the value is kept once, in .env.
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({
      proj: { [here]: { 'cms-token': { env: 'SHARED_KEY' }, other: 'tok-own-2222' } }
    });
    expect(await secrets.entries('proj')).toEqual([
      { name: 'cms-token', env: 'SHARED_KEY', problem: null },
      { name: 'other', problem: null }
    ]);
    expect(await secrets.names('proj')).toEqual(['cms-token', 'other']);
    expect(await secrets.resolve('proj', ['cms-token', 'other'])).toEqual({ 'cms-token': 'tok-shared-1111', other: 'tok-own-2222' });
    // Rotated for the endpoints, it is rotated for the source: what is taken out of what a source says, first of all.
    writeFileSync(join(here, '.env'), "SHARED_KEY='tok-shared-3333 \\$x'\n");
    expect((await secrets.values('proj')).sort()).toEqual(['tok-own-2222', 'tok-shared-3333 $x']);
    expect(await secrets.resolve('proj', ['cms-token'])).toEqual({ 'cms-token': 'tok-shared-3333 $x' });
  });

  it('names why a linked secret cannot sign in, never counts it as saved, and still takes out what .env holds', async () => {
    const { here, all, secrets } = store();
    folder(here, '');
    await secrets.set('proj', 'cms-token', { env: 'CMS_TOKEN' });
    const problem = async () => (await secrets.entries('proj'))[0].problem;
    /** Unusable for the reason `why`: never listed as saved, and never signed in with. */
    const unusable = async (why: RegExp) => {
      expect(await problem()).toMatch(why);
      expect(await secrets.names('proj')).toEqual([]);
      await expect(secrets.resolve('proj', ['cms-token'])).rejects.toThrow(why);
    };
    expect(await problem()).toBe(
      'The secret "cms-token" takes its value from the endpoint variable CMS_TOKEN, which has no value on this computer. Set it in the Endpoints panel.'
    );
    await unusable(/which has no value on this computer/);
    expect(await secrets.values('proj')).toEqual([]);
    // Made from another variable, or too short to be taken out of what a source says: not signed in with.
    writeFileSync(join(here, '.env'), 'CMS_TOKEN=${OTHER}\n');
    await unusable(/made from another variable/);
    writeFileSync(join(here, '.env'), 'CMS_TOKEN=abc\n');
    await unusable(/shorter than a secret can be/);
    expect(await secrets.values('proj')).toEqual([]);
    // Set for the preview in a file read in place of .env: the source and the endpoints would sign in with two values.
    writeFileSync(join(here, '.env'), 'CMS_TOKEN=tok-in-dotenv\n');
    for (const over of ['.env.local', '.env.development', '.env.development.local']) {
      writeFileSync(join(here, over), 'CMS_TOKEN=tok-in-override\n');
      await unusable(
        new RegExp(`which ${over.replace(/\./g, '\\.')} sets too: the preview reads that value in place of the one in \\.env`)
      );
      // What .env holds is still taken out of what a source says.
      expect(await secrets.values('proj')).toEqual(['tok-in-dotenv']);
      rmSync(join(here, over));
    }
    // A value as the preview reads it: an assignment the panel would take for part of another value's lines counts too.
    writeFileSync(join(here, '.env.local'), 'NOTE="\nCMS_TOKEN=tok-in-local\n');
    expect(await problem()).toMatch(/\.env\.local sets too/);
    writeFileSync(join(here, '.env.local'), 'SOMETHING_ELSE=1\n');
    expect(await problem()).toBeNull();
    // A copy of the project in another folder signs in with its own .env, and what either holds is taken out.
    const there = folder(join(here, '..', 'copy'), 'CMS_TOKEN=tok-in-the-copy\n');
    const copy = all.in(there);
    await copy.set('proj', 'cms-token', { env: 'CMS_TOKEN' });
    expect(await copy.resolve('proj', ['cms-token'])).toEqual({ 'cms-token': 'tok-in-the-copy' });
    expect((await secrets.values('proj')).sort()).toEqual(['tok-in-dotenv', 'tok-in-the-copy']);
    // Given a value of its own again, it keeps that, apart from the variable.
    await secrets.set('proj', 'cms-token', 'tok-own-again');
    writeFileSync(join(here, '.env'), 'CMS_TOKEN=tok-rotated\n');
    expect(await secrets.resolve('proj', ['cms-token'])).toEqual({ 'cms-token': 'tok-own-again' });
  });

  it('takes out nothing it cannot read: a .env that cannot be read stops the read, a folder that is gone does not', async () => {
    const { here, all, secrets } = store();
    folder(here, 'CMS_TOKEN=tok-in-dotenv\n');
    await secrets.set('proj', 'cms-token', { env: 'CMS_TOKEN' });
    // A copy in a folder since deleted holds no value.
    await all.in(join(here, '..', 'gone')).set('proj', 'cms-token', { env: 'CMS_TOKEN' });
    expect(await secrets.values('proj')).toEqual(['tok-in-dotenv']);
    if (process.platform === 'win32') return;
    // Reached through a link, .env is not read: nothing then says which value a source here signed in with.
    rmSync(join(here, '.env'));
    symlinkSync(join(here, '..', 'elsewhere.env'), join(here, '.env'));
    writeFileSync(join(here, '..', 'elsewhere.env'), 'CMS_TOKEN=tok-elsewhere\n');
    await expect(secrets.values('proj')).rejects.toThrow(/could not be read/);
    expect((await secrets.entries('proj'))[0].problem).toMatch(/could not be read/);
    await expect(secrets.resolve('proj', ['cms-token'])).rejects.toThrow(/could not be read/);
    // Nor one this account may not read.
    rmSync(join(here, '.env'));
    writeFileSync(join(here, '.env'), 'CMS_TOKEN=tok-in-dotenv\n', { mode: 0o000 });
    if (process.getuid?.() !== 0) await expect(secrets.values('proj')).rejects.toThrow(/could not be read/);
    chmodSync(join(here, '.env'), 0o600);
    expect(await secrets.values('proj')).toEqual(['tok-in-dotenv']);
    // A copy whose folder is now a link to another project's: that project's .env is never read for it, and the
    // failure names the copy.
    const other = folder(join(here, '..', 'other-project'), 'CMS_TOKEN=tok-of-another-project\n');
    const moved = join(here, '..', 'moved');
    symlinkSync(other, moved);
    await all.in(moved).set('proj', 'cms-token', { env: 'CMS_TOKEN' });
    await expect(all.in(moved).resolve('proj', ['cms-token'])).rejects.toThrow(/is a link to another folder now/);
    await expect(secrets.values('proj')).rejects.toThrow(
      new RegExp(`That is in the copy of this project in ${moved.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`)
    );
  });

  it('links or keeps a value only while the secret is still kept as expected, checked as it is written', async () => {
    const { here, secrets } = store();
    folder(here, 'CMS_TOKEN=tok-in-dotenv\n');
    await secrets.set('proj', 'cms-token', 'tok-own-1111');
    // Saved meanwhile: the link that would forget the new value is refused, and the new value kept.
    await secrets.set('proj', 'cms-token', 'tok-own-2222');
    await expect(secrets.set('proj', 'cms-token', { env: 'CMS_TOKEN' }, { expected: 'tok-own-1111' })).rejects.toThrow(
      'The secret "cms-token" was changed meanwhile, so it was left as it is.'
    );
    expect(await secrets.resolve('proj', ['cms-token'])).toEqual({ 'cms-token': 'tok-own-2222' });
    await secrets.set('proj', 'cms-token', { env: 'CMS_TOKEN' }, { expected: 'tok-own-2222' });
    expect(await secrets.entries('proj')).toEqual([{ name: 'cms-token', env: 'CMS_TOKEN', problem: null }]);
    // A link is expected by the variable it names.
    await expect(secrets.set('proj', 'cms-token', 'tok-own-3333', { expected: { env: 'OTHER_TOKEN' } })).rejects.toThrow(
      /changed meanwhile/
    );
    await secrets.set('proj', 'cms-token', 'tok-own-3333', { expected: { env: 'CMS_TOKEN' } });
    expect(await secrets.resolve('proj', ['cms-token'])).toEqual({ 'cms-token': 'tok-own-3333' });
    // Nor once the project it was asked for has closed, checked after every change queued before it.
    let open = true;
    const later = secrets.set('proj', 'cms-token', { env: 'CMS_TOKEN' }, { expected: 'tok-own-3333', still: () => open });
    open = false;
    await expect(later).rejects.toThrow('The project was closed, so the secret "cms-token" was left as it is.');
    expect(await secrets.resolve('proj', ['cms-token'])).toEqual({ 'cms-token': 'tok-own-3333' });
  });

  it('refuses a link to a name no endpoint variable can have, and reads a malformed link as damage', async () => {
    const { file, here, secrets } = store();
    await expect(secrets.set('proj', 'cms-token', { env: 'cms-token' })).rejects.toThrow(/letters, numbers and underscores/);
    await expect(secrets.set('proj', 'cms-token', { env: 'PUBLIC_TOKEN' })).rejects.toThrow(/sent to the browser/);
    expect(() => statSync(file)).toThrow();
    for (const damaged of [
      { p: { [here]: { t: { env: 'cms-token' } } } },
      { p: { [here]: { t: { env: 'PUBLIC_TOKEN' } } } },
      { p: { [here]: { t: { env: 'VITE_TOKEN' } } } },
      { p: { [here]: { t: { env: 'TOKEN', value: 'x' } } } },
      { p: { [here]: { t: {} } } }
    ].map((d) => JSON.stringify(d))) {
      writeFileSync(file, damaged);
      await expect(secrets.entries('p')).rejects.toThrow(/damaged/);
      await expect(secrets.set('p', 't', { env: 'TOKEN' })).rejects.toThrow(/damaged/);
      expect(readFileSync(file, 'utf8')).toBe(damaged);
    }
  });
});

describe('taking secrets out of what a source says', () => {
  it('replaces each secret as written, as an address or JSON carries it, and the longest first', () => {
    const quoted = 'q"u\\te tok';
    expect(redactSecrets(`{"t":${JSON.stringify(quoted)}} form=${encodeURIComponent(quoted).replace(/%20/g, '+')}`, [quoted])).toBe(
      '{"t":"[secret]"} form=[secret]'
    );
    const secrets = ['s3cr3t/t0ken+x', 's3cr3t'];
    const said = `refused s3cr3t/t0ken+x at https://api.example/?key=${encodeURIComponent('s3cr3t/t0ken+x')} body {"t":${JSON.stringify('s3cr3t/t0ken+x')}} and s3cr3t`;
    const out = redactSecrets(said, secrets);
    expect(out).not.toContain('s3cr3t');
    expect(out).toBe('refused [secret] at https://api.example/?key=[secret] body {"t":"[secret]"} and [secret]');
    expect(redactSecrets('nothing here', secrets)).toBe('nothing here');
  });

  it('finds a secret written into a document, escaped or not', () => {
    expect(holdsSecretValue(JSON.stringify({ name: 'Team tok"en-1' }), ['tok"en-1'])).toBe(true);
    expect(holdsSecretValue('Team tok"en-1', ['tok"en-1'])).toBe(true);
    // As a query or form writes it too (#678): a server echoing the address it was asked at.
    expect(holdsSecretValue(`https://a.example/?k=${new URLSearchParams({ v: 'abc!~ xyz' }).toString().slice(2)}`, ['abc!~ xyz'])).toBe(
      true
    );
    expect(holdsSecretValue('https://cdn.example/a%20b%2Fc.png', ['a b/c'])).toBe(true);
    expect(holdsSecretValue('{"name":"Team"}', ['tok"en-1'])).toBe(false);
  });
});

describe('the source approval store (#1543)', () => {
  const source = {
    id: 'team',
    name: 'Team API',
    adapter: 'rest',
    collectionId: 'team',
    config: { url: 'https://api.example/team' }
  } as unknown as SourceDoc;
  it('approves settings for one project in one folder only, and approves nothing from a damaged file', async () => {
    const { file, here } = store();
    const all = createApprovalStore(() => file.replace('source-secrets', 'source-approvals'));
    const original = all.in(here);
    const copy = all.in(join(here, '..', 'copy'));
    const staging = { ...source, config: { url: 'https://staging.example/team' } } as unknown as SourceDoc;
    // Two approvals at once, one in each folder, lose neither.
    await Promise.all([original.approve('proj', source), copy.approve('proj', staging)]);
    expect(await original.approved('proj', source)).toBe(true);
    expect(await original.approved('proj', staging)).toBe(false);
    expect(await copy.approved('proj', staging)).toBe(true);
    expect(await copy.approved('proj', source)).toBe(false);
    expect(await original.approved('other', source)).toBe(false);
    await expect(all.in('relative/folder').approve('proj', source)).rejects.toThrow(/folder/);
    // Approvals kept for no folder, or for no project, approve nothing; the next approval writes the file afresh.
    for (const damaged of [{ proj: { team: ['x'] } }, { '': { [here]: { team: ['x'] } } }]) {
      writeFileSync(file.replace('source-secrets', 'source-approvals'), JSON.stringify(damaged));
      expect(await original.approved('proj', source)).toBe(false);
    }
    await original.approve('proj', source);
    expect(await original.approved('proj', source)).toBe(true);
    expect(Object.keys(JSON.parse(readFileSync(file.replace('source-secrets', 'source-approvals'), 'utf8')).proj)).toEqual([here]);
  });
});
