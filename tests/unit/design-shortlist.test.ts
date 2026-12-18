/**
 * The designs saved in New project (#6987, renderer/src/lib/design-shortlist.ts): kept on this computer by theme and
 * kit, with the release and style each was saved in; and what one can still be opened as, which is the very release
 * saved or, said to be gone, another version for the author to choose.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getTheme } from '@catalogue/index';
import type { ThemeCatalogueEntry, ThemeCatalogueRelease } from '@catalogue/theme-catalogue';
import type { ProjectThemeChoice } from '@catalogue/theme-choices';
import { designThemes } from '../../src/renderer/src/lib/design-gallery';
import {
  designToSave,
  missingText,
  removeSavedDesign,
  savedDesignNow,
  savedDesigns,
  savedKey,
  savedState,
  saveDesign,
  subscribeSavedDesigns,
  type SavedDesign,
  type ThemesNow
} from '../../src/renderer/src/lib/design-shortlist';

const KEY = 'siteorigin.designShortlist';

function release(version: string, digest: string, kits: string[], styles: string[] = ['night']): ThemeCatalogueRelease {
  return {
    version,
    digest: digest.repeat(64),
    size: 1,
    publishedAt: '2026-11-01T00:00:00.000Z',
    offers: {
      defaultKit: kits[0],
      fonts: [],
      styleVariations: styles.map((id) => ({ id, name: id[0].toUpperCase() + id.slice(1), swatches: ['#000'] })),
      siteKits: kits.map((id) => ({
        id,
        name: id[0].toUpperCase() + id.slice(1),
        description: '',
        siteTypes: ['business'],
        tags: [],
        pages: [{ key: 'home', title: 'Home' }],
        home: 'home',
        ...(id === 'gallery' ? { variation: 'night' } : {}),
        samplePictures: false
      })),
      covers: []
    }
  };
}

/** A theme the catalogue offers, its newest release first. */
function harbor(...releases: ThemeCatalogueRelease[]): Extract<ProjectThemeChoice, { kind: 'available' }> {
  const theme: ThemeCatalogueEntry = {
    id: 'harbor',
    name: 'Harbor',
    description: '',
    author: 'SiteOrigin',
    license: 'GPL-3.0-or-later',
    tags: [],
    installed: { state: 'not-installed' },
    releases
  };
  return { kind: 'available', theme, release: releases[0] };
}

const v1 = release('1.0.0', 'a', ['cafe', 'gallery']);

/** A kit of the choice's theme as New project saves it. */
function save(choice: ProjectThemeChoice, kit: string, variation?: string): SavedDesign {
  const [theme] = designThemes([choice]);
  return designToSave(
    theme,
    theme.kits.find((k) => k.id === kit)!,
    variation
  );
}

type Missing = Extract<ReturnType<typeof savedDesignNow>, { state: 'missing' }>;

/** The themes on offer, with a fresh catalogue that lists the ones it offers. */
const at = (choices: readonly ProjectThemeChoice[], change: Partial<ThemesNow> = {}): ThemesNow => ({
  choices,
  catalogue: choices.flatMap((c) => (c.kind === 'available' ? [c.theme] : [])),
  checking: false,
  ...change
});

