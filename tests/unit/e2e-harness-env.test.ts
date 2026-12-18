import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error the harness is plain JavaScript
import { launch, launchEnv } from '../e2e/harness.mjs';

// @ts-expect-error the device fixture is plain JavaScript
import { launchDevice } from '../e2e/fixtures/device-app.mjs';

describe('the e2e harness launch environment', () => {
  it('keeps the settings and Documents folders inside the run’s scratch folder', () => {
    const env = launchEnv('/scratch/run', {}, { SITEORIGIN_DOCUMENTS: '/Users/me/Documents', PATH: '/bin' });
    expect(env.SITEORIGIN_USER_DATA).toBe(join('/scratch/run', 'userdata'));
    expect(env.SITEORIGIN_DOCUMENTS).toBe(join('/scratch/run', 'documents'));
    expect(env.SITEORIGIN_HOME).toBe(join('/scratch/run', 'home'));
    expect(env.OPENAI_API_KEY).toBe('');
    expect(env.PATH).toBe('/bin');
  });

  it('lets a script override a provider key but never the Documents folder', () => {
    expect(launchEnv('/s', { OPENAI_API_KEY: 'k' }, {}).OPENAI_API_KEY).toBe('k');
    expect(launchEnv('/s', { SITEORIGIN_DOCUMENTS: '/elsewhere', SITEORIGIN_HOME: '/elsewhere' }, {}).SITEORIGIN_HOME).toBe(
      join('/s', 'home')
    );
  });

  it('never passes on the developer’s development theme folders, only those a script names (#3781)', () => {
    const shell = { SITEORIGIN_DEV_PACKS: '/themes/dist/packs', SITEORIGIN_ALLOW_DEV_PACKS: '1', PATH: '/bin' };
    const env = launchEnv('/s', {}, shell);
    expect(env).not.toHaveProperty('SITEORIGIN_DEV_PACKS');
    expect(env).not.toHaveProperty('SITEORIGIN_ALLOW_DEV_PACKS');
    expect(env.PATH).toBe('/bin');
    const named = launchEnv('/s', { SITEORIGIN_DEV_PACKS: '/fixture/packs', SITEORIGIN_ALLOW_DEV_PACKS: '1' }, shell);
    expect([named.SITEORIGIN_DEV_PACKS, named.SITEORIGIN_ALLOW_DEV_PACKS]).toEqual(['/fixture/packs', '1']);
  });

  it('never passes on the developer’s theme catalogue, only a fixture a script names (#4985)', () => {
    const shell = {
      SITEORIGIN_CATALOGUE_URL: 'https://themes.example.com/',
      SITEORIGIN_CATALOGUE_FIXTURE: '/fixtures/catalogue',
      PATH: '/bin'
    };
    const env = launchEnv('/s', {}, shell);
    expect(env).not.toHaveProperty('SITEORIGIN_CATALOGUE_URL');
    expect(env).not.toHaveProperty('SITEORIGIN_CATALOGUE_FIXTURE');
    expect(launchEnv('/s', { SITEORIGIN_CATALOGUE_FIXTURE: '/fixture/catalogue' }, shell).SITEORIGIN_CATALOGUE_FIXTURE).toBe(
      '/fixture/catalogue'
    );
  });

  it('starts with the committed themes unless a script asks for an empty theme registry (#5060)', () => {
    const shell = { SITEORIGIN_SKIP_BUNDLED_PACKS: '1', PATH: '/bin' };
    expect(launchEnv('/s', {}, shell)).not.toHaveProperty('SITEORIGIN_SKIP_BUNDLED_PACKS');
    expect(launchEnv('/s', { SITEORIGIN_SKIP_BUNDLED_PACKS: '1' }, shell).SITEORIGIN_SKIP_BUNDLED_PACKS).toBe('1');
  });

  it('keeps the hidden preview clickable on Windows without changing the model engine or other platforms', async () => {
    await mkdir('.tmp', { recursive: true });
    const work = await mkdtemp(join('.tmp', 'device-launch-'));
    try {
      const launches: { preload?: string; env: Record<string, string> }[] = [];
      const start = async (options: (typeof launches)[number]) => {
        launches.push(options);
        return { app: {}, win: {}, errors: [] };
      };
      const env = { SITEORIGIN_TEST_DEVICE: '1', SITEORIGIN_HEADLESS: '1' };
      for (const os of ['win32', 'darwin', 'linux', 'win32']) await launchDevice(work, env, start, os);
      expect(launches.map((o) => o.preload)).toEqual([join(work, 'compositor.cjs'), undefined, undefined, join(work, 'compositor.cjs')]);
      expect(await readFile(join(work, 'compositor.cjs'), 'utf8')).toBe("require('electron').app.disableHardwareAcceleration();\n");
      for (const options of launches) expect(options.env).toMatchObject({ ...env, SITEORIGIN_USER_DATA: join(work, 'userdata') });
    } finally {
      await rm(work, { force: true, recursive: true });
    }
  });

  it('launch() hands the app that environment', async () => {
    let seen: Record<string, string> | undefined;
    await launch('/scratch/run', {}, {}, async (o: { env: Record<string, string> }) => ((seen = o.env), { app: {}, win: {}, errors: [] }));
    expect(seen?.SITEORIGIN_DOCUMENTS).toBe(join('/scratch/run', 'documents'));
  });
});
