/**
 * Site styles' unified theme picker (#4992): every theme installed or offered by the catalogue is listed; a theme of the
 * site's family is a switch until the session refuses it, then a redesigned copy with the reason; any other installed
 * theme is a redesigned copy, and a catalogue theme is a download, never promised a switch before it is checked.
 */
import { describe, expect, it } from 'vitest';
import type { ThemePack } from '@catalogue/pack';
import type { ThemeCatalogueEntry, ThemeCatalogueRelease, ThemeCatalogueView } from '@catalogue/theme-catalogue';
import { getTheme } from '@catalogue/index';
import { switchVerdict, themePickerOptions } from '../../src/renderer/src/lib/theme-picker';
import { projectThemeChoices, type ProjectThemeChoice } from '../../src/renderer/src/lib/catalogue-project';

const foundation = getTheme('foundation');
const alt = getTheme('foundation-alt');

const pack = (id: string, over: Partial<ThemePack> = {}): ThemePack => ({
  ...foundation,
  id,
  name: id[0].toUpperCase() + id.slice(1),
  description: `${id} theme`,
  devOnly: false,
  source: 'user',
  ...over
});
const release: ThemeCatalogueRelease = {
  version: '1.0.0',
  digest: 'a'.repeat(64),
  size: 1,
  publishedAt: '2026-12-01T00:00:00Z',
  offers: { siteKits: [], styleVariations: [], fonts: [], covers: [] }
};
const entry = (id: string): ThemeCatalogueEntry => ({
  id,
  name: id,
  description: '',
  author: 'Someone',
  license: 'MIT',
  tags: [],
  releases: [release],
  installed: { state: 'not-installed' }
});
const installed = (theme: ThemePack): ProjectThemeChoice => ({ kind: 'installed', theme });
const available = (id: string): ProjectThemeChoice => ({ kind: 'available', theme: entry(id), release });
const summary = (o: ReturnType<typeof themePickerOptions>) => o.map((x) => `${x.id}:${x.action}${x.refusal ? '!' : ''}`);