describe('the designs saved in New project', () => {
  let store: Map<string, string>;
  beforeEach(() => {
    store = new Map();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v)
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('keeps two kits of one theme apart, in the order saved, and takes one away without the other', () => {
    const told = vi.fn();
    const stop = subscribeSavedDesigns(told);
    expect(saveDesign(save(harbor(v1), 'cafe'))).toBe(true);
    expect(saveDesign(save(harbor(v1), 'gallery'))).toBe(true);
    expect(savedDesigns().map((d) => d.starter)).toEqual(['cafe', 'gallery']);
    // The same list while nothing changes, as useSyncExternalStore needs.
    expect(savedDesigns()).toBe(savedDesigns());
    expect(removeSavedDesign(savedKey({ themeId: 'harbor', starter: 'cafe' }))).toBe(true);
    expect(savedDesigns().map((d) => d.starter)).toEqual(['gallery']);
    expect(told).toHaveBeenCalledTimes(3);
    stop();
    saveDesign(save(harbor(v1), 'cafe'));
    expect(told).toHaveBeenCalledTimes(3);
  });

  it('keeps kits of the same ID from two themes apart', () => {
    const cafe = save(harbor(v1), 'cafe');
    saveDesign(cafe);
    // Two themes may share a name as well: the theme's ID tells them apart.
    saveDesign({ ...cafe, themeId: 'meadow' });
    expect(savedDesigns().map((d) => d.themeId)).toEqual(['harbor', 'meadow']);
    removeSavedDesign(savedKey(cafe));
    expect(savedDesigns().map((d) => [d.themeId, d.starter])).toEqual([['meadow', 'cafe']]);
  });

  it('remembers the style it was shown in, the kit’s own included, and replaces it in place when saved again', () => {
    saveDesign(save(harbor(v1), 'cafe', 'night'));
    // Night is the gallery kit's own style: chosen by name or not, it is saved the same.
    saveDesign(save(harbor(v1), 'gallery'));
    expect(save(harbor(v1), 'gallery', 'night')).toEqual(savedDesigns()[1]);
    expect(savedDesigns()).toMatchObject([
      { starter: 'cafe', variation: 'night', variationName: 'Night' },
      { starter: 'gallery', variation: 'night', variationName: 'Night' }
    ]);
    saveDesign(save(harbor(v1), 'cafe'));
    expect(savedDesigns().map((d) => [d.starter, d.variation])).toEqual([
      ['cafe', undefined],
      ['gallery', 'night']
    ]);
    // A style chosen over the kit's own is the one saved.
    const styled = harbor(release('1.0.0', 'a', ['gallery'], ['night', 'dusk']));
    expect(save(styled, 'gallery', 'dusk')).toMatchObject({ variation: 'dusk', variationName: 'Dusk' });
  });

  it('keeps the version saved last, as its own, until it is replaced by another', () => {
    const next = harbor(release('1.1.0', 'b', ['cafe']));
    saveDesign(save(harbor(v1), 'cafe'));
    saveDesign(save(harbor(v1), 'gallery'));
    // Another version looked at changes nothing that is saved; saving it does.
    expect(savedDesignNow(savedDesigns()[0], at([next])).state).toBe('missing');
    saveDesign(save(next, 'cafe'));
    expect(savedDesigns().map((d) => [d.starter, d.release, d.digest])).toEqual([
      ['cafe', '1.1.0', 'b'.repeat(64)],
      ['gallery', '1.0.0', 'a'.repeat(64)]
    ]);
    expect(savedDesigns().map((d) => savedDesignNow(d, at([next])).state)).toEqual(['ready', 'missing']);
  });

  it('says so when a design can’t be kept, and the list stays as it was', () => {
    saveDesign(save(harbor(v1), 'cafe'));
    const told = vi.fn();
    const stop = subscribeSavedDesigns(told);
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: () => {
        throw new Error('QuotaExceededError');
      }
    });
    expect(saveDesign(save(harbor(v1), 'gallery'))).toBe(false);
    expect(removeSavedDesign(savedKey({ themeId: 'harbor', starter: 'cafe' }))).toBe(false);
    expect(savedDesigns().map((d) => d.starter)).toEqual(['cafe']);
    vi.stubGlobal('localStorage', undefined);
    expect(savedDesigns()).toEqual([]);
    expect(saveDesign(save(harbor(v1), 'gallery'))).toBe(false);
    expect(told).not.toHaveBeenCalled();
    stop();
  });

  it('reads past anything that is no saved design', () => {
    const good = save(harbor(v1), 'cafe');
    const bad = (change: Record<string, unknown>, i: number) => ({ ...good, themeId: `bad-${i}`, ...change });
    const broken = [
      { themeId: '' },
      { starter: undefined },
      { release: 1 },
      { name: undefined },
      { themeName: null },
      { digest: 7 },
      { variation: 7, variationName: 'Night' },
      { variation: 'night', variationName: 7 },
      // A style without its name, or a name without its style.
      { variation: 'night' },
      { variationName: 'Night' }
    ].map(bad);
    store.set(KEY, JSON.stringify([null, 3, ...broken, good]));
    expect(savedDesigns()).toEqual([good]);
    // Saved twice by hand, the last of them counts, in the first one's place.
    const other = save(harbor(v1), 'gallery');
    store.set(KEY, JSON.stringify([good, other, { ...good, release: '2.0.0' }]));
    expect(savedDesigns()).toEqual([{ ...good, release: '2.0.0' }, other]);
    store.set(KEY, '{not json');
    expect(savedDesigns()).toEqual([]);
  });

  it('tells a design saved as it is shown from one saved in another style or from another release', () => {
    const now = save(harbor(v1), 'cafe');
    expect(savedState(undefined, now)).toBe('none');
    expect(savedState(now, now)).toBe('same');
    expect(savedState(now, save(harbor(v1), 'cafe', 'night'))).toBe('style');
    expect(savedState(now, save(harbor(release('1.1.0', 'b', ['cafe'])), 'cafe'))).toBe('version');
    // With no digest to tell them by, the version does; with the style changed too, it is still another version.
    const unsigned = { ...now, digest: undefined };
    expect(savedState(unsigned, { ...unsigned, release: '1.1.0' })).toBe('version');
    expect(savedState(now, { ...now, release: '1.1.0', variation: 'night', variationName: 'Night' })).toBe('version');
    expect([savedState(unsigned, now), savedState(now, unsigned)]).toEqual(['version', 'version']);
    // Another copy of the same version is another release.
    expect(savedState(now, save(harbor(release('1.0.0', 'c', ['cafe'])), 'cafe'))).toBe('version');
  });
});

