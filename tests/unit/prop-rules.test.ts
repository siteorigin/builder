/**
 * Property rules and conditional defaults (#4531): a component's property schema shows, hides or requires a field by
 * another property's value or a variant axis's option, and gives a setting a default per choice. One evaluation
 * (shared/prop-rules.ts) decides what a placement's Content shows, what its checks require and what the site is given.
 */
import { describe, expect, it } from 'vitest';
import type { ComponentDefinition, GraphNode, InstanceNode, ProjectState, PropSchema } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { blocksSaving, introducedDiagnostics, validateState } from '@pipeline/validate';
import { madeRequiredBy, requiredProblems } from '@engine/required';
import { startingProps, inheritsDefault } from '@engine/install';
import { generateManagedComponent, generateProject } from '@generator/index';
import { effectiveProps } from '@generator/checks';
import { contentHiddenProps } from '@shared/hidden-fields';
import {
  UNKNOWN,
  placementDefault,
  placementRuleFields,
  propRuleProblems,
  propRuleState,
  ruleCycle,
  ruleHiddenProps,
  ruleReaders,
  ruleSources
} from '@shared/prop-rules';
import { withRuleRefsRenamed, rowsFromProperties } from '../../src/renderer/src/lib/prop-schema';

type Def = Pick<ComponentDefinition, 'properties' | 'variantAxes'>;

const LAYOUT_AXIS = {
  layout: {
    label: 'Layout',
    default: 'centered',
    options: { centered: { label: 'Centered' }, split: { label: 'Split' } }
  }
};

/** A hero: an image only a split layout shows and needs, an image side only it reads, columns that follow it. */
function heroDef(): Def {
  return {
    variantAxes: structuredClone(LAYOUT_AXIS),
    properties: {
      title: { type: 'string', label: 'Title', default: 'Hello' },
      showButton: { type: 'boolean', label: 'Show button', default: true },
      buttonLabel: {
        type: 'string',
        label: 'Button label',
        default: 'Go',
        rules: [{ effect: 'hide', when: { prop: 'showButton', equals: false } }]
      },
      image: {
        type: 'image',
        label: 'Image',
        default: { assetId: null, alt: '' },
        rules: [
          { effect: 'show', when: { axis: 'layout', equals: 'split' } },
          { effect: 'required', when: { axis: 'layout', equals: 'split' } }
        ]
      },
      side: {
        type: 'enum',
        label: 'Image side',
        default: 'left',
        options: [
          { value: 'left', label: 'Left' },
          { value: 'right', label: 'Right' }
        ],
        rules: [{ effect: 'show', when: { axis: 'layout', equals: 'split' } }],
        conditionalDefaults: [{ when: { axis: 'layout', equals: 'split' }, value: 'right' }]
      },
      columns: {
        type: 'number',
        label: 'Columns',
        default: 1,
        conditionalDefaults: [{ when: { prop: 'side', equals: 'right' }, value: 3 }]
      }
    } as Record<string, PropSchema>
  };
}

