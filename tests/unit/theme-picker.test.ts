/**
 * Site styles' unified theme picker (#4992): every theme installed or offered by the catalogue is listed, a theme is
 * offered as a switch only when it is of the site's family and the engine takes it, and anything else as a redesigned
 * copy, with the engine's reason when a family theme is refused.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { ThemePack } from '@catalogue/pack';
import type { ThemeCatalogueEntry, ThemeCatalogueRelease } from '@catalogue/theme-catalogue';
import { getTheme, listThemes, registerPacks } from '@catalogue/index';
import { createStarterState } from '@catalogue/starters';
import { switchRefusal, themePickerOptions } from '../../src/renderer/src/lib/theme-picker';
import type { ProjectThemeChoice } from '../../src/renderer/src/lib/catalogue-project';

const foundation = getTheme('foundation');
const alt = getTheme('foundation-alt');
const loaded = listThemes();
afterEach(() => registerPacks(loaded));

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
const site = () => createStarterState('blank', 'Test Studio', false, 'foundation');
const summary = (o: ReturnType<typeof themePickerOptions>) => o.map((x) => `${x.id}:${x.action}${x.refusal ? '!' : ''}`);

describe('themePickerOptions', () => {
  it('lists every theme, not only those of the site’s family', () => {
    const studio = pack('studio', { switchFamily: 'studio' });
    const loose = pack('loose', { switchFamily: undefined });
    const options = themePickerOptions({
      state: site(),
      current: foundation,
      installed: [foundation, studio, loose],
      choices: [installed(foundation), installed(studio), installed(loose), available('harbor')],
      refusal: () => null
    });
    expect(summary(options)).toEqual(['foundation:current', 'studio:redesign', 'loose:redesign', 'harbor:redesign']);
    expect(options.at(-1)!.choice.kind).toBe('available');
  });

  it('offers a theme of the site’s family as a switch only when the engine would take it, and puts switches first', () => {
    const sister = pack('sister', { switchFamily: 'foundation' });
    const twin = pack('twin', { switchFamily: 'foundation' });
    const other = pack('other', { switchFamily: 'other' });
    const asked: string[] = [];
    const options = themePickerOptions({
      state: site(),
      current: foundation,
      installed: [foundation, other, sister, twin],
      choices: [installed(foundation), installed(other), installed(sister), installed(twin)],
      refusal: (id) => (asked.push(id), id === 'twin' ? 'Twin is not compatible with this project: Hero: not provided by Twin.' : null)
    });
    expect(summary(options)).toEqual(['foundation:current', 'sister:switch', 'other:redesign', 'twin:redesign!']);
    expect(options.find((o) => o.id === 'twin')!.refusal).toContain('Hero: not provided');
    // Only a theme of the family is checked: the rest can never switch.
    expect(asked.sort()).toEqual(['sister', 'twin']);
  });

  it('never offers a catalogue theme as a switch, whatever its name, before its release is checked', () => {
    const options = themePickerOptions({
      state: site(),
      current: foundation,
      installed: [foundation],
      choices: [installed(foundation), available('foundation-nova')],
      refusal: () => null
    });
    expect(summary(options)).toEqual(['foundation:current', 'foundation-nova:redesign']);
  });

  it('lists the site’s theme even when it is the only one, and a theme installed meanwhile once, as installed', () => {
    expect(summary(themePickerOptions({ state: site(), current: foundation, installed: [foundation], choices: [] }))).toEqual([
      'foundation:current'
    ]);
    const harbor = pack('harbor', { switchFamily: 'harbor' });
    const options = themePickerOptions({
      state: site(),
      current: foundation,
      installed: [foundation, harbor],
      // The catalogue still lists it as one to download until it answers again.
      choices: [installed(foundation), available('harbor')],
      refusal: () => null
    });
    expect(summary(options)).toEqual(['foundation:current', 'harbor:redesign']);
    expect(options[1].choice.kind).toBe('installed');
  });

  it('offers a development fixture only to switch to, and only in a development build or from a development folder', () => {
    const fixture = pack('fixture', { devOnly: true, source: 'bundled', switchFamily: 'foundation' });
    const odd = pack('odd', { devOnly: true, source: 'bundled', switchFamily: 'odd' });
    const args = { state: site(), current: foundation, installed: [foundation, fixture, odd], choices: [installed(foundation)] };
    expect(summary(themePickerOptions({ ...args, refusal: () => null }))).toEqual(['foundation:current']);
    expect(summary(themePickerOptions({ ...args, dev: true, refusal: () => null }))).toEqual(['foundation:current', 'fixture:switch']);
    // Refused, a fixture makes no project either: it isn't offered.
    expect(summary(themePickerOptions({ ...args, dev: true, refusal: () => 'No.' }))).toEqual(['foundation:current']);
    const brought = pack('brought', { devOnly: true, source: 'dev', switchFamily: 'foundation' });
    expect(
      summary(themePickerOptions({ ...args, installed: [foundation, brought], refusal: () => null }))
    ).toEqual(['foundation:current', 'brought:switch']);
  });

  it('lists a development fixture in use as the site’s theme', () => {
    const options = themePickerOptions({
      state: createStarterState('blank', 'Test Studio', false, 'foundation-alt'),
      current: alt,
      installed: [foundation, alt],
      choices: [installed(foundation)],
      refusal: () => null
    });
    expect(summary(options)).toEqual(['foundation-alt:current', 'foundation:switch']);
  });
});

describe('switchRefusal', () => {
  it('lets the site switch to a theme of its family that provides what it uses, without changing it', () => {
    const state = site();
    const before = JSON.stringify(state);
    expect(switchRefusal(state, 'foundation-alt')).toBeNull();
    expect(JSON.stringify(state)).toBe(before);
  });

  it('says why a theme of the site’s family can’t take its place', () => {
    const state = site();
    const used = Object.values(state.components).find((c) => c.owner === 'theme');
    expect(used).toBeTruthy();
    const thin = pack('thin', { switchFamily: 'foundation', components: foundation.components.filter((c) => c.componentId !== used!.componentId) });
    registerPacks([...loaded, thin]);
    expect(switchRefusal(state, 'thin')).toMatch(/not compatible with this project/);
  });

  it('refuses a theme of another family', () => {
    registerPacks([...loaded, pack('other', { switchFamily: 'other' })]);
    expect(switchRefusal(site(), 'other')).toMatch(/different design/);
  });
});
