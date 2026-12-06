import { describe, expect, it } from 'vitest';
import { compile } from 'svelte/compiler';
import type { InstanceNode, ProjectState } from '@shared/types';
import { findVariant, selectedVariants, selectedVariantStyles } from '@shared/variants';
import { createStarterState } from '@catalogue/starters';
import { catalogueEntries, listThemes } from '@catalogue/index';
import { catalogueIndex } from '../../src/agent/context';
import { checkAuthority } from '../../src/agent/scope';
import { applyOperations } from '@pipeline/apply';
import { installComponent, makeInstance } from '@engine/install';
import { validateState } from '@pipeline/validate';
import { STYLES_DIR, generateManagedComponent, generateProject } from '@generator/index';
import { P, item, tok } from '@catalogue/dsl';
import { foundationDesign, projectDesign, type DesignSpec } from './fixtures/packs';

const fresh = () => createStarterState('business', 'Test Studio', false);
const home = (s: ProjectState) => s.pages[s.site.homePageId];
const owner = (s: ProjectState) => ({ kind: 'page' as const, id: s.site.homePageId });
const add = (s: ProjectState, componentId: string, variants?: string | Record<string, string>) => {
  const node = makeInstance(s.components[installComponent(s, componentId)], {}, variants);
  home(s).nodes[node.id] = node;
  home(s).rootIds.push(node.id);
  return node;
};
/**
 * A card grid built in the editor, with a tone axis styling its root and a layout axis styling its grid: the shape of
 * the managed design whose axes the editor edits and generates (Foundation's sections are code components).
 */
const GRID: DesignSpec = {
  componentId: 'cards.grid',
  name: 'Cards',
  properties: {
    items: P.list('Cards', 'Card', { title: P.str('Title', 'Card') }, [{ title: 'One' }, { title: 'Two' }, { title: 'Three' }])
  },
  parts: { root: { nodeId: 'root', label: 'Cards' }, grid: { nodeId: 'grid', label: 'Card grid' } },
  variantAxes: {
    tone: {
      label: 'Tone',
      default: 'default',
      options: {
        default: { label: 'Default' },
        muted: { label: 'Soft background', styles: { root: { base: { background: tok('color.surface-alt') } } } },
        inverse: { label: 'Dark', styles: { root: { base: { background: tok('color.inverse'), color: tok('color.on-inverse') } } } }
      }
    },
    layout: {
      label: 'Layout',
      default: 'default',
      options: {
        default: { label: 'Three columns' },
        'two-columns': { label: 'Two columns', styles: { grid: { desktop: { columns: 2 } } } },
        'four-columns': { label: 'Four columns', styles: { grid: { desktop: { columns: 4 } } } }
      }
    }
  },
  build: (b) =>
    b.el('root', 'section', { name: 'Cards' }, [
      b.el('grid', 'ul', { name: 'Card grid', styles: { base: { layout: 'grid', columns: 1 }, desktop: { columns: 3 } } }, [
        b.repeat('cards', 'items', [b.el('card', 'li', { name: 'Card' }, [b.text('title', 'h3', item('title'), { name: 'Title' })])])
      ])
    ])
};
/** The grid's ID and the stem of its generated class names. */
const GRID_ID = foundationDesign(GRID).id;
const GRID_KEY = 'so-foundation-cards-grid';

/** A design in the project (the theme's, or with `own` the project's), placed on Home with these choices. */
function addDesign(s: ProjectState, spec: DesignSpec, variants?: Record<string, string>, own = false): InstanceNode {
  // A copy: a design's properties are its spec's own objects, which a test changes.
  const def = structuredClone(own ? projectDesign(s, spec) : foundationDesign(spec));
  s.components[def.id] = def;
  const node = makeInstance(def, {}, variants);
  home(s).nodes[node.id] = node;
  home(s).rootIds.push(node.id);
  return node;
}

