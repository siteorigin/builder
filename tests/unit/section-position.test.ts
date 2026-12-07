/**
 * A placed Section's Design leaves out Content position while the band is exactly as tall as its content (#4067): at
 * Fits its content with no Min height in its styles there is no room for the content to move in. Inside a design, the
 * design's placements and looks can give it a Min height too.
 */
import { describe, expect, it } from 'vitest';
import type { EditOperation } from '@shared/ops';
import type { ComponentDefinition, InstanceNode } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { installComponent } from '@engine/install';
import { applyOperations } from '@pipeline/apply';
import { sectionHiddenAxes, sectionHiddenAxesInDesign } from '@shared/section-position';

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
    for (const scope of ['base', 'phone', 'tablet', 'desktop', 'cq-narrow'] as const)
      expect(sectionHiddenAxes(def, placed({ overrides: { root: { [scope]: { minHeight: '40rem' } } } })), scope).toEqual([]);
    expect(sectionHiddenAxes(def, placed({ overrides: { root: { base: { minHeight: { token: 'space.section' } } } } }))).toEqual([]);
    for (const minHeight of ['560px', '0.5rem', 'calc(100svh - 4rem)', '60vh'])
      expect(sectionHiddenAxes(def, placed({ overrides: { root: { base: { minHeight } } } })), minHeight).toEqual([]);
    for (const minHeight of ['auto', 'none', '0', '0px', '0.0rem', '.0rem', '-0px', ''])
      expect(sectionHiddenAxes(def, placed({ overrides: { root: { base: { minHeight } } } })), minHeight).toEqual(['position']);
    expect(sectionHiddenAxes(def, placed({ overrides: { root: { base: { minHeight: 0 } } } }))).toEqual(['position']);
    expect(sectionHiddenAxes(def, placed({ overrides: { root: { 'base:hover': { minHeight: '560px' } } } }))).toEqual(['position']);
    // Another part's Min height, or another style on the Section, makes no room for its content.
    expect(sectionHiddenAxes(def, placed({ overrides: { container: { base: { minHeight: '560px' } } } }))).toEqual(['position']);
    expect(sectionHiddenAxes(def, placed({ overrides: { root: { base: { paddingBlock: '200px' } } } }))).toEqual(['position']);
  });

  it('offers it when the Height is bound, only known where the page renders', () => {
    expect(sectionHiddenAxes(def, placed({ variants: { height: { $prop: 'height' } } }))).toEqual([]);
    expect(sectionHiddenAxes(def, placed({ variants: { height: { $item: 'height' } } }))).toEqual([]);
    expect(sectionHiddenAxes(def, placed({ variants: { height: { $state: 'view' } } }))).toEqual([]);
  });

  it('treats a copy made with Make unique as a Section', () => {
    const s = createStarterState('blank', 'Position', false);
    const owner = { kind: 'page' as const, id: s.site.homePageId };
    const r = applyOperations(s, [
      { type: 'node.insert', newNodeId: 'n_band', owner, componentId: 'layout.section' },
      { type: 'component.makeUnique', owner, nodeId: 'n_band', name: 'Visit band' }
    ] as EditOperation[]);
    const node = r.state.pages[owner.id].nodes.n_band as InstanceNode;
    const copy = r.state.components[node.definitionId];
    expect(copy.componentId, 'a copy of its own').not.toBe('layout.section');
    expect(copy.provenance?.componentId).toBe('layout.section');
    expect(sectionHiddenAxes(copy, node)).toEqual(['position']);
    expect(sectionHiddenAxes(copy, placed({ variants: { height: 'tall' } }))).toEqual([]);
  });

  it('leaves every other component, and a Section without the two axes, alone', () => {
    const s = createStarterState('blank', 'Position', false);
    expect(sectionHiddenAxes(s.components[installComponent(s, 'hero.centered')], placed({}))).toEqual([]);
    expect(sectionHiddenAxes(undefined, placed({}))).toEqual([]);
    const { height: _height, ...noHeight } = def.variantAxes!;
    expect(sectionHiddenAxes({ ...def, variantAxes: noHeight }, placed({}))).toEqual([]);
    const { position: _position, ...noPosition } = def.variantAxes!;
    expect(sectionHiddenAxes({ ...def, variantAxes: noPosition }, placed({}))).toEqual([]);
  });
});

