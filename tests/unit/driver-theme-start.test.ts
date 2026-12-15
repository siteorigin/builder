// A driver session started from a theme an author is making (#3781): the development folders reach the app only from
// the driver's own environment, session.start makes a new project from a loaded theme's starter and variation, and a
// theme, starter or variation the app did not load is refused, saying what there is.
import { describe, expect, it } from 'vitest';
import { DriverError } from '../driver/protocol.ts';
import { DEV_PACKS_OPT_IN, driverDevPacks, parseStartArgs, sessionEnv, sessionThemes, startProjectProblem } from '../driver/session.ts';

const paths = {
  root: '/r',
  profile: '/r/profile',
  workspace: '/r/workspace',
  projects: '/r/workspace/SiteOrigin',
  imports: '/r/imports',
  exports: '/r/exports',
  home: '/r/home',
  tmp: '/r/tmp',
  artifacts: '/r/artifacts'
};

describe('development theme folders', () => {
  it('reach the app only from the driver’s own opt-in, as absolute folders, with automated launches allowed to read them', () => {
    const env = sessionEnv(paths, {
      base: { PATH: '/bin', [DEV_PACKS_OPT_IN]: '/themes/dist/packs:/themes/dist/packs-dev' },
      platform: 'darwin'
    });
    expect(env.SITEORIGIN_DEV_PACKS).toBe('/themes/dist/packs:/themes/dist/packs-dev');
    expect(env.SITEORIGIN_ALLOW_DEV_PACKS).toBe('1');
  });

  it('never passes on the caller’s own SITEORIGIN_DEV_PACKS', () => {
    const env = sessionEnv(paths, { base: { PATH: '/bin', SITEORIGIN_DEV_PACKS: '/elsewhere', SITEORIGIN_ALLOW_DEV_PACKS: '1' } });
    expect(env).not.toHaveProperty('SITEORIGIN_DEV_PACKS');
    expect(env).not.toHaveProperty('SITEORIGIN_ALLOW_DEV_PACKS');
  });

  it('reads a relative folder from the driver’s folder, and skips empty entries', () => {
    expect(driverDevPacks({ [DEV_PACKS_OPT_IN]: 'dist/packs: :/abs' }, '/work', 'darwin')).toEqual(['/work/dist/packs', '/abs']);
    // Windows lists split on ; (a drive's colon is part of a path) and resolve against a Windows folder.
    expect(driverDevPacks({ [DEV_PACKS_OPT_IN]: 'C:\\themes\\packs; dist\\packs-dev' }, 'D:\\work', 'win32')).toEqual([
      'C:\\themes\\packs',
      'D:\\work\\dist\\packs-dev'
    ]);
    expect(driverDevPacks({}, '/work')).toEqual([]);
  });
});

describe('named starter projects', () => {
  it.each(['business-v1', 'studio-v1', 'journal-v1', 'media-v1', 'locked-v1', 'menu-v1', 'custom-v1', 'blank-v1'])(
    'accepts the named project %s without opting into any other starter',
    (fixture) => {
      expect(parseStartArgs({ fixture }).fixture).toBe(fixture);
      expect(() => parseStartArgs({ fixture, project: { theme: 'foundation', starter: 'blank' } })).toThrow(DriverError);
    }
  );
});

describe('session.start with a project', () => {
  it('takes a theme, a starter, and optionally a variation and sample pictures', () => {
    expect(parseStartArgs({ project: { theme: 'harbour', starter: 'business', variation: 'night', sampleImages: true } })).toEqual({
      project: { theme: 'harbour', starter: 'business', variation: 'night', sampleImages: true }
    });
    expect(parseStartArgs({ fixture: 'welcome', project: { theme: 'harbour', starter: 'showcase' } }).project).toEqual({
      theme: 'harbour',
      starter: 'showcase'
    });
  });

  it('refuses a project beside a fixture, a missing starter, and anything else in it', () => {
    expect(() => parseStartArgs({ fixture: 'business-v1', project: { theme: 'harbour', starter: 'business' } })).toThrow(DriverError);
    expect(() => parseStartArgs({ project: { theme: 'harbour' } })).toThrow(/project.starter/);
    expect(() => parseStartArgs({ project: { theme: 'Harbour!', starter: 'business' } })).toThrow(/project.theme/);
    expect(() => parseStartArgs({ project: { theme: 'harbour', starter: 'business', pages: 3 } })).toThrow(/does not take "pages"/);
    expect(() => parseStartArgs({ project: 'harbour' })).toThrow(/is an object/);
  });
});