describe('choosing variants', () => {
  it('changes one axis and keeps the other', () => {
    const s = fresh();
    const grid = add(s, 'features.grid', { layout: 'four-columns' });
    const { state } = applyOperations(s, [
      { type: 'instance.setVariant', owner: owner(s), nodeId: grid.id, axis: 'tone', variant: 'inverse' }
    ]);
    expect((home(state).nodes[grid.id] as InstanceNode).variants).toEqual({ layout: 'four-columns', tone: 'inverse' });
  });

  it('finds the axis from the option alone', () => {
    const s = fresh();
    const grid = add(s, 'features.grid');
    const { state } = applyOperations(s, [{ type: 'instance.setVariant', owner: owner(s), nodeId: grid.id, variant: 'two-columns' }]);
    expect((home(state).nodes[grid.id] as InstanceNode).variants).toEqual({ layout: 'two-columns' });
  });

  it('refuses an option or axis that does not exist, naming the valid ones', () => {
    const s = fresh();
    const grid = add(s, 'features.grid');
    expect(() => applyOperations(s, [{ type: 'instance.setVariant', owner: owner(s), nodeId: grid.id, variant: 'nope' }])).toThrow(
      /tone: default, muted, inverse; layout:/
    );
    expect(() =>
      applyOperations(s, [{ type: 'instance.setVariant', owner: owner(s), nodeId: grid.id, axis: 'tone', variant: 'two-columns' }])
    ).toThrow(/no tone "two-columns"/);
    expect(() =>
      applyOperations(s, [{ type: 'instance.setVariant', owner: owner(s), nodeId: grid.id, axis: 'size', variant: 'default' }])
    ).toThrow(/no variant axis "size"/);
  });

  it('asks for the axis when an option ID is on several', () => {
    const def = structuredClone(listThemes()[0].components.find((c) => c.componentId === 'features.grid')!);
    def.variantAxes!.layout.options.muted = { label: 'Muted layout' };
    expect(findVariant(def, 'muted')).toEqual({ error: expect.stringMatching(/several variant axes/) });
    expect(findVariant(def, 'muted', 'layout')).toEqual({ axis: 'layout', id: 'muted' });
    expect(findVariant(def, 'default')).toEqual({ axis: 'tone', id: 'default' });
  });

  it('inserts with options on several axes', () => {
    const s = fresh();
    const { state, results } = applyOperations(s, [
      { type: 'node.insert', owner: owner(s), componentId: 'features.grid', variants: { tone: 'muted', layout: 'two-columns' } }
    ]);
    expect((home(state).nodes[results[0].nodeId as string] as InstanceNode).variants).toEqual({ tone: 'muted', layout: 'two-columns' });
    expect(() =>
      applyOperations(s, [{ type: 'node.insert', owner: owner(s), componentId: 'features.grid', variants: { tone: 'two-columns' } }])
    ).toThrow(/no tone/);
  });

  it('falls back to the axis default for a stale choice', () => {
    const def = listThemes()[0].components.find((c) => c.componentId === 'features.grid')!;
    expect(selectedVariants(def, { tone: 'gone' })).toEqual({ tone: 'default', layout: 'default' });
  });

  it('warns about a placement naming an option that is gone', () => {
    const s = fresh();
    const grid = add(s, 'features.grid');
    grid.variants = { tone: 'gone' };
    expect(validateState(s).some((d) => d.code === 'VARIANT_UNKNOWN' && d.nodeId === grid.id)).toBe(true);
  });
});