describe('sectionHiddenAxesInDesign (#4067)', () => {
  const def = section();
  const band = { id: 'n_band' };

  /** A design holding the Section inside a wrapper, with one look of its own that styles the Section or not. */
  function design(
    lookStyles?: Record<string, unknown>,
    parts: ComponentDefinition['parts'] = { root: { nodeId: 'n_wrap', label: 'Band' } }
  ): Pick<ComponentDefinition, 'kind' | 'tree' | 'parts' | 'variantAxes'> {
    return {
      kind: 'managed',
      parts,
      tree: {
        rootIds: ['n_wrap'],
        nodes: {
          n_wrap: { id: 'n_wrap', kind: 'element', tag: 'div', children: ['n_band'] },
          n_band: { id: 'n_band', kind: 'instance', definitionId: def.id, props: {} }
        }
      },
      variantAxes: {
        look: {
          label: 'Look',
          default: 'plain',
          options: { plain: { label: 'Plain' }, tall: { label: 'Tall', ...(lookStyles ? { styles: { n_band: lookStyles } } : {}) } }
        }
      }
    } as Pick<ComponentDefinition, 'kind' | 'tree' | 'parts' | 'variantAxes'>;
  }

  it('reads a Section inside the design as on a page', () => {
    expect(sectionHiddenAxesInDesign(design(), def, band)).toEqual(['position']);
    expect(sectionHiddenAxesInDesign(design(), def, { ...band, variants: { height: 'tall' } })).toEqual([]);
    expect(sectionHiddenAxesInDesign(design(), def, { ...band, overrides: { root: { base: { minHeight: '30rem' } } } })).toEqual([]);
  });

  it('offers it on the Section at the design’s root, which each placement’s whole-section styles reach', () => {
    const s = createStarterState('blank', 'Position', false);
    const owner = { kind: 'page' as const, id: s.site.homePageId };
    let r = applyOperations(s, [{ type: 'node.insert', newNodeId: 'n_band', owner, componentId: 'layout.section' }] as EditOperation[]);
    r = applyOperations(r.state, [{ type: 'component.createFromNode', owner, nodeId: 'n_band', name: 'Visit band' }] as EditOperation[]);
    const made = r.state.components[r.results[0].definitionId as string];
    const root = made.tree!.nodes[made.tree!.rootIds[0]] as InstanceNode;
    expect(root.kind === 'instance' && r.state.components[root.definitionId].componentId).toBe('layout.section');
    expect(sectionHiddenAxes(r.state.components[root.definitionId], root), 'as on a page').toEqual(['position']);
    expect(sectionHiddenAxesInDesign(made, r.state.components[root.definitionId], root)).toEqual([]);
  });

  it('offers it when one of the design’s looks gives the Section a Min height that makes room', () => {
    expect(sectionHiddenAxesInDesign(design({ desktop: { minHeight: '36rem' } }), def, band)).toEqual([]);
    expect(sectionHiddenAxesInDesign(design({ base: { minHeight: 'auto' } }), def, band)).toEqual(['position']);
    expect(sectionHiddenAxesInDesign(design({ base: { paddingBlock: '8rem' } }), def, band)).toEqual(['position']);
  });

  it('offers it on a Section a part of the design exposes, when the part lets each placement set its Min height', () => {
    const exposed = (styleControls?: string[]) =>
      design(undefined, { root: { nodeId: 'n_wrap', label: 'Band' }, band: { nodeId: 'n_band', label: 'Inner band', styleControls } });
    expect(sectionHiddenAxesInDesign(exposed(['paddingBlock', 'minHeight']), def, band)).toEqual([]);
    // A part with no list offers every control.
    expect(sectionHiddenAxesInDesign(exposed(), def, band)).toEqual([]);
    expect(sectionHiddenAxesInDesign(exposed(['paddingBlock', 'background']), def, band)).toEqual(['position']);
  });
});