describe('evaluating a placement’s rules', () => {
  it('hides a field whose hide rule holds and one whose show rules all fail, keeping the rest', () => {
    const def = heroDef();
    expect(ruleHiddenProps(def, {}, undefined)).toEqual(['image', 'side']);
    expect(ruleHiddenProps(def, { showButton: false }, { layout: 'split' })).toEqual(['buttonLabel']);
    // A choice the axis does not offer shows its default, as the site does.
    expect(ruleHiddenProps(def, {}, { layout: 'gone' })).toEqual(['image', 'side']);
  });

  it('requires a field only while a required rule holds and the field shows', () => {
    const def = heroDef();
    expect(propRuleState(def, { props: {}, variants: { layout: 'split' } }).requiredByRule('image')).toBe(true);
    expect(propRuleState(def, { props: {}, variants: { layout: 'centered' } }).requiredByRule('image')).toBe(false);
  });

  it('gives the first conditional default that holds, chained through another setting’s own default', () => {
    const def = heroDef();
    expect(placementDefault(def, 'side', { props: {}, variants: { layout: 'split' } })).toBe('right');
    expect(placementDefault(def, 'side', { props: {}, variants: {} })).toBe('left');
    // Columns read the side, which the layout's default chose.
    expect(placementDefault(def, 'columns', { props: {}, variants: { layout: 'split' } })).toBe(3);
    // A placement's own side wins over the default its layout would give.
    expect(placementDefault(def, 'columns', { props: { side: 'left' }, variants: { layout: 'split' } })).toBe(1);
  });

  it('treats a bound input as unknown: never hiding, never surely requiring, the default left to the site', () => {
    const def = heroDef();
    const st = propRuleState(def, { props: {}, variants: { layout: { $state: 'mode' } } });
    expect(st.visible('image')).toBe(UNKNOWN);
    expect(st.requiredByRule('image')).toBe(UNKNOWN);
    expect(st.defaultOf('side')).toBe(UNKNOWN);
    expect(ruleHiddenProps(def, {}, { layout: { $state: 'mode' } })).toEqual([]);
    expect(placementDefault(def, 'side', { props: {}, variants: { layout: { $state: 'mode' } } })).toBe('left');
    // A caller that knows the bound value decides it.
    expect(placementDefault(def, 'side', { props: {}, variants: { layout: { $state: 'mode' } }, resolve: () => 'split' })).toBe('right');
  });

  it('says in the Inspector which default a field shows and when it is required', () => {
    const def = heroDef();
    const fields = placementRuleFields(def, { props: {}, variants: { layout: 'split' } });
    expect(fields.fallback('side')).toBe('right');
    expect(fields.from('side')).toBe('“Layout” is “Split”');
    expect(fields.from('columns')).toBe('“Image side” is “Right”');
    expect(fields.schema('image', def.properties.image).required).toBe(true);
    expect(fields.schema('title', def.properties.title)).toBe(def.properties.title);
    expect(placementRuleFields(def, { props: {}, variants: { layout: { $prop: 'x' } } }).varies('side')).toBe(true);
  });
});

describe('validating rules with the whole definition', () => {
  const withRule = (prop: string, patch: Partial<PropSchema>): Def => {
    const def = heroDef();
    def.properties[prop] = { ...def.properties[prop], ...patch } as PropSchema;
    return def;
  };

  it('accepts the hero as it is', () => {
    expect(propRuleProblems(heroDef())).toEqual([]);
  });

  it('refuses a condition naming a property, an option, an axis or an axis option the component lacks', () => {
    const cases: Array<[PropSchema['rules'], RegExp]> = [
      [[{ effect: 'show', when: { prop: 'gone', equals: true } }], /"gone", which is not one of the component’s properties/],
      [[{ effect: 'show', when: { prop: 'side', equals: 'middle' } }], /“middle”, which is not an option of “Image side”/],
      [[{ effect: 'show', when: { axis: 'tone', equals: 'dark' } }], /variant axis "tone", which the component does not have/],
      [[{ effect: 'show', when: { axis: 'layout', equals: 'wide' } }], /“wide”, which is not an option of the “Layout” variant axis/],
      [[{ effect: 'show', when: { prop: 'title', equals: 'x' } }], /“Title”, which is not a choice or a yes\/no property/],
      [[{ effect: 'show', when: { prop: 'showButton', equals: 'yes' } }], /which is on or off/],
      [[{ effect: 'show', when: { prop: 'buttonLabel', equals: 'x' } }], /its own value/]
    ];
    for (const [rules, message] of cases) {
      const problems = propRuleProblems(withRule('buttonLabel', { rules }));
      expect(problems.map((p) => p.message).join('\n')).toMatch(message);
    }
  });

  it('refuses a cycle among the properties rules and defaults read, naming its path', () => {
    const def = withRule('side', {
      rules: [{ effect: 'hide', when: { prop: 'showButton', equals: false } }]
    });
    def.properties.showButton = {
      ...def.properties.showButton,
      conditionalDefaults: [{ when: { prop: 'columnsOn', equals: true }, value: false }]
    } as PropSchema;
    def.properties.columnsOn = {
      type: 'boolean',
      label: 'Columns on',
      default: false,
      rules: [{ effect: 'show', when: { prop: 'side', equals: 'left' } }]
    } as PropSchema;
    const cycle = ruleCycle(def)!;
    expect(cycle[0]).toBe(cycle.at(-1));
    expect(new Set(cycle)).toEqual(new Set(['side', 'showButton', 'columnsOn']));
    const problem = propRuleProblems(def).find((p) => p.site === 'cycle');
    const label = (p: string) => def.properties[p].label;
    expect(problem?.message).toContain(
      `“${label(cycle[0])}” depends on “${label(cycle[1])}”, which depends on “${label(cycle[2])}”, which depends on “${label(cycle[3])}”`
    );
  });

  it('refuses conditional defaults on content, a required property a rule hides and rules on a list’s fields', () => {
    expect(
      propRuleProblems(withRule('title', { conditionalDefaults: [{ when: { axis: 'layout', equals: 'split' }, value: 'Hi' }] }))
    ).toEqual([expect.objectContaining({ prop: 'title', message: expect.stringMatching(/only a yes\/no, a choice or a number/) })]);
    expect(propRuleProblems(withRule('image', { required: true }))[0].message).toMatch(/always shown/);
    expect(
      propRuleProblems(withRule('side', { conditionalDefaults: [{ when: { axis: 'layout', equals: 'split' }, value: 'top' }] }))[0].message
    ).toMatch(/must be one of the options of “Image side”/);
    const listed = heroDef();
    listed.properties.items = {
      type: 'list',
      label: 'Items',
      itemLabel: 'Item',
      default: [],
      fields: {
        name: { type: 'string', label: 'Name', default: '', rules: [{ effect: 'hide', when: { axis: 'layout', equals: 'split' } }] }
      }
    } as unknown as PropSchema;
    expect(propRuleProblems(listed)[0].message).toMatch(/only a property has/);
  });

  it('lists what a condition can test and who reads a property or an option', () => {
    const def = heroDef();
    expect(ruleSources(def, 'columns').map((s) => s.key)).toEqual(['axis:layout', 'prop:showButton', 'prop:side']);
    expect(ruleReaders(def, { prop: 'side' })).toEqual(['columns']);
    expect(ruleReaders(def, { axis: 'layout', option: 'split' })).toEqual(['image', 'side']);
    expect(ruleReaders(def, { axis: 'layout', option: 'centered' })).toEqual([]);
  });

  it('keeps a code schema’s rules on a property renamed as it is edited', () => {
    const rows = rowsFromProperties(heroDef().properties as Record<string, unknown>);
    const at = rows.findIndex((r) => r.name === 'side');
    const renamed = rows.map((r, i) => (i === at ? { ...r, name: 'imageSide' } : r));
    const next = withRuleRefsRenamed(renamed, 'side', 'imageSide');
    const columns = next.find((r) => r.name === 'columns')!;
    expect((columns.schema.conditionalDefaults as Array<{ when: unknown }>)[0].when).toEqual({ prop: 'imageSide', equals: 'right' });
  });
});

