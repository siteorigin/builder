/**
 * The notice that tells a project's author a newer release of its theme exists (#5460): when it shows, which release it
 * names (installed here, or only in the theme catalogue), and its dismissal for that release, which a later release
 * undoes.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ThemeCatalogueEntry, ThemeCatalogueView } from '@catalogue/theme-catalogue';
import {
  dismissedThemeRelease,
  dismissThemeRelease,
  themeReleaseNotice,
  themeReleaseOffers,
  type ThemeReleaseFacts
} from '../../src/renderer/src/lib/theme-release-notice';

const digest = (version: string) => `aurora-${version}`.padEnd(64, '0');

const kept = new Map<string, string>();
const storage = {
  getItem: (k: string) => kept.get(k) ?? null,
  setItem: (k: string, v: string) => void kept.set(k, String(v)),
  removeItem: (k: string) => void kept.delete(k)
};
vi.stubGlobal('localStorage', storage);
beforeEach(() => kept.clear());

/** Aurora in the catalogue, with these releases, the newest first. */
function aurora(...versions: string[]): ThemeCatalogueEntry {
  return {
    id: 'aurora',
    name: 'Aurora',
    description: 'For a calm site.',
    author: 'SiteOrigin',
    license: 'GPL-3.0-or-later',
    tags: [],
    releases: versions.map((version) => ({
      version,
      digest: digest(version),
      publishedAt: '2026-11-01T00:00:00.000Z',
      size: 4096,
      offers: { siteKits: [], styleVariations: [], fonts: [], covers: [] }
    })),
    installed: { state: 'installed', version: '1.0.0', source: 'user' }
  };
}

const view = (over: Partial<ThemeCatalogueView> = {}): ThemeCatalogueView =>
  ({
    state: 'fresh',
    checkedAt: '2026-12-09T09:05:00Z',
    index: null,
    themes: [aurora('1.0.0')],
    revoked: [],
    featured: [],
    canCheck: true,
    ...over
  }) as ThemeCatalogueView;

const release = (version: string) => ({ version, digest: digest(version), source: 'user' as const, firstParty: true, id: 'aurora' });

/** A project on Aurora 1.0.0, pinned by digest, with only that release installed, and a catalogue offering nothing newer. */
const facts = (over: Partial<ThemeReleaseFacts> = {}): ThemeReleaseFacts => ({
  themeId: 'aurora',
  adopted: release('1.0.0'),
  pinned: true,
  current: release('1.0.0'),
  installed: undefined,
  view: view(),
  readOnly: false,
  remote: false,
  designLocked: false,
  ...over
});

/** The installed release Project health offers (ThemeUpdates.release). */
const offered = (version: string) => ({ name: 'Aurora', version, digest: digest(version), from: '1.0.0' });

