/** Which theme a component came from (#3802): named only where two themes could be confused, or when its theme is gone. */
import { describe, expect, it } from 'vitest';
import type { ComponentDefinition, ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { getTheme, listThemes, registerPacks } from '@catalogue/index';
import { themeOriginLabel, themeToName } from '../../src/renderer/src/lib/theme-source';
import { componentLibrary } from '../../src/renderer/src/lib/component-library';
import { componentsView, themeNote } from '../../src/renderer/src/lib/components-view';

/** A blank site with one of its theme's components installed. */
const base = () => {
  const s = createStarterState('blank', 'Expo', false);
  const def = structuredClone(getTheme(s.site.themeId).components.find((c) => c.owner === 'theme' && c.category !== 'shell')!);
  s.components[def.id] = def;
  return s;
};
const themeDef = (s: ProjectState): ComponentDefinition => structuredClone(Object.values(s.components).find((d) => d.owner === 'theme' && d.category !== 'shell')!);
/** A state whose site theme owns one definition and which also holds a same-named one from another pack. */
function mixed(pack: string) {
  const s = base();
  const own = themeDef(s);
  const other: ComponentDefinition = {
    ...structuredClone(own),
    id: `${own.id}-other`,
    provenance: { ...own.provenance, pack },
  };
  s.components[other.id] = other;
  return { s, own, other };
}

describe('themeOriginLabel', () => {
  it('says "the theme" on a site with one theme', () => {
    const s = base();
    const def = themeDef(s);
    expect(themeToName(s, def)).toBeUndefined();
    expect(themeOriginLabel(s, def)).toBe('From the theme');
  });

  it('names each theme once the site mixes installed themes', () => {
    const all = listThemes();
    const site = getTheme(base().site.themeId);
    registerPacks([...all, { ...structuredClone(site), id: 'second-theme', name: 'Second Theme' }]);
    try {
      const { s, own, other: o } = mixed('second-theme');
      expect(themeOriginLabel(s, own)).toBe(`From ${site.name}`);
      expect(themeOriginLabel(s, o)).toBe('From Second Theme');
      expect(themeToName(s, o)?.removed).toBe(false);
    } finally {
      registerPacks(all);
    }
  });

  it('still says where a component came from after its theme was removed', () => {
    const { s, other } = mixed('gone-theme');
    expect(themeOriginLabel(s, other)).toBe('From gone-theme (theme not installed)');
    const single = base();
    const def = themeDef(single);
    def.provenance = { ...def.provenance, pack: 'gone-theme' };
    single.components[def.id] = def;
    expect(themeOriginLabel(single, def)).toBe('From gone-theme (theme not installed)');
  });

  it('never names a theme for the project’s own components', () => {
    const s = base();
    expect(themeToName(s, { ...themeDef(s), owner: 'project' })).toBeUndefined();
  });
});

describe('Components tab', () => {
  it('shows the theme on a card, finds it by theme name, and keeps the theme single-line off a one-theme site', () => {
    const { s, other } = mixed('gone-theme');
    const lib = componentLibrary(s, { saved: [] });
    const entry = lib.find((e) => e.source === 'theme' && e.def.id === other.id)!;
    expect(themeNote(entry, s)).toBe('gone-theme (theme not installed)');
    const q = {
      query: 'gone-theme',
      filter: 'all' as const,
      themeInUse: false,
      developerMode: false,
    };
    const rows = componentsView(lib, s, q).find((g) => g.id === 'theme')!.rows;
    expect(rows.map((r) => r.entry.key)).toEqual([entry.key]);
    const plain = base();
    const first = componentLibrary(plain, { saved: [] }).find((e) => e.source === 'theme')!;
    expect(themeNote(first, plain)).toBeUndefined();
  });
});