describe('editing axes on a project component', () => {
  /** The card grid as the project's own design, placed on Home. */
  const forked = () => {
    const s = fresh();
    const grid = addDesign(s, GRID, undefined, true);
    return { s, id: grid.definitionId, nodeId: grid.id };
  };

  it('adds an option to a named axis, and a new axis on request', () => {
    const { s, id } = forked();
    const { state } = applyOperations(s, [
      { type: 'component.setVariant', definitionId: id, axis: 'tone', variant: 'quiet', label: 'Quiet' },
      { type: 'component.setVariant', definitionId: id, axis: 'density', axisLabel: 'How dense', variant: 'compact', label: 'Compact' }
    ]);
    const axes = state.components[id].variantAxes!;
    expect(axes.tone.options.quiet.label).toBe('Quiet');
    expect(axes.tone.default).toBe('default');
    // A new axis keeps a plain base option as its default, so placements look as they did.
    expect(axes.density).toEqual({
      label: 'How dense',
      default: 'default',
      options: { default: { label: 'Default' }, compact: { label: 'Compact' } }
    });
  });

  it('asks which axis when there are several', () => {
    const { s, id } = forked();
    expect(() => applyOperations(s, [{ type: 'component.setVariant', definitionId: id, variant: 'quiet', label: 'Quiet' }])).toThrow(
      /Name the axis/
    );
  });

  it('removes an option, resets placements on it and drops an empty axis', () => {
    const { s, id, nodeId } = forked();
    const { state } = applyOperations(s, [
      { type: 'component.setVariant', definitionId: id, axis: 'density', variant: 'compact', label: 'Compact' },
      { type: 'instance.setVariant', owner: owner(s), nodeId, axis: 'density', variant: 'compact' },
      { type: 'instance.setVariant', owner: owner(s), nodeId, axis: 'tone', variant: 'muted' },
      { type: 'component.removeVariant', definitionId: id, axis: 'density', variant: 'compact' }
    ]);
    expect(state.components[id].variantAxes!.density.options).toEqual({ default: { label: 'Default' } });
    expect((home(state).nodes[nodeId] as InstanceNode).variants).toEqual({ tone: 'muted' });
    const emptied = applyOperations(state, [
      { type: 'component.removeVariant', definitionId: id, axis: 'density', variant: 'default' }
    ]).state;
    expect(emptied.components[id].variantAxes!.density).toBeUndefined();
  });

  it('refuses an axis with no option on a style operation, which would edit the base styles', () => {
    const { s, id } = forked();
    const own = { kind: 'component' as const, id };
    expect(() =>
      applyOperations(s, [
        { type: 'node.setStyle', owner: own, nodeId: 'grid', axis: 'tone', scope: 'base', property: 'gap', value: '7px' }
      ])
    ).toThrow(/needs a "variant"/);
    expect(() => applyOperations(s, [{ type: 'node.resetStyles', owner: own, nodeId: 'grid', axis: 'tone' }])).toThrow(/needs a "variant"/);
  });

  it('styles one option of a named axis', () => {
    const { s, id } = forked();
    const { state } = applyOperations(s, [
      {
        type: 'node.setStyle',
        owner: { kind: 'component', id },
        nodeId: 'grid',
        axis: 'layout',
        variant: 'two-columns',
        scope: 'base',
        property: 'gap',
        value: '7px'
      }
    ]);
    expect(state.components[id].variantAxes!.layout.options['two-columns'].styles!.grid.base!.gap).toBe('7px');
  });
});