describe('the newer theme release a project is told of (#5460)', () => {
  it('names a newer release installed here, which Project health offers as it is', () => {
    const f = facts({ current: release('1.1.0'), installed: offered('1.1.0') });
    expect(themeReleaseNotice(f, undefined)).toEqual({
      kind: 'installed',
      theme: 'aurora',
      name: 'Aurora',
      version: '1.1.0',
      digest: digest('1.1.0'),
      from: '1.0.0'
    });
  });

  it('names a newer release only the theme catalogue offers, to download beside the project’s own', () => {
    const f = facts({ view: view({ themes: [aurora('1.2.0', '1.0.0')] }) });
    expect(themeReleaseNotice(f, undefined)).toMatchObject({
      kind: 'catalogue',
      theme: 'aurora',
      name: 'Aurora',
      version: '1.2.0',
      digest: digest('1.2.0'),
      from: '1.0.0',
      available: { entry: { id: 'aurora' }, release: { version: '1.2.0' } }
    });
  });

  it('names the release installed here before a later one in the catalogue, which Project health lists beside it', () => {
    // A later release can hold back what the installed one allows, and downloading it would take the installed one's place.
    const f = facts({ current: release('1.1.0'), installed: offered('1.1.0'), view: view({ themes: [aurora('1.2.0', '1.1.0')] }) });
    expect(themeReleaseNotice(f, undefined)).toMatchObject({ kind: 'installed', version: '1.1.0', from: '1.0.0' });
    expect(themeReleaseOffers(f)).toMatchObject({ installed: { version: '1.1.0' }, catalogue: { kind: 'catalogue', version: '1.2.0' } });
    // The catalogue's newest is the one installed: nothing to download.
    const same = facts({ current: release('1.1.0'), installed: offered('1.1.0'), view: view({ themes: [aurora('1.1.0')] }) });
    expect(themeReleaseOffers(same).catalogue).toBeNull();
  });

  it('says nothing when there is no newer release', () => {
    expect(themeReleaseNotice(facts(), undefined)).toBeNull();
    // An installed offer no newer than the project's own (a 1.0.0 offered to a project on 1.0.0, or an older one).
    expect(themeReleaseNotice(facts({ installed: offered('1.0.0') }), undefined)).toBeNull();
    expect(themeReleaseNotice(facts({ adopted: release('1.2.0'), installed: offered('1.1.0') }), undefined)).toBeNull();
    // A catalogue release equal to the project's own, with an older one loaded under the ID.
    const equal = facts({ adopted: release('1.5.0'), current: release('1.0.0'), view: view({ themes: [aurora('1.5.0')] }) });
    expect(themeReleaseNotice(equal, undefined)).toBeNull();
    // A catalogue update of the release loaded that is no newer than the project's own isn't one for the project.
    const older = facts({ adopted: release('2.0.0'), current: release('1.0.0'), view: view({ themes: [aurora('1.5.0')] }) });
    expect(themeReleaseNotice(older, undefined)).toBeNull();
  });

  it('stays away once dismissed for that release, and comes back for a later one', () => {
    const installed = facts({ current: release('1.1.0'), installed: offered('1.1.0') });
    expect(themeReleaseNotice(installed, '1.1.0')).toBeNull();
    // Dismissed at a later release, an earlier one says nothing either.
    expect(themeReleaseNotice(installed, '1.2.0')).toBeNull();
    // Dismissed at 1.1.0 while it was installed, a later release in the catalogue is said.
    const later = { ...installed, view: view({ themes: [aurora('1.2.0', '1.1.0')] }) };
    expect(themeReleaseNotice(later, '1.1.0')).toMatchObject({ kind: 'catalogue', version: '1.2.0' });
    // Dismissed at 1.9.0, 1.10.0 is later (by version, not by text), installed here or not.
    const tenth = facts({ current: release('1.10.0'), installed: offered('1.10.0') });
    expect(themeReleaseNotice(tenth, '1.9.0')).toMatchObject({ kind: 'installed', version: '1.10.0' });
    // Dismissed at a catalogue release, and that release installed since with a later one listed: the later one is said.
    const since = facts({ current: release('2.0.0'), installed: offered('2.0.0'), view: view({ themes: [aurora('3.0.0', '2.0.0')] }) });
    expect(themeReleaseNotice(since, '2.0.0')).toMatchObject({ kind: 'catalogue', version: '3.0.0' });
    // Dismissal is the notice's alone: Project health still lists the release.
    expect(themeReleaseOffers(installed).installed).toMatchObject({ version: '1.1.0' });
  });

  it('says nothing for a project on a withdrawn release: its replacement is offered in its place', () => {
    const revoked = [{ theme: 'aurora', version: '1.0.0', digest: digest('1.0.0'), reason: 'A security fix.' }];
    const f = facts({ current: release('1.1.0'), installed: offered('1.1.0'), view: view({ revoked, themes: [aurora('1.2.0')] }) });
    expect(themeReleaseNotice(f, undefined)).toBeNull();
    expect(themeReleaseOffers(f)).toEqual({ installed: null, catalogue: null });
    // A withdrawal of another release changes nothing.
    const other = [{ theme: 'aurora', version: '0.9.0', digest: digest('0.9.0'), reason: 'Old.' }];
    expect(
      themeReleaseNotice(facts({ current: release('1.1.0'), installed: offered('1.1.0'), view: view({ revoked: other }) }), undefined)
    ).toMatchObject({
      version: '1.1.0'
    });
    // Nor of a newer installed release that was itself withdrawn.
    const target = [{ theme: 'aurora', version: '1.1.0', digest: digest('1.1.0'), reason: 'A bad build.' }];
    expect(
      themeReleaseNotice(facts({ current: release('1.1.0'), installed: offered('1.1.0'), view: view({ revoked: target }) }), undefined)
    ).toBeNull();
  });

  it('says nothing for a development release, or a release no digest pins', () => {
    const catalogue = view({ themes: [aurora('1.2.0')] });
    const dev = { ...release('1.0.0'), source: 'dev' as const };
    expect(themeReleaseNotice(facts({ adopted: dev, current: dev, view: catalogue }), undefined)).toBeNull();
    // A development release adopted, with a newer one installed beside it: nothing either.
    expect(themeReleaseNotice(facts({ adopted: dev, current: release('1.1.0'), installed: offered('1.1.0') }), undefined)).toBeNull();
    expect(themeReleaseNotice(facts({ pinned: false, view: catalogue }), undefined)).toBeNull();
    expect(themeReleaseNotice(facts({ adopted: { ...release('1.0.0'), digest: undefined }, view: catalogue }), undefined)).toBeNull();
    // The release loaded is a development one: the catalogue has nothing to replace it with.
    expect(themeReleaseNotice(facts({ current: dev, view: catalogue }), undefined)).toBeNull();
  });

  it('says nothing for a project open read-only, or another computer’s project in a live session', () => {
    const f = facts({ current: release('1.1.0'), installed: offered('1.1.0'), view: view({ themes: [aurora('1.2.0')] }) });
    expect(themeReleaseNotice({ ...f, readOnly: true }, undefined)).toBeNull();
    expect(themeReleaseNotice({ ...f, remote: true }, undefined)).toBeNull();
  });

  it('says nothing while the site’s design is locked in Content mode, though Project health lists the update', () => {
    const f = facts({ current: release('1.1.0'), installed: offered('1.1.0'), designLocked: true });
    expect(themeReleaseNotice(f, undefined)).toBeNull();
    expect(themeReleaseOffers(f).installed).toMatchObject({ version: '1.1.0' });
  });

  it('says nothing until the catalogue has been read, nor from one that can’t offer updates', () => {
    const f = facts({ current: release('1.1.0'), installed: offered('1.1.0') });
    expect(themeReleaseNotice({ ...f, view: null }, undefined)).toBeNull();
    // An expired catalogue offers no download, but the release installed here is still said.
    const expired = {
      ...f,
      view: view({ state: 'expired', reason: 'It expired.', themes: [aurora('1.2.0')] } as Partial<ThemeCatalogueView>)
    };
    expect(themeReleaseNotice(expired, undefined)).toMatchObject({ kind: 'installed', version: '1.1.0' });
    expect(themeReleaseOffers(expired).catalogue).toBeNull();
    // A saved copy, not checked just now, still offers its release to download.
    const stale = facts({ view: view({ state: 'stale', reason: 'Offline.', themes: [aurora('1.2.0')] } as Partial<ThemeCatalogueView>) });
    expect(themeReleaseNotice(stale, undefined)).toMatchObject({ kind: 'catalogue', version: '1.2.0' });
  });

  it('offers no download for a release that isn’t SiteOrigin’s, installed in the person’s themes', () => {
    const catalogue = view({ themes: [aurora('1.2.0')] });
    expect(themeReleaseNotice(facts({ current: { ...release('1.0.0'), firstParty: false }, view: catalogue }), undefined)).toBeNull();
    expect(themeReleaseNotice(facts({ current: { ...release('1.0.0'), source: 'bundled' }, view: catalogue }), undefined)).toBeNull();
    // Nor for a release of another theme loaded under the lookup.
    expect(themeReleaseNotice(facts({ current: { ...release('1.0.0'), id: 'harbor' }, view: catalogue }), undefined)).toBeNull();
  });
});

