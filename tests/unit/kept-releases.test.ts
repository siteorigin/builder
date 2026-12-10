/**
 * Which earlier releases of installed themes stay kept for the projects that adopted them, and which collection lets go
 * (#5350, src/main/packs/kept-releases.ts).
 */
import { describe, expect, it } from 'vitest';
import type { ComponentDefinition } from '@shared/types';
import type { ThemePack } from '@catalogue/pack';
import { keptReleasesToDrop, lockPin, type KeptCollection } from '../../src/main/packs/kept-releases';

const D = (c: string) => c.repeat(64);

/** A release of `id` with `digest`, bringing the code in `code` when given. */
function release(id: string, digest: string, over: Partial<ThemePack> = {}, code: string[] = []): ThemePack {
  return {
    id,
    name: id,
    version: '1.0.0',
    license: 'MIT',
    description: '',
    tokens: [],
    baseCss: '',
    fonts: [],
    components: code.map((source, i) => ({ id: `${id}-c${i}`, kind: 'code', source }) as unknown as ComponentDefinition),
    aiProfile: { guidance: [] },
    digest,
    source: 'user',
    ...over
  };
}

const collection = (over: Partial<KeptCollection>): KeptCollection => ({
  folders: [],
  kept: [],
  current: [],
  inUse: [],
  recent: [],
  revoked: () => false,
  ...over
});