describe('what a saved design can be opened as', () => {
  const cafe = save(harbor(v1), 'cafe', 'night');
  const foundation = { ...getTheme('foundation'), digest: 'f'.repeat(64) };
  const kit = foundation.siteKits![0].id;
  /** Foundation as another release of it installed here, and as a theme the catalogue offers in `releases`. */
  const pack = (version: string, digest: string) => ({ ...foundation, version, digest: digest.repeat(64) });
  const listing = (...releases: ThemeCatalogueRelease[]) => {
    const choice = harbor(...releases);
    return { ...choice, theme: { ...choice.theme, id: foundation.id } };
  };
  /** Its first kit, saved from version 1.0.0 of the catalogue's. */
  const own = save(listing(release('1.0.0', 'a', [kit])), kit);

  it('is the very release saved, while it is offered, under a newer one too', () => {
    const now = savedDesignNow(cafe, at([harbor(v1)]));
    expect(now).toMatchObject({ state: 'ready', kit: { id: 'cafe' }, theme: { choice: { release: { version: '1.0.0' } } } });
    // The theme's other kit is itself, not its first.
    expect(savedDesignNow(save(harbor(v1), 'gallery'), at([harbor(v1)]))).toMatchObject({ state: 'ready', kit: { id: 'gallery' } });
    const under = savedDesignNow(cafe, at([harbor(release('1.1.0', 'b', ['cafe']), v1)]));
    expect(under).toMatchObject({ state: 'ready', theme: { choice: { release: { version: '1.0.0' } } } });
    // The release without the style saved, or another copy of its version, is not the design saved.
    const dusk = { ...cafe, variation: 'dusk', variationName: 'Dusk' };
    expect(savedDesignNow(dusk, at([harbor(v1)]))).toMatchObject({ state: 'missing', why: 'gone' });
    // The other copy is offered in its place.
    const copy = savedDesignNow(cafe, at([harbor({ ...v1, digest: 'c'.repeat(64) })]));
    expect(copy).toMatchObject({ state: 'missing', why: 'gone', other: { release: '1.0.0', styleGone: false } });
    const second = savedDesignNow(save(harbor(v1), 'gallery'), at([harbor({ ...v1, digest: 'c'.repeat(64) })]));
    expect(second).toMatchObject({ other: { kit: { id: 'gallery' } } });
  });

  it('is that release once its theme is installed, and not another copy of the version', () => {
    const saved = save(listing(release(foundation.version, 'f', [kit])), kit);
    const installed: ProjectThemeChoice = { kind: 'installed', theme: foundation };
    expect(savedDesignNow(saved, at([installed]))).toMatchObject({ state: 'ready', theme: { download: false } });
    const copy: ProjectThemeChoice = { kind: 'installed', theme: { ...foundation, digest: 'e'.repeat(64) } };
    expect(savedDesignNow(saved, at([copy]))).toMatchObject({ state: 'missing', why: 'gone', other: { release: foundation.version } });
  });

  it('is missing once its release is gone, naming the version that has the kit, and whether that has the style', () => {
    const newer = release('1.1.0', 'b', ['cafe'], ['dusk']);
    expect(savedDesignNow(cafe, at([harbor(newer)]))).toMatchObject({
      state: 'missing',
      why: 'gone',
      other: { release: '1.1.0', styleGone: true, kit: { id: 'cafe' } }
    });
    const kept = release('1.1.0', 'b', ['cafe'], ['dusk', 'night']);
    expect(savedDesignNow(cafe, at([harbor(kept)]))).toMatchObject({ other: { styleGone: false } });
    // The other kit of the theme isn't in the newer release at all.
    expect(savedDesignNow(save(harbor(v1), 'gallery'), at([harbor(newer)]))).toEqual({ state: 'missing', why: 'gone', other: null });
    expect(savedDesignNow(cafe, at([]))).toEqual({ state: 'missing', why: 'gone', other: null });
  });

  it('finds the kit in an older version still listed, or the one installed, when the newest has dropped it', () => {
    const [v3, v2] = [release('3.0.0', 'c', ['gallery']), release('2.0.0', 'b', ['cafe', 'gallery'])];
    expect(savedDesignNow(cafe, at([harbor(v3, v2)]))).toMatchObject({ why: 'gone', other: { release: '2.0.0' } });
    const installed = { ...listing(v3), installed: pack('0.9.0', 'f') };
    expect(savedDesignNow(own, at([installed]))).toMatchObject({
      installed: '0.9.0',
      other: { release: '0.9.0', theme: { download: false } }
    });
  });

  it('is never a release older than the one installed, which a site would be made from instead', () => {
    const choice = harbor(release('1.3.0', 'b', ['cafe']), v1);
    const over = (version: string) => savedDesignNow(cafe, at([{ ...choice, installed: pack(version, 'f') }]));
    expect(over('1.2.0')).toMatchObject({ state: 'missing', why: 'installed', installed: '1.2.0', other: { release: '1.3.0' } });
    // Nor another copy of the version installed, which an install keeps.
    expect(over('1.0.0')).toMatchObject({ state: 'missing', why: 'installed', installed: '1.0.0' });
    // One the saved release would update is made from it.
    expect(over('0.10.0').state).toBe('ready');
    // By version, not by spelling: 1.10 is newer than 1.2.
    const v2 = release('1.2.0', 'c', ['cafe']);
    const spelled = { ...harbor(release('2.0.0', 'b', ['cafe']), v2), installed: pack('1.10.0', 'f') };
    expect(savedDesignNow(save(harbor(v2), 'cafe'), at([spelled]))).toMatchObject({ why: 'installed', other: { release: '2.0.0' } });
  });

  it('tells a release the open project or a lost connection keeps back from one that is gone', () => {
    const installed: ProjectThemeChoice = { kind: 'installed', theme: pack('0.9.0', 'f') };
    const listed = { catalogue: [listing(release('1.0.0', 'a', [kit])).theme] };
    const open = savedDesignNow(own, at([{ ...installed, newer: '1.0.0' }], listed));
    expect(open).toMatchObject({ state: 'missing', why: 'held', installed: '0.9.0', other: { release: '0.9.0' } });
    // One no newer than the version the project uses wouldn't be used with the project closed either.
    for (const version of ['1.0.0', '1.0.1']) {
      const kept: ProjectThemeChoice = { kind: 'installed', theme: pack(version, 'f'), newer: '2.0.0' };
      expect(savedDesignNow(own, at([kept], listed))).toMatchObject({ why: 'installed', installed: version });
    }
    // Held or not, one the catalogue has dropped is gone.
    expect(savedDesignNow(own, at([{ ...installed, newer: '1.1.0' }], { catalogue: [] }))).toMatchObject({ why: 'gone' });
    // A theme of someone's own under the same ID is never updated from the catalogue.
    expect(savedDesignNow(own, at([installed], listed))).toMatchObject({ why: 'installed' });
  });

  it('waits for the themes to be read or checked before saying a release is gone', () => {
    expect(savedDesignNow(cafe, { ...at([]), choices: null })).toEqual({ state: 'checking' });
    expect(savedDesignNow(cafe, at([], { checking: true }))).toEqual({ state: 'checking' });
    const others = [harbor(release('1.1.0', 'b', ['cafe']))];
    expect(savedDesignNow(cafe, at(others, { checking: true }))).toEqual({ state: 'checking' });
    const installed: ProjectThemeChoice = { kind: 'installed', theme: pack('0.9.0', 'f') };
    expect(savedDesignNow(own, at([installed], { checking: true }))).toEqual({ state: 'checking' });
    // One already there is opened without waiting.
    expect(savedDesignNow(cafe, at([harbor(v1)], { checking: true })).state).toBe('ready');
  });

  it('never calls a release gone when there was no current catalogue to ask', () => {
    const none = { catalogue: null };
    expect(savedDesignNow(cafe, at([], none))).toEqual({ state: 'missing', why: 'offline', other: null });
    // Another copy of the version, installed, is not the one saved.
    const copy: ProjectThemeChoice = { kind: 'installed', theme: pack('1.0.0', 'f') };
    expect(savedDesignNow(own, at([copy], none))).toMatchObject({ why: 'offline', other: { release: '1.0.0' } });
    for (const version of ['0.9.0', '1.2.0']) {
      const installed: ProjectThemeChoice = { kind: 'installed', theme: pack(version, 'f') };
      expect(savedDesignNow(own, at([installed], none))).toMatchObject({ why: 'offline', other: { release: version } });
    }
  });

  it('offers no release the catalogue withdrew, and no kit the engine refused, and says which, offline too', () => {
    const choice: ProjectThemeChoice = { kind: 'installed', theme: foundation };
    const saved = save(choice, kit);
    const none = { catalogue: null };
    const revoked = [{ theme: foundation.id, version: foundation.version, digest: foundation.digest, reason: 'Withdrawn.' }];
    expect(savedDesignNow(saved, at([choice], { ...none, revoked }))).toMatchObject({ why: 'withdrawn', other: null });
    const taken = [{ theme: 'harbor', version: '1.0.0', digest: 'a'.repeat(64), reason: 'Withdrawn.' }];
    const next = harbor(release('1.1.0', 'b', ['cafe']));
    expect(savedDesignNow(cafe, at([next], { revoked: taken }))).toMatchObject({ why: 'withdrawn', other: { release: '1.1.0' } });
    const refused = new Map([[foundation.id, new Set([kit])]]);
    expect(savedDesignNow(saved, at([choice], { ...none, refused }))).toMatchObject({ why: 'refused', other: null });
  });

  it('says why in words that hold for each, and what can be used instead', () => {
    const said = (why: Missing['why'], installed?: string, other?: { release: string; styleGone?: boolean }) =>
      missingText(cafe, { state: 'missing', why, installed, other: other ? { styleGone: false, ...other } : null } as Missing);
    expect(said('gone')).toBe('Version 1.0.0 is no longer available. No other version can be used now.');
    expect(said('gone', undefined, { release: '1.1.0' })).toBe(
      'Version 1.0.0 is no longer available. Version 1.1.0 can be used instead, and its pages may differ.'
    );
    expect(said('gone', undefined, { release: '1.1.0', styleGone: true })).toMatch(/ It doesn’t have the Night style\.$/);
    expect(said('gone', '1.0.0', { release: '1.0.0' })).toBe(
      'The copy of version 1.0.0 you saved is no longer available. The copy there is now can be used instead, and its pages may differ.'
    );
    expect(said('withdrawn')).toMatch(/^Version 1\.0\.0 was withdrawn\./);
    expect(said('refused', '1.0.0')).toMatch(/^SiteOrigin Studio can’t make this design from version 1\.0\.0\./);
    expect(said('held', '0.9.0', { release: '0.9.0' })).toMatch(
      /^The open project uses version 0\.9\.0 of the theme, so version 1\.0\.0 can’t be used until that project is closed\./
    );
    expect(said('held', '0.9.0')).toMatch(/ until that project is closed\. No other version can be used now\.$/);
    expect(said('installed', '1.2.0', { release: '1.3.0' })).toMatch(/^Version 1\.2\.0 of the theme is installed on this computer/);
    expect(said('installed', '1.0.0', { release: '1.3.0' })).toMatch(/^Another copy of version 1\.0\.0 is installed on this computer/);
    expect(said('offline')).toBe(
      'The copy of version 1.0.0 you saved isn’t on this computer, and there’s no current theme catalog to look for it in.'
    );
  });
});