describe('a dismissed notice, remembered on this computer (#5460)', () => {
  it('remembers the release each project’s notice was dismissed at, never lowering it', () => {
    expect(dismissedThemeRelease('p1', 'aurora')).toBeUndefined();
    dismissThemeRelease('p1', 'aurora', '1.1.0');
    expect(dismissedThemeRelease('p1', 'aurora')).toBe('1.1.0');
    expect(dismissedThemeRelease('p2', 'aurora')).toBeUndefined();
    expect(dismissedThemeRelease('p1', 'harbor')).toBeUndefined();
    dismissThemeRelease('p1', 'aurora', '1.0.5');
    expect(dismissedThemeRelease('p1', 'aurora')).toBe('1.1.0');
    dismissThemeRelease('p1', 'aurora', '1.2.0');
    expect(dismissedThemeRelease('p1', 'aurora')).toBe('1.2.0');
    // By version, not by text: 1.10.0 is later than 1.9.0.
    dismissThemeRelease('p3', 'aurora', '1.10.0');
    dismissThemeRelease('p3', 'aurora', '1.9.0');
    expect(dismissedThemeRelease('p3', 'aurora')).toBe('1.10.0');
  });

  it('forgets the least recently dismissed once it remembers 500', () => {
    for (let i = 0; i < 501; i++) dismissThemeRelease(`p${i}`, 'aurora', '1.0.0');
    expect(dismissedThemeRelease('p0', 'aurora')).toBeUndefined();
    expect(dismissedThemeRelease('p1', 'aurora')).toBe('1.0.0');
    expect(dismissedThemeRelease('p500', 'aurora')).toBe('1.0.0');
    // Dismissing one again makes it the most recent.
    dismissThemeRelease('p1', 'aurora', '1.1.0');
    dismissThemeRelease('p501', 'aurora', '1.0.0');
    expect(dismissedThemeRelease('p1', 'aurora')).toBe('1.1.0');
    expect(dismissedThemeRelease('p2', 'aurora')).toBeUndefined();
  });

  it('ignores what it can’t read, and carries on when storage refuses', () => {
    kept.set(
      'theme-release-notices-dismissed',
      JSON.stringify([
        ['p1\naurora', 'not a version'],
        'junk',
        ['p4\naurora'],
        [7, '1.0.0'],
        ['p2\naurora', '9.0.0', 'extra'],
        ['p2\naurora', '2.0.0']
      ])
    );
    expect(dismissedThemeRelease('p1', 'aurora')).toBeUndefined();
    expect(dismissedThemeRelease('p2', 'aurora')).toBe('2.0.0');
    kept.set('theme-release-notices-dismissed', '{not json');
    expect(dismissedThemeRelease('p2', 'aurora')).toBeUndefined();
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      }
    });
    try {
      expect(() => dismissThemeRelease('p1', 'aurora', '1.1.0')).not.toThrow();
      expect(dismissedThemeRelease('p1', 'aurora')).toBeUndefined();
    } finally {
      vi.stubGlobal('localStorage', storage);
    }
  });
});