describe('themePickerOptions', () => {
  it('lists every theme, not only those of the site’s family', () => {
    const studio = pack('studio', { switchFamily: 'studio' });
    const loose = pack('loose', { switchFamily: undefined });
    const options = themePickerOptions({
      current: foundation,
      installed: [foundation, studio, loose],
      choices: [installed(foundation), installed(studio), installed(loose), available('harbor')]
    });
    expect(summary(options)).toEqual(['foundation:current', 'studio:redesign', 'loose:redesign', 'harbor:download']);
    expect(options.at(-1)!.choice.kind).toBe('available');
  });

  it('offers a theme of the site’s family as a switch until the session refuses it, and lists switches first', () => {
    const sister = pack('sister', { switchFamily: 'foundation' });
    const twin = pack('twin', { switchFamily: 'foundation' });
    const other = pack('other', { switchFamily: 'other' });
    const options = themePickerOptions({
      current: foundation,
      installed: [foundation, other, sister, twin],
      choices: [installed(foundation), installed(other), installed(sister), installed(twin)],
      refusals: new Map([
        ['twin', 'Twin is not compatible with this project: Hero: not provided by Twin.'],
        // Only a theme of the family can switch: a refusal of another changes nothing.
        ['other', 'Other is a different design.']
      ])
    });
    expect(summary(options)).toEqual(['foundation:current', 'sister:switch', 'other:redesign', 'twin:redesign!']);
    expect(options.find((o) => o.id === 'twin')!.refusal).toContain('Hero: not provided');
  });

  it('never offers a catalogue theme as a switch, whatever its name, before its release is checked', () => {
    const options = themePickerOptions({
      current: foundation,
      installed: [foundation],
      choices: [installed(foundation), available('foundation-nova')]
    });
    expect(summary(options)).toEqual(['foundation:current', 'foundation-nova:download']);
  });

  it('lists the site’s theme even when it is the only one, and a theme installed meanwhile once, as installed', () => {
    expect(summary(themePickerOptions({ current: foundation, installed: [foundation], choices: [] }))).toEqual(['foundation:current']);
    const harbor = pack('harbor', { switchFamily: 'foundation' });
    const options = themePickerOptions({
      current: foundation,
      installed: [foundation, harbor],
      // The catalogue still lists it as one to download until it answers again.
      choices: [installed(foundation), available('harbor')]
    });
    expect(summary(options)).toEqual(['foundation:current', 'harbor:switch']);
    expect(options[1].choice.kind).toBe('installed');
  });

  it('lists the catalogue’s themes to download while it is checked or a saved copy, and none from an expired one (#5137)', () => {
    const head = { sequence: 1, issuedAt: '2026-12-01T00:00:00Z', expiresAt: '2027-01-01T00:00:00Z' };
    const harbor = pack('harbor', { switchFamily: 'foundation' });
    const base = { index: head, themes: [entry('harbor'), entry('lighthouse')], revoked: [], featured: [], canCheck: true };
    const rows = (view: Parameters<typeof projectThemeChoices>[0], checking: boolean, loaded = [foundation]) =>
      summary(themePickerOptions({ current: foundation, installed: loaded, choices: projectThemeChoices(view, loaded, checking).choices }));
    const fresh = { ...base, state: 'fresh', checkedAt: '2026-12-09T00:00:00Z' } as const;
    const stale = { ...base, state: 'stale', checkedAt: '2026-12-01T00:00:00Z', reason: 'Offline.' } as const;
    for (const [view, checking] of [
      [fresh, false],
      [fresh, true],
      [stale, false],
      [stale, true]
    ] as const)
      expect(rows(view, checking)).toEqual(['foundation:current', 'harbor:download', 'lighthouse:download']);
    // Installed from a file meanwhile, a saved copy's theme is the installed one.
    expect(rows(stale, false, [foundation, harbor])).toEqual(['foundation:current', 'harbor:switch', 'lighthouse:download']);
    const gone: ThemeCatalogueView[] = [
      { ...base, state: 'expired', reason: 'Expired.' },
      { ...base, state: 'unavailable', reason: 'Offline.', index: null, themes: [] }
    ];
    for (const view of gone) expect(rows(view, false)).toEqual(['foundation:current']);
  });

  it('offers a development fixture only to switch to, and only in a development build or from a development folder', () => {
    const fixture = pack('fixture', { devOnly: true, source: 'bundled', switchFamily: 'foundation' });
    const odd = pack('odd', { devOnly: true, source: 'bundled', switchFamily: 'odd' });
    const args = { current: foundation, installed: [foundation, fixture, odd], choices: [installed(foundation)] };
    expect(summary(themePickerOptions(args))).toEqual(['foundation:current']);
    expect(summary(themePickerOptions({ ...args, dev: true }))).toEqual(['foundation:current', 'fixture:switch']);
    // Refused, a fixture makes no project either: it isn't offered.
    expect(summary(themePickerOptions({ ...args, dev: true, refusals: new Map([['fixture', 'No.']]) }))).toEqual(['foundation:current']);
    const brought = pack('brought', { devOnly: true, source: 'dev', switchFamily: 'foundation' });
    expect(summary(themePickerOptions({ ...args, installed: [foundation, brought] }))).toEqual(['foundation:current', 'brought:switch']);
  });

  it('offers every other theme as a redesigned copy while the site can’t change in place', () => {
    const sister = pack('sister', { switchFamily: 'foundation' });
    const fixture = pack('fixture', { devOnly: true, source: 'dev', switchFamily: 'foundation' });
    const options = themePickerOptions({
      current: foundation,
      installed: [foundation, sister, fixture],
      choices: [installed(foundation), installed(sister)],
      dev: true,
      switching: false
    });
    expect(summary(options)).toEqual(['foundation:current', 'sister:redesign']);
  });

  it('lists a development fixture in use as the site’s theme', () => {
    const options = themePickerOptions({ current: alt, installed: [foundation, alt], choices: [installed(foundation)] });
    expect(summary(options)).toEqual(['foundation-alt:current', 'foundation:switch']);
  });
});

describe('switchVerdict', () => {
  it('offers a redesigned copy only for a switch the site can’t take, not one that can’t be checked now', () => {
    expect(switchVerdict({ ok: true })).toEqual({ state: 'ok' });
    for (const code of ['CONFLICT', 'VALIDATION_FAILED'] as const)
      expect(switchVerdict({ ok: false, error: { code, message: 'No.' } })).toEqual({
        state: 'refused',
        message: 'No.'
      });
    // A project held back from saving (file conflicts, an unfinished save) says nothing about the theme.
    for (const code of ['CONFLICT', 'VALIDATION_FAILED'] as const)
      expect(switchVerdict({ ok: false, error: { code, message: 'Not now.', recoverable: false } })).toEqual({
        state: 'unknown',
        message: 'Not now.'
      });
    for (const code of ['STALE_REVISION', 'BUSY', 'CANCELLED', 'SCOPE_MISMATCH'] as const)
      expect(switchVerdict({ ok: false, error: { code, message: 'Not now.' } })).toEqual({
        state: 'unknown',
        message: 'Not now.'
      });
  });
});
