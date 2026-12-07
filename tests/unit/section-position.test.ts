/**
 * A placed Section's Design leaves out Content position while the band is exactly as tall as its content (#4067): at
 * Fits its content with no Min height in its styles there is no room for the content to move in.
 */
import { describe, expect, it } from 'vitest';
import type { ComponentDefinition, InstanceNode } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { installComponent } from '@engine/install';
import { sectionHiddenAxes } from '@shared/section-position';

function section(): ComponentDefinition {
  const s = createStarterState('blank', 'Position', false);
  return s.components[installComponent(s, 'layout.section')];
}

const placed = (node: Partial<Pick<InstanceNode, 'variants' | 'overrides'>>) => node;

describe('sectionHiddenAxes (#4067)', () => {
  const def = section();

  it('leaves out Content position while the Section fits its content', () => {
    expect(def.variantAxes?.position, 'the theme’s Section offers Content position').toBeDefined();
    expect(sectionHiddenAxes(def, placed({}))).toEqual(['position']);
    expect(sectionHiddenAxes(def, placed({ variants: { height: 'default' } }))).toEqual(['position']);
    // A choice kept from when it had room is still left out, and keeps its value (nothing here changes it).
    const node = placed({ variants: { height: 'default', position: 'center' } });
    expect(sectionHiddenAxes(def, node)).toEqual(['position']);
    expect(node.variants).toEqual({ height: 'default', position: 'center' });
    // A Height the axis no longer offers shows the default, as the generated site does.
    expect(sectionHiddenAxes(def, placed({ variants: { height: 'gone' } }))).toEqual(['position']);
  });

  it('offers it with a named Height', () => {
    for (const height of ['medium', 'tall', 'screen']) expect(sectionHiddenAxes(def, placed({ variants: { height } })), height).toEqual([]);
  });

  it('offers it with a Min height at any size, but not one that makes no room or only applies in a state', () => {
    expect(sectionHiddenAxes(def, placed({ overrides: { root: { base: { minHeight: '560px' } } } }))).toEqual([]);
    expect(sectionHiddenAxes(def, placed({ overrides: { root: { desktop: { minHeight: '40rem' } } } }))).toEqual([]);
    expect(sectionHiddenAxes(def, placed({ overrides: { root: { base: { minHeight: { token: 'space.section' } } } } }))).toEqual([]);
    for (const minHeight of ['auto', 'none', '0', '0px', '0.0rem', ''])
      expect(sectionHiddenAxes(def, placed({ overrides: { root: { base: { minHeight } } } })), minHeight).toEqual(['position']);
    expect(sectionHiddenAxes(def, placed({ overrides: { root: { 'base:hover': { minHeight: '560px' } } } }))).toEqual(['position']);
    // Another part's Min height, or another style on the Section, makes no room for its content.
    expect(sectionHiddenAxes(def, placed({ overrides: { container: { base: { minHeight: '560px' } } } }))).toEqual(['position']);
    expect(sectionHiddenAxes(def, placed({ overrides: { root: { base: { paddingBlock: '200px' } } } }))).toEqual(['position']);
  });

  it('offers it when the Height is bound, only known where the page renders', () => {
    expect(sectionHiddenAxes(def, placed({ variants: { height: { $prop: 'height' } } }))).toEqual([]);
    expect(sectionHiddenAxes(def, placed({ variants: { height: { $state: 'view' } } }))).toEqual([]);
  });

  it('treats a copy made from the Section (Make unique) as a Section', () => {
    const copy = {
      ...def,
      id: 'project.my-section',
      componentId: 'my-section',
      provenance: { ...def.provenance!, componentId: 'layout.section' }
    };
    expect(sectionHiddenAxes(copy, placed({}))).toEqual(['position']);
    expect(sectionHiddenAxes(copy, placed({ variants: { height: 'tall' } }))).toEqual([]);
  });

  it('leaves every other component, and a Section without the two axes, alone', () => {
    const s = createStarterState('blank', 'Position', false);
    expect(sectionHiddenAxes(s.components[installComponent(s, 'hero.centered')], placed({}))).toEqual([]);
    expect(sectionHiddenAxes(undefined, placed({}))).toEqual([]);
    const { height: _height, ...noHeight } = def.variantAxes!;
    expect(sectionHiddenAxes({ ...def, variantAxes: noHeight }, placed({}))).toEqual([]);
  });
});
