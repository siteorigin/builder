/**
 * Each component definition gets a generated file and class names of its own, even when its ID differs from another's
 * only in punctuation or case: themes mixed on one site may name components that way (#3799).
 */
import { describe, expect, it } from 'vitest';
import type { ComponentDefinition, ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { makeInstance } from '@engine/install';
import { generateProject } from '@generator/index';
import { defFile, defKey } from '@shared/component-paths';
import { projectDesign } from './fixtures/packs';
import { HERO_SPLIT } from './fixtures/generator-designs';

const TWINS = [
  ['studio.hero-split', 'studio.hero.split'],
  ['foo-bar.hero', 'foo.bar-hero'],
  ['studio.Hero', 'studio.hero'],
  ['studio.hero_split', 'studio.hero-split'],
  ['studio.hero..split', 'studio.hero.split'],
  // Two IDs that each take the spelled-out name.
  ['studio.Hero', 'studio.HERO'],
  ['studio.a_b', 'studio.a__b']
] as const;

const COLOURS = ['#1a2b3c', '#4d5e6f'];
const esc = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** A starter site with two copies of a managed split hero under the given IDs, each placed on Home with its own heading. */
function withTwins(ids: readonly [string, string]): { state: ProjectState; defs: ComponentDefinition[] } {
  const state = createStarterState('business', 'Twins', false);
  const home = state.pages[state.site.homePageId];
  const base = projectDesign(state, HERO_SPLIT);
  delete state.components[base.id];
  const defs = ids.map((id, i) => {
    const def: ComponentDefinition = { ...structuredClone(base), id, name: `Twin ${i + 1}` };
    const root = def.tree!.nodes[def.tree!.rootIds[0]];
    root.styles = { ...root.styles, base: { ...root.styles?.base, color: COLOURS[i] } };
    state.components[id] = def;
    const node = makeInstance(def, { heading: `Twin ${i + 1}` });
    home.nodes[node.id] = node;
    home.rootIds.push(node.id);
    return def;
  });
  return { state, defs };
}

describe('generated component names (#3799)', () => {
  it.each(TWINS)('gives %s and %s files and classes of their own', (a, b) => {
    expect(defKey(a)).not.toBe(defKey(b));
    const { state, defs } = withTwins([a, b]);
    const [fa, fb] = defs.map(defFile);
    expect(fa).not.toBe(fb);
    const files = generateProject(state);
    const page = files.get('src/routes/+page.svelte') ?? '';
    const css = [...files]
      .filter(([p]) => p.endsWith('.css'))
      .map(([, t]) => t)
      .join('\n');
    defs.forEach((own, i) => {
      const other = defs[1 - i];
      // The page imports each twin's own file and passes it its own heading.
      expect(page).toContain(`generated/${defFile(own).split('/').pop()}`);
      expect(page).toMatch(new RegExp(`<C_[^<>]*${`Twin ${i + 1}`}`));
      const text = files.get(defFile(own));
      expect(text, defFile(own)).toBeDefined();
      expect(text).toContain(`so-${defKey(own.id)}__`);
      expect(text).not.toContain(`so-${defKey(other.id)}__`);
      // Its root's own colour reaches its own class, and only that one.
      const rules = [...css.matchAll(new RegExp(`[^{}]*\\.so-${esc(defKey(own.id))}__root\\b[^{]*\\{[^}]*\\}`, 'g'))]
        .map((m) => m[0])
        .join('\n');
      expect(rules).toContain(COLOURS[i]);
      expect(rules).not.toContain(COLOURS[1 - i]);
    });
  });

  it('keeps keys class-safe: no doubled separators, no leading or trailing punctuation', () => {
    for (const id of [...TWINS.flat(), 'foundation.hero.split', 'foundation.shop.product-grid', '-odd..ID__x-', 'x']) {
      const key = defKey(id);
      expect(key, id).toMatch(/^[a-z0-9](?:[a-z0-9_-]*[a-z0-9])?$/);
      expect(key, id).not.toMatch(/--|__/);
    }
  });

  it('is stable for the same ID', () => {
    expect(defKey('studio.hero-split')).toBe(defKey('studio.hero-split'));
  });
});