const home = (s: ProjectState) => ({ kind: 'page' as const, id: s.site.homePageId });

/** Place the hero inside `panel`'s design, its layout bound to the panel's own UI state, which a button can change. */
function nestBound(panel: ComponentDefinition, defId: string) {
  panel.state = {
    mode: {
      type: 'enum',
      label: 'Mode',
      options: [
        { value: 'centered', label: 'Centered' },
        { value: 'split', label: 'Split' }
      ],
      initial: 'centered'
    }
  };
  panel.tree!.nodes.nested = {
    id: 'nested',
    kind: 'instance',
    definitionId: defId,
    props: {},
    variants: { layout: { $state: 'mode' } }
  } as unknown as GraphNode;
  const root = panel.tree!.nodes[panel.tree!.rootIds[0]] as { children?: string[] };
  root.children = [...(root.children ?? []), 'nested'];
}
const saving = (s: ProjectState) => validateState(s, { sectionLinks: false }).filter(blocksSaving);

/** A project component with the hero's properties and layout axis, placed once on the home page. */
function project() {
  let s = createStarterState('blank', 'Rules', false);
  const made = applyOperations(s, [{ type: 'component.create', name: 'Hero' }]);
  const defId = made.results[0].definitionId as string;
  s = applyOperations(made.state, [
    {
      type: 'component.setVariant',
      definitionId: defId,
      axis: 'layout',
      axisLabel: 'Layout',
      variant: 'centered',
      label: 'Centered',
      makeDefault: true
    },
    { type: 'component.setVariant', definitionId: defId, axis: 'layout', variant: 'split', label: 'Split' }
  ]).state;
  const ops: EditOperation[] = Object.entries(heroDef().properties).map(([prop, schema]) => ({
    type: 'component.setPropSchema',
    definitionId: defId,
    prop,
    schema: schema as unknown as Record<string, unknown>
  }));
  s = applyOperations(s, ops).state;
  const put = applyOperations(s, [{ type: 'node.insert', owner: home(s), parentId: null, definitionId: defId }]);
  return { s: put.state, defId, nodeId: put.results[0].nodeId as string };
}

