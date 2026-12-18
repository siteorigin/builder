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
  removeSavedDesign,
  savedDesignNow,
  savedDesigns,
  savedKey,
  savedState,
  saveDesign,
  subscribeSavedDesigns,
  type SavedDesign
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

function harbor(...releases: ThemeCatalogueRelease[]): ProjectThemeChoice {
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
const fresh = { checking: false, listed: true };

/** A kit of the choice's theme as New project saves it. */
function save(choice: ProjectThemeChoice, kit: string, variation?: string): SavedDesign {
  const [theme] = designThemes([choice]);
  return designToSave(
    theme,
    theme.kits.find((k) => k.id === kit)!,
    variation
  );
}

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
  });

  it('says so when a design can’t be kept, and the list stays as it was', () => {
    saveDesign(save(harbor(v1), 'cafe'));
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: () => {
        throw new Error('QuotaExceededError');
      }
    });
    expect(saveDesign(save(harbor(v1), 'gallery'))).toBe(false);
    expect(removeSavedDesign(savedKey({ themeId: 'harbor', starter: 'cafe' }))).toBe(false);
    expect(savedDesigns().map((d) => d.starter)).toEqual(['cafe']);
  });

  it('reads past anything that is no saved design', () => {
    const good = save(harbor(v1), 'cafe');
    store.set(KEY, JSON.stringify([null, 3, { themeId: 'harbor' }, { ...good, variation: 7 }, good, good]));
    expect(savedDesigns()).toEqual([good]);
    store.set(KEY, '{not json');
    expect(savedDesigns()).toEqual([]);
  });

  it('tells a design saved as it is shown from one saved in another style or from another release', () => {
    const now = save(harbor(v1), 'cafe');
    expect(savedState(undefined, now)).toBe('none');
    expect(savedState(now, now)).toBe('same');
    expect(savedState(now, save(harbor(v1), 'cafe', 'night'))).toBe('style');
    expect(savedState(now, save(harbor(release('1.1.0', 'b', ['cafe'])), 'cafe'))).toBe('version');
    // Another copy of the same version is another release.
    expect(savedState(now, save(harbor(release('1.0.0', 'c', ['cafe'])), 'cafe'))).toBe('version');
  });
});

describe('what a saved design can be opened as', () => {
  const cafe = save(harbor(v1), 'cafe', 'night');

  it('is the very release saved, while it is offered, under a newer one too', () => {
    const now = savedDesignNow(cafe, { choices: [harbor(v1)], ...fresh });
    expect(now).toMatchObject({ state: 'ready', kit: { id: 'cafe' }, theme: { choice: { release: { version: '1.0.0' } } } });
    const under = savedDesignNow(cafe, { choices: [harbor(release('1.1.0', 'b', ['cafe']), v1)], ...fresh });
    expect(under).toMatchObject({ state: 'ready', theme: { choice: { release: { version: '1.0.0' } } } });
  });

  it('is that release once its theme is installed, and not another copy of the version', () => {
    const pack = { ...getTheme('foundation'), digest: 'f'.repeat(64) };
    const kit = pack.siteKits![0].id;
    const saved = save({ kind: 'installed', theme: pack }, kit);
    expect(saved).toMatchObject({ release: pack.version, digest: pack.digest });
    expect(savedDesignNow(saved, { choices: [{ kind: 'installed', theme: pack }], ...fresh }).state).toBe('ready');
    const copy = { ...pack, digest: 'e'.repeat(64) };
    expect(savedDesignNow(saved, { choices: [{ kind: 'installed', theme: copy }], ...fresh })).toMatchObject({
      state: 'missing',
      other: { release: pack.version }
    });
  });

  it('is missing once its release is gone, naming the version that has the kit, and whether that has the style', () => {
    const newer = release('1.1.0', 'b', ['cafe'], ['dusk']);
    expect(savedDesignNow(cafe, { choices: [harbor(newer)], ...fresh })).toMatchObject({
      state: 'missing',
      known: true,
      other: { release: '1.1.0', styleGone: true, kit: { id: 'cafe' } }
    });
    // The other kit of the theme, saved in its own style, isn't in the newer release at all.
    expect(savedDesignNow(save(harbor(v1), 'gallery'), { choices: [harbor(newer)], ...fresh })).toEqual({
      state: 'missing',
      known: true,
      other: null
    });
    expect(savedDesignNow(cafe, { choices: [], ...fresh })).toEqual({ state: 'missing', known: true, other: null });
  });

  it('is never a release older than the one installed, which a site would be made from instead', () => {
    const pack = { ...getTheme('foundation'), id: 'harbor', version: '1.2.0', digest: 'f'.repeat(64) };
    const newest = release('1.3.0', 'b', ['cafe']);
    const choice = harbor(newest, v1) as Extract<ProjectThemeChoice, { kind: 'available' }>;
    expect(savedDesignNow(cafe, { choices: [{ ...choice, installed: pack }], ...fresh })).toMatchObject({
      state: 'missing',
      other: { release: '1.3.0' }
    });
    // Nor another copy of the version installed, which an install keeps.
    const copy = { ...pack, version: '1.0.0' };
    expect(savedDesignNow(cafe, { choices: [{ ...choice, installed: copy }], ...fresh }).state).toBe('missing');
    // One the saved release would update is made from it.
    const older = { ...pack, version: '0.9.0' };
    expect(savedDesignNow(cafe, { choices: [{ ...choice, installed: older }], ...fresh }).state).toBe('ready');
  });

  it('waits for the themes to be read or checked before saying a release is gone', () => {
    expect(savedDesignNow(cafe, { choices: null, ...fresh })).toEqual({ state: 'checking' });
    expect(savedDesignNow(cafe, { choices: [], checking: true, listed: true })).toEqual({ state: 'checking' });
    // One already there is opened without waiting.
    expect(savedDesignNow(cafe, { choices: [harbor(v1)], checking: true, listed: true }).state).toBe('ready');
  });

  it('never calls a release gone when there was no catalogue to ask', () => {
    expect(savedDesignNow(cafe, { choices: [], checking: false, listed: false })).toEqual({ state: 'missing', known: false, other: null });
  });

  it('offers no release the catalogue withdrew, and no kit the engine refused', () => {
    const pack = { ...getTheme('foundation'), digest: 'f'.repeat(64) };
    const kit = pack.siteKits![0].id;
    const choice: ProjectThemeChoice = { kind: 'installed', theme: pack };
    const saved = save(choice, kit);
    const revoked = [{ theme: pack.id, version: pack.version, digest: pack.digest, reason: 'Withdrawn.' }];
    expect(savedDesignNow(saved, { choices: [choice], revoked, ...fresh })).toMatchObject({ state: 'missing', other: null });
    const refused = new Map([[pack.id, new Set([kit])]]);
    expect(savedDesignNow(saved, { choices: [choice], refused, ...fresh })).toMatchObject({ state: 'missing', other: null });
  });
});