describe('the themes a session loaded', () => {
  const themes = sessionThemes({
    packs: [
      {
        id: 'harbour',
        name: 'Harbour',
        version: '0.1.0',
        source: 'dev',
        siteKits: [
          { id: 'studio', name: 'Studio', pages: [{ key: 'home' }, { key: 'about' }] },
          { id: 'business', name: 'Business', pages: [{ key: 'home' }] }
        ],
        styleVariations: [{ id: 'night', name: 'Night' }],
        defaults: { siteKit: 'business' }
      },
      { id: 'harbour-alt', name: 'Harbour Alt', version: '0.1.0', source: 'dev', devOnly: true }
    ],
    refused: [{ dir: '/themes/dist/packs/broken', packId: 'broken', reason: 'Its pack.json is not valid.', dev: true }],
    devDirs: ['/themes/dist/packs']
  });

  it('lists each theme’s starters, its default kit first, and its variations', () => {
    expect(themes.loaded[0]).toEqual({
      id: 'harbour',
      name: 'Harbour',
      version: '0.1.0',
      source: 'dev',
      devOnly: false,
      starters: [
        { id: 'business', name: 'Business', pages: ['home'] },
        { id: 'studio', name: 'Studio', pages: ['home', 'about'] },
        { id: 'blank', name: 'Blank', pages: [] },
        { id: 'showcase', name: 'Showcase', pages: [] }
      ],
      variations: [{ id: 'night', name: 'Night' }]
    });
    expect(themes.refused).toEqual([
      { dir: '/themes/dist/packs/broken', packId: 'broken', reason: 'Its pack.json is not valid.', dev: true }
    ]);
    expect(themes.devDirs).toEqual(['/themes/dist/packs']);
  });

  it('refuses a theme, starter or variation the app did not load, saying what there is', () => {
    expect(startProjectProblem({ theme: 'harbour', starter: 'studio', variation: 'night' }, themes)).toBeNull();
    expect(startProjectProblem({ theme: 'broken', starter: 'business' }, themes)).toBe(
      'The theme "broken" was refused: Its pack.json is not valid.'
    );
    expect(startProjectProblem({ theme: 'nope', starter: 'business' }, themes)).toMatch(/No theme "nope" is loaded. Loaded: harbour/);
    expect(startProjectProblem({ theme: 'harbour', starter: 'journal' }, themes)).toMatch(
      /no starter "journal".*business, studio, blank, showcase/
    );
    expect(startProjectProblem({ theme: 'harbour', starter: 'studio', variation: 'day' }, themes)).toMatch(
      /no style variation "day".*night/
    );
    expect(startProjectProblem({ theme: 'harbour', starter: 'showcase', variation: 'night' }, themes)).toMatch(
      /showcase is drawn in the theme’s own style/
    );
    expect(startProjectProblem({ theme: 'harbour-alt', starter: 'blank' }, themes)).toMatch(/development fixture/);
  });

  it('finds a release refused before its ID was read by its folder', () => {
    const early = { ...themes, refused: [{ dir: '/themes/dist/packs/early', packId: null, reason: 'No pack.json.', dev: true }] };
    expect(startProjectProblem({ theme: 'early', starter: 'blank' }, early)).toBe('The theme "early" was refused: No pack.json.');
  });
});