describe('generating variant axes', () => {
  it('puts one class per axis on the root and combines their rules', () => {
    const s = fresh();
    addDesign(s, GRID, { tone: 'inverse', layout: 'four-columns' });
    const files = generateProject(s);
    const css = files.get(`${STYLES_DIR}/components.css`)!;
    expect(css).toContain(`.${GRID_KEY}--tone-inverse.${GRID_KEY}__root`);
    expect(css).toContain(`.${GRID_KEY}--layout-four-columns.${GRID_KEY}__grid`);
    const component = generateManagedComponent(s, s.components[GRID_ID], {});
    expect(component).toContain('variant_tone = "default"');
    expect(component).toContain('variant_layout = "default"');
    expect(component).toContain(`\`${GRID_KEY}--tone-\${variant_tone}\``);
    expect(component).toContain(`\`${GRID_KEY}--layout-\${variant_layout}\``);
    const page = [...files.entries()].find(([p]) => p === 'src/routes/+page.svelte')![1];
    expect(page).toContain('variant_tone="inverse"');
    expect(page).toContain('variant_layout="four-columns"');
  });

  it('compiles with every combination in place', () => {
    const s = fresh();
    for (const tone of ['default', 'muted', 'inverse'])
      for (const layout of ['default', 'two-columns', 'four-columns']) add(s, 'features.grid', { tone, layout });
    for (const [path, source] of generateProject(s)) {
      if (!path.endsWith('.svelte')) continue;
      expect(() => compile(source, { filename: path, generate: 'server', runes: true })).not.toThrow();
    }
  });

  it('gives a code component its tone in the prop its axis names', () => {
    const s = fresh();
    add(s, 'contact.form', { tone: 'inverse' });
    const page = generateProject(s).get('src/routes/+page.svelte')!;
    expect(page).toContain('variant_tone="inverse"');
  });

  it('ignores axis and option IDs from a hand-edited file that cannot be generated', () => {
    const s = fresh();
    const placed = addDesign(s, GRID);
    const def = s.components[GRID_ID];
    const bad = 'x{}body{display:none}';
    def.variantAxes!.tone.options[bad] = { label: 'Bad', styles: { root: { base: { opacity: 0.5 } } } };
    def.variantAxes!['bad`${1}'] = { label: 'Bad', default: 'a', options: { a: { label: 'A' } } };
    placed.variants = { tone: bad };
    const files = generateProject(s);
    expect(files.get(`${STYLES_DIR}/components.css`)).not.toContain('display:none');
    expect(files.get('src/routes/+page.svelte')).not.toContain('display:none');
    for (const [path, source] of files)
      if (path.endsWith('.svelte')) expect(() => compile(source, { filename: path, generate: 'server', runes: true })).not.toThrow();
    def.owner = 'project';
    expect(validateState(s).some((d) => d.code === 'VARIANT_ID_INVALID')).toBe(true);
  });

  it('lets the later axis win a property both set, as the Inspector shows it', () => {
    const s = fresh();
    addDesign(s, GRID, { tone: 'muted', layout: 'two-columns' });
    const def = s.components[GRID_ID];
    def.variantAxes!.tone.options.muted.styles!.grid = { base: { gap: '1.234px' } };
    def.variantAxes!.layout.options['two-columns'].styles!.grid = { base: { gap: '2.345px' } };
    const css = generateProject(s).get(`${STYLES_DIR}/components.css`)!;
    expect(css.indexOf('gap: 1.234px')).toBeGreaterThan(-1);
    expect(css.indexOf('gap: 2.345px')).toBeGreaterThan(css.indexOf('gap: 1.234px'));
    expect(selectedVariantStyles(def, { tone: 'muted', layout: 'two-columns' }, 'grid').at(-1)!.base!.gap).toBe('2.345px');
  });

  it('lets one axis show a node another axis hides', () => {
    const s = fresh();
    addDesign(s, GRID, { tone: 'muted', layout: 'two-columns' });
    const def = s.components[GRID_ID];
    def.variantAxes!.tone.options.muted.styles!.grid = { base: { hidden: true } };
    def.variantAxes!.layout.options['two-columns'].styles!.grid = { base: { hidden: false } };
    expect(generateProject(s).get(`${STYLES_DIR}/components.css`)).toMatch(
      new RegExp(`--layout-two-columns\\.${GRID_KEY}__grid \\{[^}]*display: `)
    );
  });

  it('gives a theme’s code component its tone in the prop its manifest declares, and no other', () => {
    const s = fresh();
    add(s, 'contact.form', { tone: 'inverse' });
    expect(s.components['foundation.contact.form'].variantAxes!.tone.prop).toBe('variant_tone');
    const page = generateProject(s).get('src/routes/+page.svelte')!;
    const tag = page.slice(page.indexOf('<C_foundation_contact_form'));
    const form = tag.slice(0, tag.indexOf('/>'));
    expect(form).toContain('variant_tone="inverse"');
    expect(form).not.toMatch(/\svariant=/);
  });

  it('never renames a property into the variant prop namespace', () => {
    const s = fresh();
    addDesign(s, GRID);
    const def = s.components[GRID_ID];
    def.properties.variant_tone = { type: 'string', label: 'Clash', default: 'x' };
    expect(() => compile(generateManagedComponent(s, def, {}), { generate: 'server', runes: true })).not.toThrow();
  });
});

describe('selection-scoped AI runs', () => {
  it('cannot rename an axis while adding an option to it', () => {
    const s = fresh();
    const id = addDesign(s, GRID, undefined, true).definitionId;
    const authority = { kind: 'selection' as const, owner: { kind: 'component' as const, id }, nodeId: 'grid', label: 'Grid' };
    expect(
      checkAuthority(s, [{ type: 'component.setVariant', definitionId: id, axis: 'tone', variant: 'quiet', label: 'Quiet' }], authority)
    ).toBeNull();
    expect(
      checkAuthority(
        s,
        [{ type: 'component.setVariant', definitionId: id, axis: 'tone', axisLabel: 'Renamed', variant: 'quiet', label: 'Quiet' }],
        authority
      )
    ).not.toBeNull();
  });
});

describe('the AI catalogue signature', () => {
  it('lists each axis with its options', () => {
    const grid = catalogueIndex('foundation').find((c) => c.componentId === 'features.grid')!;
    expect(grid.variants).toEqual({
      tone: ['default', 'muted', 'inverse'],
      layout: ['default', 'two-columns', 'four-columns', 'sticky-split']
    });
    expect(catalogueEntries('foundation').find((c) => c.componentId === 'contact.form')!.axes).toEqual({
      tone: ['default', 'muted', 'inverse']
    });
  });
});
