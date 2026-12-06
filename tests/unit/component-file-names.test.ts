/**
 * Each component definition gets a generated file and class names of its own, even when its ID differs from another's
 * only in punctuation or case: themes mixed on one site may name components that way (#3799).
 */
import { describe, expect, it } from 'vitest';
import type { ComponentDefinition, ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { makeInstance } from '@engine/install';
import { defFile, defKey, generateProject } from '@generator/index';
import { projectDesign } from './fixtures/packs';
import { HERO_SPLIT } from './fixtures/generator-designs';

const TWINS = [
  ['studio.hero-split', 'studio.hero.split'],
  ['foo-bar.hero', 'foo.bar-hero'],
  ['studio.Hero', 'studio.hero'],
  ['studio.hero_split', 'studio.hero-split'],
  ['studio.hero..split', 'studio.hero.split']
] as const;

/** A starter site with two copies of a managed split hero under the given IDs, each placed on Home with its own heading. */
function withTwins(ids: readonly [string, string]): { state: ProjectState; defs: ComponentDefinition[] } {
  const state = createStarterState('business', 'Twins', false);
  const home = state.pages[state.site.homePageId];
  const base = projectDesign(state, HERO_SPLIT);
  delete state.components[base.id];
  const defs = ids.map((id, i) => {
    const def: ComponentDefinition = { ...structuredClone(base), id, name: `Twin ${i + 1}` };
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
    expect(page).toContain('Twin 1');
    expect(page).toContain('Twin 2');
    const css = [...files].filter(([p]) => p.endsWith('.css')).map(([, t]) => t).join('\n');
    for (const [own, other] of [
      [defs[0], defs[1]],
      [defs[1], defs[0]]
    ]) {
      const text = files.get(defFile(own));
      expect(text, defFile(own)).toBeDefined();
      expect(text).toContain(`so-${defKey(own.id)}__`);
      expect(text).not.toContain(`so-${defKey(other.id)}__`);
      expect(css).toContain(`.so-${defKey(own.id)}__`);
    }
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