describe('the engine', () => {
  it('stores rules and conditional defaults as normalized, and drops empty lists', () => {
    const { s, defId } = project();
    const def = s.components[defId];
    expect(def.properties.side.conditionalDefaults).toEqual([{ when: { axis: 'layout', equals: 'split' }, value: 'right' }]);
    expect(def.properties.image.rules).toHaveLength(2);
    const cleared = applyOperations(s, [
      { type: 'component.setPropSchema', definitionId: defId, prop: 'side', schema: { ...def.properties.side, conditionalDefaults: [] } }
    ]).state;
    expect(cleared.components[defId].properties.side).not.toHaveProperty('conditionalDefaults');
  });

  it('refuses a malformed rule, a conditional default on text and a rule on a list’s field as they are written', () => {
    const { s, defId } = project();
    const set = (prop: string, schema: Record<string, unknown>) =>
      applyOperations(s, [{ type: 'component.setPropSchema', definitionId: defId, prop, schema }]);
    expect(() =>
      set('title', { type: 'string', label: 'Title', rules: [{ effect: 'grow', when: { axis: 'layout', equals: 'split' } }] })
    ).toThrow(/effect must be show, hide or required/);
    expect(() =>
      set('title', { type: 'string', label: 'Title', conditionalDefaults: [{ when: { axis: 'layout', equals: 'split' }, value: 'Hi' }] })
    ).toThrow(/only a yes\/no, a choice or a number/);
    expect(() =>
      set('side', {
        ...s.components[defId].properties.side,
        conditionalDefaults: [{ when: { axis: 'layout', equals: 'split' }, value: 'top' }]
      })
    ).toThrow();
    expect(() =>
      set('items', {
        type: 'list',
        label: 'Items',
        itemLabel: 'Item',
        fields: { name: { type: 'string', label: 'Name', rules: [{ effect: 'hide', when: { axis: 'layout', equals: 'split' } }] } }
      })
    ).toThrow(/only a component's own properties have rules/);
    expect(() =>
      set('showButton', { type: 'boolean', label: 'Show', rules: [{ effect: 'required', when: { axis: 'layout', equals: 'split' } }] })
    ).toThrow(/asks nothing/);
  });

  it('refuses removing a property, an option or an axis a rule tests, and a cycle', () => {
    const { s, defId } = project();
    const before = saving(s);
    const refused = (ops: EditOperation[]) => introducedDiagnostics(before, saving(applyOperations(s, ops).state)).map((d) => d.code);
    expect(refused([{ type: 'component.removePropSchema', definitionId: defId, prop: 'side' }])).toContain('PROP_RULE_INVALID');
    expect(refused([{ type: 'component.removeVariant', definitionId: defId, axis: 'layout', variant: 'split' }])).toContain(
      'PROP_RULE_INVALID'
    );
    // Side shown by the button switch, whose default follows side: a circle.
    expect(
      refused([
        {
          type: 'component.setPropSchema',
          definitionId: defId,
          prop: 'side',
          schema: { ...s.components[defId].properties.side, rules: [{ effect: 'show', when: { prop: 'showButton', equals: true } }] }
        },
        {
          type: 'component.setPropSchema',
          definitionId: defId,
          prop: 'showButton',
          schema: {
            ...s.components[defId].properties.showButton,
            conditionalDefaults: [{ when: { prop: 'side', equals: 'left' }, value: false }]
          }
        }
      ])
    ).toContain('PROP_RULE_INVALID');
    // Removing a property nothing tests is not.
    expect(refused([{ type: 'component.removePropSchema', definitionId: defId, prop: 'columns' }])).not.toContain('PROP_RULE_INVALID');
  });

  it('requires a field while its rule holds: reported when a variant switch reveals it, refused when it is emptied', () => {
    const { s, nodeId } = project();
    const owner = home(s);
    expect(requiredProblems(s).filter((p) => p.nodeId === nodeId)).toEqual([]);
    // Switching to the split layout reveals an empty image: reported for the author to fill in, not refused.
    const ops: EditOperation[] = [{ type: 'instance.setVariant', owner, nodeId, axis: 'layout', variant: 'split' }];
    const split = applyOperations(s, ops).state;
    const found = requiredProblems(split).filter((p) => p.nodeId === nodeId);
    expect(found.map((p) => p.message)).toEqual([expect.stringMatching(/Image is required while “Layout” is “Split”: it needs a picture/)]);
    const introduced = introducedDiagnostics(saving(s), saving(split)).filter((d) => d.code === 'PROP_REQUIRED_EMPTY');
    expect(introduced).toHaveLength(1);
    expect(introduced.every((d) => madeRequiredBy(s, split, ops, d))).toBe(true);
    // Writing an empty image while the rule holds is refused as it is written.
    expect(() =>
      applyOperations(split, [
        { type: 'instance.setProp', owner, nodeId, prop: 'image', value: { assetId: 'as_x', alt: 'x' } },
        { type: 'instance.setProp', owner, nodeId, prop: 'image', value: { assetId: null, alt: '' } }
      ])
    ).toThrow();
  });

  it('warns rather than refuses a requirement a bound axis may bring in', () => {
    const { s, defId } = project();
    const outer = applyOperations(s, [{ type: 'component.create', name: 'Panel' }]);
    const panelId = outer.results[0].definitionId as string;
    const st = outer.state;
    const panel = st.components[panelId];
    nestBound(panel, defId);
    const found = validateState(st, { sectionLinks: false }).filter((d) => d.code.startsWith('PROP_REQUIRED') && d.nodeId === 'nested');
    expect(found.map((d) => [d.code, d.severity])).toEqual([['PROP_REQUIRED_MAYBE_EMPTY', 'warning']]);
  });

  it('starts a theme placement without a copy of a setting whose default follows a choice, and lets it reset', () => {
    const def = { ...heroDef(), owner: 'theme', id: 't.hero', name: 'Hero' } as unknown as ComponentDefinition;
    const props = startingProps(def);
    expect(Object.keys(props)).not.toContain('side');
    expect(Object.keys(props)).not.toContain('columns');
    expect(props.title).toBe('Hello');
    expect(inheritsDefault(def, 'side', {})).toBe(true);
    expect(inheritsDefault(def, 'title', {})).toBe(false);
  });
});

describe('the Inspector and the site agree', () => {
  it('leaves hidden fields out of Content and the evaluated default in the checks', () => {
    const { s, defId, nodeId } = project();
    const node = s.pages[s.site.homePageId].nodes[nodeId] as InstanceNode;
    const def = s.components[defId];
    expect(contentHiddenProps(s, def, node.props, node.variants)).toEqual(['image', 'side']);
    const split = { ...node, variants: { layout: 'split' } };
    expect(contentHiddenProps(s, def, split.props, split.variants)).toEqual([]);
    const props = effectiveProps(s, def, split, { props: {} });
    expect([props.side, props.columns]).toEqual(['right', 3]);
  });

  it('passes an unset setting the default its choices give it', () => {
    const { s, nodeId } = project();
    const owner = home(s);
    const split = applyOperations(s, [{ type: 'instance.setVariant', owner, nodeId, axis: 'layout', variant: 'split' }]).state;
    const page = generateProject(split, { instrument: false }).get('src/routes/+page.svelte')!;
    expect(page).toMatch(/side=\{"right"\}/);
    expect(page).toMatch(/columns=\{3\}/);
    const own = applyOperations(split, [{ type: 'instance.setProp', owner, nodeId, prop: 'side', value: 'left' }]).state;
    const ownPage = generateProject(own, { instrument: false }).get('src/routes/+page.svelte')!;
    expect(ownPage).toMatch(/side=\{"left"\}/);
    expect(ownPage).toMatch(/columns=\{1\}/);
  });

  it('decides the default as the page runs where the axis is bound to the design’s UI state', () => {
    const { s, defId } = project();
    const outer = applyOperations(s, [{ type: 'component.create', name: 'Panel' }]);
    const panelId = outer.results[0].definitionId as string;
    const st = outer.state;
    const panel = st.components[panelId];
    nestBound(panel, defId);
    const svelte = generateManagedComponent(st, panel, { instrument: false });
    // Side follows the bound layout; columns follow side in turn.
    const axis = String.raw`\(\[[^\]]*"split"[^\]]*\]\.includes\(so_state_mode\) \? so_state_mode : "centered"\)`;
    expect(svelte).toMatch(new RegExp(String.raw`side=\{\(${axis} === "split" \? "right" : "left"\)\}`));
    expect(svelte).toMatch(new RegExp(String.raw`columns=\{\(\(${axis} === "split" \? "right" : "left"\) === "right" \? 3 : 1\)\}`));
    expect(placementDefault(st.components[defId], 'columns', { props: {}, variants: { layout: { $state: 'mode' } } })).toBe(1);
  });
});