describe('collecting the releases kept for projects', () => {
  const current = release('studio', D('c'), { version: '1.2.0' });
  const a = release('studio', D('a'), { version: '1.0.0' });
  const b = release('studio', D('b'), { version: '1.1.0' });
  const folders = [
    { id: 'studio', digest: D('a') },
    { id: 'studio', digest: D('b') }
  ];

  it('keeps what a recent project or the open one records, and lets the rest go', () => {
    const base = collection({ folders, kept: [a, b], current: [current] });
    expect(keptReleasesToDrop(base)).toEqual(folders);
    expect(keptReleasesToDrop({ ...base, recent: [{ id: 'studio', digest: D('a') }] })).toEqual([folders[1]]);
    expect(keptReleasesToDrop({ ...base, inUse: [{ id: 'studio', digest: D('b') }], recent: [{ id: 'studio', digest: D('a') }] })).toEqual(
      []
    );
    // A pin of another theme with the same digest keeps nothing of this one.
    expect(keptReleasesToDrop({ ...base, recent: [{ id: 'other', digest: D('a') }] })).toEqual(folders);
  });

  it('lets a withdrawn release go unless the open project or an AI run’s checkpoint uses it', () => {
    const base = collection({ folders, kept: [a, b], current: [current], recent: folders, revoked: (d) => d === D('a') });
    expect(keptReleasesToDrop(base)).toEqual([folders[0]]);
    expect(keptReleasesToDrop({ ...base, inUse: [folders[0]] })).toEqual([]);
  });

  it('keeps a recorded release whether or not it loaded, and counts the releases of a theme no longer installed as unneeded', () => {
    // b's folder didn't load (a read that failed once): a recent project recording it still needs it.
    expect(keptReleasesToDrop(collection({ folders, kept: [a], current: [current], recent: folders }))).toEqual([]);
    expect(keptReleasesToDrop(collection({ folders, kept: [a], current: [current], recent: [folders[0]] }))).toEqual([folders[1]]);
    // The theme's own release didn't load this time, its folder still there: installed all the same.
    expect(keptReleasesToDrop(collection({ folders, kept: [a, b], current: [], installedFolders: ['studio'], recent: folders }))).toEqual(
      []
    );
    // No release of the theme installed (its removal stopped part way): nothing to keep its releases beside.
    expect(keptReleasesToDrop(collection({ folders, kept: [a, b], current: [], recent: folders }))).toEqual(folders);
    expect(
      keptReleasesToDrop(collection({ folders, kept: [a, b], current: [{ ...current, source: 'bundled' }], recent: folders }))
    ).toEqual(folders);
    // Another theme installed is not this one.
    expect(
      keptReleasesToDrop(
        collection({ folders, kept: [a, b], current: [release('other', D('o'))], installedFolders: ['other'], recent: folders })
      )
    ).toEqual(folders);
    expect(keptReleasesToDrop(collection({ folders, kept: [a, b], current: [{ ...current, source: 'dev' }], recent: folders }))).toEqual(
      folders
    );
    expect(keptReleasesToDrop(collection({ folders, kept: [a, b], current: [], inUse: [folders[0]] }))).toEqual([folders[1]]);
    // In use, a release is kept even while its folder doesn't load: the project open with it may yet need it.
    expect(keptReleasesToDrop(collection({ folders, kept: [], current: [current], inUse: [folders[1]] }))).toEqual([folders[0]]);
    // Recorded or used by another theme's release with the same digest: not this one's.
    expect(keptReleasesToDrop(collection({ folders, kept: [a, b], current: [current], inUse: [{ id: 'other', digest: D('a') }] }))).toEqual(
      folders
    );
    expect(
      keptReleasesToDrop(collection({ folders, kept: [a, b], current: [current], recent: [{ id: 'other', digest: D('b') }] }))
    ).toEqual(folders);
  });

  it('counted as recorded by every recent project when their pins can’t be trusted, lets go only withdrawn releases nothing open uses', () => {
    // As collection does when a recent project's lock didn't answer in time (index.ts dropUnneededKeptReleases).
    const unsettled = collection({ folders, kept: [a, b], current: [current], recent: folders, revoked: (d) => d === D('b') });
    expect(keptReleasesToDrop(unsettled)).toEqual([folders[1]]);
    expect(keptReleasesToDrop({ ...unsettled, inUse: [folders[1]] })).toEqual([]);
  });

  it('keeps a first-party release whose code an unsigned theme that stays reuses, which nothing loaded under an ID brings', () => {
    const signedOld = release('foundation', D('f'), { signed: true, firstParty: true }, ['<p>Old hero</p>']);
    const foundation = release('foundation', D('e'), { signed: true, firstParty: true, version: '2.0.0' }, ['<p>New hero</p>']);
    const unsigned = release('remix', D('r'), {}, ['<p>Old hero</p>']);
    const keptFolders = [{ id: 'foundation', digest: D('f') }];
    const base = collection({ folders: keptFolders, kept: [signedOld], current: [foundation, unsigned] });
    expect(keptReleasesToDrop(base)).toEqual([]);
    // Brought by the release loaded under the ID too: not needed for it.
    expect(keptReleasesToDrop({ ...base, current: [{ ...foundation, components: signedOld.components }, unsigned] })).toEqual(keptFolders);
    // No unsigned theme reuses it.
    expect(keptReleasesToDrop({ ...base, current: [foundation] })).toEqual(keptFolders);
    // A kept unsigned release that stays counts too; one that goes doesn't.
    const keptUnsigned = release('remix', D('q'), { version: '0.9.0' }, ['<p>Old hero</p>']);
    const both = [...keptFolders, { id: 'remix', digest: D('q') }];
    const withKept = collection({ folders: both, kept: [signedOld, keptUnsigned], current: [foundation, { ...unsigned, components: [] }] });
    expect(keptReleasesToDrop(withKept)).toEqual(both);
    expect(keptReleasesToDrop({ ...withKept, recent: [{ id: 'remix', digest: D('q') }] })).toEqual([]);
  });
});

describe('a project’s pin', () => {
  it('is the release its theme lock records by digest, for its own theme', () => {
    const theme = { id: 'studio', version: '1.0.0', digest: D('a') };
    expect(lockPin({ site: { themeId: 'studio' }, themeLock: { theme } })).toEqual({ id: 'studio', digest: D('a') });
    // A lock file on its own names its theme.
    expect(lockPin({ themeLock: { theme } })).toEqual({ id: 'studio', digest: D('a') });
    expect(lockPin({ site: { themeId: 'other' }, themeLock: { theme } })).toBeNull();
    expect(lockPin({ site: { themeId: 'studio' }, themeLock: { theme: { id: 'studio', version: '1.0.0' } } })).toBeNull();
    expect(lockPin({ site: { themeId: 'studio' }, themeLock: { theme: { ...theme, digest: `sha256:${D('a')}` } } })).toBeNull();
    expect(lockPin(null)).toBeNull();
  });
});
