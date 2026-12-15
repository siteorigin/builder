/**
 * Property rules and conditional defaults (#4531): a component's property schema shows, hides or requires a field by
 * another property's value or a variant axis's option, and gives a setting a default per choice. One evaluation
 * (shared/prop-rules.ts) decides what a placement's Content shows, what its checks require and what the site is given.
 */
import { describe, expect, it } from 'vitest';
import { compile } from 'svelte/compiler';
import type { ComponentDefinition, GraphNode, InstanceNode, ProjectState, PropSchema } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { blocksSaving, introducedDiagnostics, validateState } from '@pipeline/validate';
import { madeRequiredBy, requiredProblems } from '@engine/required';
import { startingProps, inheritsDefault } from '@engine/install';
import { generateManagedComponent, generateProject } from '@generator/index';
import { effectiveProps } from '@generator/checks';
import { treeShowsBreadcrumb } from '@generator/structured-data';
import { contentHiddenProps } from '@shared/hidden-fields';
import {
  UNKNOWN,
  openSource,
  placementDefault,
  placementRuleFields,
  propRuleProblems,
  propRuleState,
  ruleCycle,
  ruleHiddenProps,
  ruleReaders,
  ruleSources,
  sourceCondition
} from '@shared/prop-rules';
import {
  ruleDefinition,
  rowsFromProperties,
  schemaProblems,
  withOptions,
  withRowRemoved,
  withRowRenamed
} from '../../src/renderer/src/lib/prop-schema';
import { showProps } from './helpers/shown-props';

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

  it('shows a field while any of its show rules holds, and a hide rule that holds wins over them', () => {
    const def = heroDef();
    def.properties.title = {
      ...def.properties.title,
      rules: [
        { effect: 'show', when: { axis: 'layout', equals: 'centered' } },
        { effect: 'show', when: { prop: 'showButton', equals: true } },
        { effect: 'hide', when: { prop: 'side', equals: 'left' } }
      ]
    } as PropSchema;
    const visible = (props: Record<string, unknown>, layout: string) =>
      propRuleState(def, { props, variants: { layout } }).visible('title');
    // Split with the button on: the second show rule holds alone; side right, so no hide.
    expect(visible({ showButton: true, side: 'right' }, 'split')).toBe(true);
    expect(visible({ showButton: false, side: 'right' }, 'split')).toBe(false);
    expect(visible({ showButton: true, side: 'left' }, 'centered')).toBe(false);
  });

  it('requires a field only while a required rule holds and the field shows', () => {
    const def = heroDef();
    expect(propRuleState(def, { props: {}, variants: { layout: 'split' } }).requiredByRule('image')).toBe(true);
    expect(propRuleState(def, { props: {}, variants: { layout: 'centered' } }).requiredByRule('image')).toBe(false);
    // A hide rule that holds leaves it neither shown nor required, whatever its required rule says.
    def.properties.image.rules = [...def.properties.image.rules!, { effect: 'hide', when: { prop: 'showButton', equals: false } }];
    expect(propRuleState(def, { props: { showButton: false }, variants: { layout: 'split' } }).requiredByRule('image')).toBe(false);
  });

  it('gives the first conditional default that holds, chained through another setting’s own default', () => {
    const def = heroDef();
    expect(placementDefault(def, 'side', { props: {}, variants: { layout: 'split' } })).toBe('right');
    expect(placementDefault(def, 'side', { props: {}, variants: {} })).toBe('left');
    // Columns read the side, which the layout's default chose.
    expect(placementDefault(def, 'columns', { props: {}, variants: { layout: 'split' } })).toBe(3);
    // A placement's own side wins over the default its layout would give.
    expect(placementDefault(def, 'columns', { props: { side: 'left' }, variants: { layout: 'split' } })).toBe(1);
    // Of two that hold, the first.
    def.properties.columns.conditionalDefaults = [
      { when: { axis: 'layout', equals: 'split' }, value: 2 },
      { when: { prop: 'side', equals: 'right' }, value: 3 }
    ];
    expect(placementDefault(def, 'columns', { props: {}, variants: { layout: 'split' } })).toBe(2);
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
    // Nor does a hide rule whose condition is bound.
    expect(propRuleState(def, { props: { showButton: { $prop: 'on' } } }).visible('buttonLabel')).toBe(UNKNOWN);
  });

  it('says in the Inspector which default a field shows and when it is required', () => {
    const def = heroDef();
    const fields = placementRuleFields(def, { props: {}, variants: { layout: 'split' } });
    expect(fields.fallback('side')).toBe('right');
    expect(fields.from('side')).toBe('“Layout” is “Split”');
    expect(fields.from('columns')).toBe('“Image side” is “Right”');
    expect(fields.schema('image', def.properties.image).required).toBe(true);
    expect(fields.schema('title', def.properties.title)).toBe(def.properties.title);
    expect(fields.varies('side')).toBe(false);
    expect(
      placementRuleFields(def, { props: {}, variants: { layout: 'centered' } }).schema('image', def.properties.image).required
    ).not.toBe(true);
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
    // Found from the first property in order that reads one of them (Button label reads Show button).
    expect(ruleCycle(def)).toEqual(['showButton', 'columnsOn', 'side', 'showButton']);
    const problem = propRuleProblems(def).find((p) => p.site === 'cycle');
    expect(problem?.message).toBe(
      '“Show button” depends on “Columns on”, which depends on “Image side”, which depends on “Show button”: a property’s rules and defaults can’t depend on each other in a circle.'
    );
  });

  it('refuses conditional defaults on content, a required property a rule hides and rules on a list’s fields', () => {
    expect(
      propRuleProblems(withRule('title', { conditionalDefaults: [{ when: { axis: 'layout', equals: 'split' }, value: 'Hi' }] }))
    ).toEqual([expect.objectContaining({ prop: 'title', message: expect.stringMatching(/only a yes\/no, a choice or a number/) })]);
    expect(propRuleProblems(withRule('image', { required: true }))[0].message).toMatch(/always shown/);
    expect(propRuleProblems(withRule('buttonLabel', { required: true }))[0].message).toMatch(/always shown/);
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

  it('keeps one default for a setting SiteOrigin Studio reads as it builds the site: a feed’s query, a form’s service', () => {
    const feed: Def = {
      properties: {
        posts: { type: 'list', label: 'Posts', feed: 'entries', fields: {}, default: [] },
        compact: { type: 'boolean', label: 'Compact', default: false },
        count: { type: 'number', label: 'Count', default: 3, conditionalDefaults: [{ when: { prop: 'compact', equals: true }, value: 1 }] }
      } as unknown as Record<string, PropSchema>
    };
    expect(propRuleProblems(feed).map((p) => p.message)).toEqual([
      '“Count”: it chooses the entries the feed lists, so its default can’t follow a choice.'
    ]);
    const form = {
      componentId: 'contact.form',
      properties: {
        simple: { type: 'boolean', label: 'Simple', default: false },
        provider: {
          type: 'enum',
          label: 'Service',
          default: 'endpoint',
          options: [
            { value: 'endpoint', label: 'Endpoint' },
            { value: 'web3forms', label: 'Web3Forms' }
          ],
          conditionalDefaults: [{ when: { prop: 'simple', equals: true }, value: 'web3forms' }]
        }
      }
    } as unknown as Def;
    expect(propRuleProblems(form)[0].message).toMatch(/where the form sends visitors’ messages/);
    // The same settings elsewhere are ordinary ones.
    expect(propRuleProblems({ properties: { compact: feed.properties.compact, count: feed.properties.count } })).toEqual([]);
  });

  it('keeps one default for a choice a design passes on as the service its contact form sends with', () => {
    let state = createStarterState('blank', 'Forms', false);
    const owner = { kind: 'page' as const, id: state.site.homePageId };
    const step = (ops: EditOperation[]) => {
      const r = applyOperations(state, ops);
      state = r.state;
      return r.results;
    };
    const section = step([{ type: 'node.insert', owner, parentId: null, componentId: 'layout.section' }])[0].nodeId as string;
    step([{ type: 'node.insert', owner, parentId: section, slot: 'content', componentId: 'contact.form', props: { provider: 'netlify' } }]);
    const band = step([{ type: 'component.createFromNode', owner, nodeId: section, name: 'Contact band' }])[0].definitionId as string;
    const inner = Object.values(state.components[band].tree!.nodes).find(
      (n) => n.kind === 'instance' && n.definitionId === 'foundation.contact.form'
    )!.id;
    const service = {
      type: 'enum',
      label: 'Service',
      default: 'netlify',
      options: [
        { value: 'netlify', label: 'Netlify' },
        { value: 'endpoint', label: 'Endpoint' }
      ]
    };
    step([
      { type: 'component.setPropSchema', definitionId: band, prop: 'service', schema: service },
      {
        type: 'component.setVariant',
        definitionId: band,
        axis: 'tone',
        axisLabel: 'Tone',
        variant: 'plain',
        label: 'Plain',
        makeDefault: true
      },
      { type: 'component.setVariant', definitionId: band, axis: 'tone', variant: 'bold', label: 'Bold' },
      {
        type: 'node.setBinding',
        owner: { kind: 'component', id: band },
        nodeId: inner,
        field: 'prop',
        prop: 'provider',
        binding: { $prop: 'service' }
      }
    ]);
    const follows = { ...service, conditionalDefaults: [{ when: { axis: 'tone', equals: 'bold' }, value: 'endpoint' }] };
    const invalid = (prop: string, schema: Record<string, unknown>) =>
      validateState(applyOperations(state, [{ type: 'component.setPropSchema', definitionId: band, prop, schema }]).state, {
        sectionLinks: false
      })
        .filter((d) => d.code === 'PROP_RULE_INVALID')
        .map((d) => d.message);
    expect(invalid('service', follows)).toEqual([
      'Contact band: “Service” decides where a contact form sends visitors’ messages, so its default can’t follow a choice.'
    ]);
    // Any other setting of a design that places a form may be passed on to it as well, so it keeps one default too.
    expect(invalid('look', { ...follows, label: 'Look' })).toEqual([
      'Contact band: “Look” is a setting of a design that places a contact form, which may decide where it sends visitors’ messages, so its default can’t follow a choice.'
    ]);
    // Code that places a form through a design of its own (one passing nothing on) may send by any of its settings.
    const code = (id: string, name: string, dependencies: string[]) =>
      ({
        id,
        name,
        kind: 'code',
        owner: 'project',
        source: `<script>/* ${name} */</script>`,
        dependencies,
        properties: { desk: { ...follows, label: 'Desk' } },
        variantAxes: { tone: { label: 'Tone', default: 'plain', options: { plain: { label: 'Plain' }, bold: { label: 'Bold' } } } }
      }) as unknown as ComponentDefinition;
    const wrapped = structuredClone(state);
    wrapped.components.cmp_inner = { ...code('cmp_inner', 'Inner code', ['foundation.contact.form']), properties: {} };
    wrapped.components.cmp_office = code('cmp_office', 'Office code', ['cmp_inner']);
    wrapped.components.cmp_clock = code('cmp_clock', 'Clock code', []);
    // And a design placing that code, which may hand a variant or setting on to it.
    const panel = applyOperations(wrapped, [{ type: 'component.create', name: 'Panel' }]);
    const outer = panel.state.components[panel.results[0].definitionId as string];
    outer.tree!.nodes.office = { id: 'office', kind: 'instance', definitionId: 'cmp_office', props: {} } as unknown as GraphNode;
    (outer.tree!.nodes[outer.tree!.rootIds[0]] as { children?: string[] }).children = ['office'];
    outer.variantAxes = structuredClone(code('x', 'x', []).variantAxes);
    outer.properties.mood = { ...follows, label: 'Mood' } as unknown as PropSchema;
    const refused = validateState(panel.state, { sectionLinks: false }).filter((d) => d.code === 'PROP_RULE_INVALID');
    const why = 'is a setting of a design that places a contact form, which may decide where it sends visitors’ messages';
    expect(refused.map((d) => d.message).sort()).toEqual([
      `Office code: “Desk” ${why}, so its default can’t follow a choice.`,
      `Panel: “Mood” ${why}, so its default can’t follow a choice.`
    ]);
    // Whatever a project holds, the site gives such a design its own default: here the band's own service.
    const kept = structuredClone(state);
    kept.components[band].properties.service = {
      ...follows,
      conditionalDefaults: [{ when: { axis: 'tone', equals: 'plain' }, value: 'endpoint' }]
    } as unknown as PropSchema;
    kept.components.cmp_inner = wrapped.components.cmp_inner;
    kept.components.cmp_office = wrapped.components.cmp_office;
    const host = applyOperations(kept, [{ type: 'component.create', name: 'Host' }]);
    const hostDef = host.state.components[host.results[0].definitionId as string];
    hostDef.tree!.nodes.band = { id: 'band', kind: 'instance', definitionId: band, props: {} } as unknown as GraphNode;
    // Code placing the form through code of its own, in the variant whose default would send elsewhere.
    hostDef.tree!.nodes.office = {
      id: 'office',
      kind: 'instance',
      definitionId: 'cmp_office',
      props: {},
      variants: { tone: 'bold' }
    } as unknown as GraphNode;
    (hostDef.tree!.nodes[hostDef.tree!.rootIds[0]] as { children?: string[] }).children = ['band', 'office'];
    const svelte = generateManagedComponent(host.state, hostDef, { instrument: false });
    expect(svelte).toMatch(/service=\{?"netlify"/);
    expect(svelte).toMatch(/desk=\{?"netlify"/);
    expect(svelte).not.toContain('"endpoint"');
    expect(placementDefault(host.state.components[band], 'service', { props: {}, variants: {} })).toBe('endpoint');
  });

  it('starts a new rule on the first source that closes no circle', () => {
    const def: Def = {
      properties: {
        a: { type: 'boolean', label: 'A', default: false, rules: [{ effect: 'hide', when: { prop: 'b', equals: true } }] },
        b: { type: 'boolean', label: 'B', default: false },
        c: { type: 'boolean', label: 'C', default: false }
      } as Record<string, PropSchema>
    };
    const sources = ruleSources(def, 'b');
    expect(sources.map((x) => x.key)).toEqual(['prop:a', 'prop:c']);
    const rule = (src: (typeof sources)[number]) => ({ rules: [{ effect: 'hide' as const, when: { prop: src.name, equals: true } }] });
    expect(openSource(def, 'b', sources, rule)?.key).toBe('prop:c');
    expect(openSource(def, 'b', sources.slice(0, 1), rule)).toBeUndefined();
  });

  it('lists what a condition can test and who reads a property or an option', () => {
    const def = heroDef();
    expect(ruleSources(def, 'columns').map((s) => s.key)).toEqual(['axis:layout', 'prop:showButton', 'prop:side']);
    expect(ruleReaders(def, { prop: 'side' })).toEqual(['columns']);
    expect(ruleReaders(def, { axis: 'layout', option: 'split' })).toEqual(['image', 'side']);
    expect(ruleReaders(def, { axis: 'layout', option: 'centered' })).toEqual([]);
  });

  it('keeps a code schema’s rules on a property renamed as it is edited, through a name another one has', () => {
    let rows = rowsFromProperties(heroDef().properties as Record<string, unknown>);
    const at = rows.findIndex((r) => r.name === 'side');
    const tested = (prop: string) => (rows.find((r) => r.name === prop)!.schema.conditionalDefaults as Array<{ when: unknown }>)[0].when;
    // Typed past "columns", a name another property has: the rules stay on the old name until it is its own again.
    rows = withRowRenamed(rows, at, { ...rows[at], name: 'columns' });
    expect(rows.filter((r) => r.name === 'columns')).toHaveLength(2);
    expect((rows.find((r, i) => i !== at && r.name === 'columns')!.schema.conditionalDefaults as Array<{ when: unknown }>)[0].when).toEqual(
      {
        prop: 'side',
        equals: 'right'
      }
    );
    rows = withRowRenamed(rows, at, { ...rows[at], name: 'imageSide' });
    expect(tested('columns')).toEqual({ prop: 'imageSide', equals: 'right' });
    expect(rows[at].ruleName).toBeUndefined();
    // A rule's own property renamed: a rule naming another property is left alone.
    const image = rows.find((r) => r.name === 'image')!;
    expect((image.schema.rules as Array<{ when: unknown }>)[0].when).toEqual({ axis: 'layout', equals: 'split' });
  });

  it('moves a code schema’s rules with two properties that swap names, and through a blank name', () => {
    let rows = rowsFromProperties({
      a: { type: 'boolean', label: 'A', default: false },
      b: { type: 'boolean', label: 'B', default: false },
      c: { type: 'string', label: 'C', default: '', rules: [{ effect: 'hide', when: { prop: 'a', equals: true } }] }
    });
    const when = () => (rows.find((r) => r.name === 'c')!.schema.rules as Array<{ when: unknown }>)[0].when;
    // A becomes B while B is still B, then B becomes A: the rule reading A's switch follows it to its new name.
    rows = withRowRenamed(rows, 0, { ...rows[0], name: 'b' });
    expect(when()).toEqual({ prop: 'a', equals: true });
    rows = withRowRenamed(rows, 1, { ...rows[1], name: 'a' });
    expect(when()).toEqual({ prop: 'b', equals: true });
    expect(rows.map((r) => r.ruleName)).toEqual([undefined, undefined, undefined]);
    // Cleared and typed anew, the same row keeps its rules.
    rows = withRowRenamed(rows, 0, { ...rows[0], name: '' });
    expect(when()).toEqual({ prop: 'b', equals: true });
    rows = withRowRenamed(rows, 0, { ...rows[0], name: 'z' });
    expect(when()).toEqual({ prop: 'z', equals: true });
    // A row cleared, its name taken by the next and that one's by the third: removing the cleared row lets both move.
    rows = rowsFromProperties({
      a: { type: 'boolean', label: 'A', default: false },
      b: { type: 'boolean', label: 'B', default: false },
      c: { type: 'boolean', label: 'C', default: false },
      d: { type: 'string', label: 'D', default: '', rules: [{ effect: 'hide', when: { prop: 'b', equals: true } }] },
      e: { type: 'boolean', label: 'E', default: false, conditionalDefaults: [{ when: { prop: 'b', equals: true }, value: true }] }
    });
    const follows = () => (rows.find((r) => r.name === 'e')!.schema.conditionalDefaults as Array<{ when: unknown }>)[0].when;
    const reads = () => (rows.find((r) => r.name === 'd')!.schema.rules as Array<{ when: unknown }>)[0].when;
    rows = withRowRenamed(rows, 0, { ...rows[0], name: '' });
    rows = withRowRenamed(rows, 1, { ...rows[1], name: 'a' });
    rows = withRowRenamed(rows, 2, { ...rows[2], name: 'b' });
    expect(reads()).toEqual({ prop: 'b', equals: true });
    // A condition picked meanwhile names each row as the rules call it: C, shown as "b", is still "c" to them.
    const picking = ruleDefinition(rows);
    expect(Object.keys(picking.properties)).toEqual(['a', 'b', 'c', 'd', 'e']);
    const c = ruleSources(picking, 'd').find((x) => x.label === 'C')!;
    const at = rows.findIndex((r) => r.name === 'd');
    rows = rows.map((r, i) =>
      i === at
        ? { ...r, schema: { ...r.schema, rules: [...(r.schema.rules as unknown[]), { effect: 'show', when: sourceCondition(c, true) }] } }
        : r
    );
    rows = withRowRemoved(rows, 0);
    expect((rows.find((r) => r.name === 'd')!.schema.rules as Array<{ when: unknown }>)[1].when).toEqual({ prop: 'b', equals: true });
    expect(rows.map((r) => r.name)).toEqual(['a', 'b', 'd', 'e']);
    expect(reads()).toEqual({ prop: 'a', equals: true });
    expect(follows()).toEqual({ prop: 'a', equals: true });
    expect(rows.map((r) => r.ruleName)).toEqual([undefined, undefined, undefined, undefined]);
  });

  it('keeps a code schema’s conditions on a choice’s option given another value', () => {
    let rows = rowsFromProperties(heroDef().properties as Record<string, unknown>);
    const at = rows.findIndex((r) => r.name === 'side');
    const options = [
      { key: 'o1', label: 'Left', value: 'left', was: 'left' },
      { key: 'o2', label: 'Right', value: 'end', was: 'right' }
    ];
    rows = withRowRenamed(rows, at, withOptions(rows[at], options));
    const columns = rows.find((r) => r.name === 'columns')!;
    expect((columns.schema.conditionalDefaults as Array<{ when: unknown }>)[0].when).toEqual({ prop: 'side', equals: 'end' });
    expect(rows[at].schema.conditionalDefaults).toEqual([{ when: { axis: 'layout', equals: 'split' }, value: 'end' }]);
    expect(rows[at]).not.toHaveProperty('valueRenames');
    // Saving waits on a rule that names what the component lacks, once asked to check rules.
    const broken = rows.map((r) =>
      r.name === 'title' ? { ...r, schema: { ...r.schema, rules: [{ effect: 'show', when: { prop: 'gone', equals: true } }] } } : r
    );
    expect(schemaProblems(broken)).toEqual([]);
    expect(schemaProblems(broken, { variantAxes: LAYOUT_AXIS })).toEqual([
      expect.stringMatching(/"gone", which is not one of the component’s properties/)
    ]);
    expect(schemaProblems(rows, { variantAxes: LAYOUT_AXIS })).toEqual([]);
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
  s = showProps(applyOperations(s, ops).state, defId);
  const put = applyOperations(s, [{ type: 'node.insert', owner: home(s), parentId: null, definitionId: defId }]);
  return { s: put.state, defId, nodeId: put.results[0].nodeId as string };
}

/** The hero with a caption a rule requires while the layout is split. */
function withCaption(s: ProjectState) {
  const defId = Object.keys(s.components).find((id) => s.components[id].name === 'Hero')!;
  const caption = {
    type: 'string',
    label: 'Caption',
    default: '',
    rules: [{ effect: 'required', when: { axis: 'layout', equals: 'split' } }]
  };
  const added = applyOperations(s, [{ type: 'component.setPropSchema', definitionId: defId, prop: 'caption', schema: caption }]).state;
  return { s: showProps(added, defId) };
}

/** The hero with a tone required while Enforce is on, whose default goes to None in the split layout. */
function withTone(s: ProjectState) {
  const defId = Object.keys(s.components).find((id) => s.components[id].name === 'Hero')!;
  const set = (prop: string, schema: Record<string, unknown>): EditOperation => ({
    type: 'component.setPropSchema',
    definitionId: defId,
    prop,
    schema
  });
  return {
    s: showProps(
      applyOperations(s, [
        set('enforce', { type: 'boolean', label: 'Enforce', default: true }),
        set('tone', {
          type: 'enum',
          label: 'Tone',
          default: 'red',
          options: [
            { value: '', label: 'None' },
            { value: 'red', label: 'Red' }
          ],
          rules: [{ effect: 'required', when: { prop: 'enforce', equals: true } }],
          conditionalDefaults: [{ when: { axis: 'layout', equals: 'split' }, value: '' }]
        })
      ]).state,
      defId
    )
  };
}

describe('the engine', () => {
  it('stores rules and conditional defaults as normalized, and drops empty lists', () => {
    const { s, defId } = project();
    const def = s.components[defId];
    expect(def.properties.side.conditionalDefaults).toEqual([{ when: { axis: 'layout', equals: 'split' }, value: 'right' }]);
    expect(def.properties.image.rules).toEqual([
      { effect: 'show', when: { axis: 'layout', equals: 'split' } },
      { effect: 'required', when: { axis: 'layout', equals: 'split' } }
    ]);
    const cleared = applyOperations(s, [
      {
        type: 'component.setPropSchema',
        definitionId: defId,
        prop: 'side',
        schema: { ...def.properties.side, rules: [], conditionalDefaults: [] }
      }
    ]).state;
    expect(cleared.components[defId].properties.side).not.toHaveProperty('conditionalDefaults');
    expect(cleared.components[defId].properties.side).not.toHaveProperty('rules');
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
    ).toThrow(/conditional default 1: must be one of left, right/);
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
    expect(
      refused([
        // What shows it goes first, so only the rules that test it are left.
        { type: 'node.remove', owner: { kind: 'component', id: defId }, nodeId: 'n_showside' },
        { type: 'component.removePropSchema', definitionId: defId, prop: 'side' }
      ])
    ).toContain('PROP_RULE_INVALID');
    expect(refused([{ type: 'component.removeVariant', definitionId: defId, axis: 'layout', variant: 'split' }])).toContain(
      'PROP_RULE_INVALID'
    );
    // The option Columns test for, gone from Image side (whose own default for it goes too).
    const { conditionalDefaults: _gone, ...side } = s.components[defId].properties.side as unknown as Record<string, unknown>;
    const lessSide = { ...side, options: [{ value: 'left', label: 'Left' }] };
    expect(refused([{ type: 'component.setPropSchema', definitionId: defId, prop: 'side', schema: lessSide }])).toContain(
      'PROP_RULE_INVALID'
    );
    // The whole axis, both its options gone.
    expect(
      refused([
        { type: 'component.removeVariant', definitionId: defId, axis: 'layout', variant: 'split' },
        { type: 'component.removeVariant', definitionId: defId, axis: 'layout', variant: 'centered' }
      ])
    ).toContain('PROP_RULE_INVALID');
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
    expect(
      refused([
        { type: 'node.remove', owner: { kind: 'component', id: defId }, nodeId: 'n_showcolumns' },
        { type: 'component.removePropSchema', definitionId: defId, prop: 'columns' }
      ])
    ).not.toContain('PROP_RULE_INVALID');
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
    // Emptying a field while its rule requires it is refused as it is written; filling it, or emptying it while the
    // rule doesn't hold, is not.
    const captioned = withCaption(split);
    const filled = applyOperations(captioned.s, [{ type: 'instance.setProp', owner, nodeId, prop: 'caption', value: 'Hi' }]).state;
    expect(() => applyOperations(filled, [{ type: 'instance.setProp', owner, nodeId, prop: 'caption', value: '' }])).toThrow(
      /required|needs/i
    );
    const centered = applyOperations(filled, [{ type: 'instance.setVariant', owner, nodeId, axis: 'layout', variant: 'centered' }]).state;
    expect(() => applyOperations(centered, [{ type: 'instance.setProp', owner, nodeId, prop: 'caption', value: '' }])).not.toThrow();
  });

  it('refuses a choice that empties a field a rule already required, its default following the choice to nothing', () => {
    const { s, nodeId } = project();
    const owner = home(s);
    const { s: toned } = withTone(s);
    expect(requiredProblems(toned).filter((p) => p.nodeId === nodeId)).toEqual([]);
    const ops: EditOperation[] = [{ type: 'instance.setVariant', owner, nodeId, axis: 'layout', variant: 'split' }];
    const split = applyOperations(toned, ops).state;
    // Split also reveals the empty image, which is reported; the tone it empties is refused.
    const introduced = introducedDiagnostics(saving(toned), saving(split)).filter((d) => d.code === 'PROP_REQUIRED_EMPTY');
    const tone = introduced.filter((d) => /→ Tone /.test(d.message));
    expect(tone.map((d) => d.message)).toEqual([expect.stringMatching(/Tone is required while “Enforce” is on/)]);
    expect(tone.some((d) => madeRequiredBy(toned, split, ops, d))).toBe(false);
    expect(introduced.filter((d) => /→ Image /.test(d.message)).every((d) => madeRequiredBy(toned, split, ops, d))).toBe(true);
    // Switched on with Split already chosen, the requirement is new and the tone already empty: reported, not refused.
    const offFirst = applyOperations(toned, [{ type: 'instance.setProp', owner, nodeId, prop: 'enforce', value: false }, ...ops]).state;
    const enforce: EditOperation[] = [{ type: 'instance.setProp', owner, nodeId, prop: 'enforce', value: true }];
    const on = applyOperations(offFirst, enforce).state;
    const revealed = introducedDiagnostics(saving(offFirst), saving(on)).filter(
      (d) => d.code === 'PROP_REQUIRED_EMPTY' && /→ Tone /.test(d.message)
    );
    expect(revealed).toHaveLength(1);
    expect(revealed.every((d) => madeRequiredBy(offFirst, on, enforce, d))).toBe(true);
  });

  it('checks every default a bound choice may give a required field, and only maybe empty while some are filled', () => {
    const { s, defId } = project();
    const toned = withTone(s);
    const outer = applyOperations(toned.s, [{ type: 'component.create', name: 'Panel' }]);
    const st = outer.state;
    nestBound(st.components[outer.results[0].definitionId as string], defId);
    const found = validateState(st, { sectionLinks: false }).filter((d) => d.code.startsWith('PROP_REQUIRED') && d.nodeId === 'nested');
    // The image (required while Split, which the state may choose) and the tone (Split's default is empty): both maybe.
    expect(found.map((d) => [d.code, d.message.match(/→ (\w+)/)?.[1]])).toEqual([
      ['PROP_REQUIRED_MAYBE_EMPTY', 'Image'],
      ['PROP_REQUIRED_MAYBE_EMPTY', 'Tone']
    ]);
    expect(found.some(blocksSaving)).toBe(false);
  });

  it('reads no empty default a choice that surely holds rules out, and refuses a schema edit emptying a required field', () => {
    const { s, defId } = project();
    const { s: toned } = withTone(s);
    const def = toned.components[defId];
    // Required tone, empty on its own; the split layout may give red, and Enforce (on) surely gives red.
    def.properties.tone = {
      ...def.properties.tone,
      default: '',
      conditionalDefaults: [
        { when: { axis: 'layout', equals: 'split' }, value: 'red' },
        { when: { prop: 'enforce', equals: true }, value: 'red' }
      ]
    } as PropSchema;
    const outer = applyOperations(toned, [{ type: 'component.create', name: 'Panel' }]);
    nestBound(outer.state.components[outer.results[0].definitionId as string], defId);
    const nested = validateState(outer.state, { sectionLinks: false }).filter((d) => d.nodeId === 'nested' && /→ Tone/.test(d.message));
    expect(nested).toEqual([]);
    // A placement showing a branch's red, required: the branch edited to None empties it, which is refused.
    const second = project();
    const { nodeId } = second;
    const { s: red } = withTone(second.s);
    const tone = { ...(red.components[second.defId].properties.tone as unknown as Record<string, unknown>), default: '' };
    const branch = (value: string): EditOperation => ({
      type: 'component.setPropSchema',
      definitionId: second.defId,
      prop: 'tone',
      schema: { ...tone, conditionalDefaults: [{ when: { prop: 'enforce', equals: true }, value }] }
    });
    const before = applyOperations(red, [branch('red')]).state;
    expect(requiredProblems(before).filter((p) => p.nodeId === nodeId && /→ Tone /.test(p.message))).toEqual([]);
    const ops = [branch('')];
    const after = applyOperations(before, ops).state;
    const emptied = introducedDiagnostics(saving(before), saving(after)).filter((d) => /→ Tone /.test(d.message));
    expect(emptied).not.toEqual([]);
    expect(emptied.some((d) => madeRequiredBy(before, after, ops, d))).toBe(false);
  });

  it('refuses a schema edit emptying a required field whose every possible default before was filled, and only then', () => {
    // Red while the bound layout is split (a second split default never wins) and red anyway while enforced; or, in
    // the last case, maybe none while split. Plain then turns on and gives None.
    const cases = [
      { statically: false, split: 'red', refused: true },
      { statically: true, split: 'red', refused: true },
      { statically: false, split: '', refused: false },
      { statically: true, split: '', refused: false }
    ];
    for (const { statically, split, refused } of cases) {
      const { s, defId } = project();
      const outer = applyOperations(s, [{ type: 'component.create', name: 'Panel' }]);
      nestBound(outer.state.components[outer.results[0].definitionId as string], defId);
      const set = (prop: string, schema: Record<string, unknown>): EditOperation => ({
        type: 'component.setPropSchema',
        definitionId: defId,
        prop,
        schema
      });
      const before = showProps(
        applyOperations(outer.state, [
          set('enforce', { type: 'boolean', label: 'Enforce', default: true }),
          set('plain', { type: 'boolean', label: 'Plain', default: false }),
          set('tone', {
            type: 'enum',
            label: 'Tone',
            default: '',
            options: [
              { value: '', label: 'None' },
              { value: 'red', label: 'Red' }
            ],
            rules: [{ effect: 'required', when: { prop: 'enforce', equals: true } }],
            conditionalDefaults: [
              { when: { prop: 'plain', equals: true }, value: '' },
              { when: { axis: 'layout', equals: 'split' }, value: split },
              { when: { axis: 'layout', equals: 'split' }, value: '' },
              { when: { prop: 'enforce', equals: true }, value: 'red' }
            ]
          })
        ]).state,
        defId
      );
      if (statically)
        before.components[defId].properties.tone = {
          ...before.components[defId].properties.tone,
          required: true,
          rules: undefined
        } as PropSchema;
      const nestedTone = (st: ProjectState) =>
        saving(st).filter((d) => d.nodeId === 'nested' && d.code === 'PROP_REQUIRED_EMPTY' && /→ Tone/.test(d.message));
      expect(nestedTone(before)).toEqual([]);
      const ops = [set('plain', { type: 'boolean', label: 'Plain', default: true })];
      const after = applyOperations(before, ops).state;
      const emptied = introducedDiagnostics(saving(before), saving(after)).filter((d) => nestedTone(after).some((n) => n.site === d.site));
      expect(emptied).toHaveLength(1);
      expect(madeRequiredBy(before, after, ops, emptied[0])).toBe(!refused);
    }
  });

  it('says a field a rule requires may be left empty by what the design around it passes in', () => {
    const { s, defId } = project();
    const outer = applyOperations(s, [{ type: 'component.create', name: 'Panel' }]);
    const st = outer.state;
    const panel = st.components[outer.results[0].definitionId as string];
    nestBound(panel, defId);
    panel.properties.pic = { type: 'image', label: 'Pic', default: { assetId: null, alt: '' } } as PropSchema;
    const nested = panel.tree!.nodes.nested as InstanceNode;
    nested.variants = { layout: 'split' };
    nested.props = { image: { $prop: 'pic' } };
    const found = validateState(st, { sectionLinks: false }).filter((d) => d.code.startsWith('PROP_REQUIRED') && d.nodeId === 'nested');
    expect(found.map((d) => [d.code, d.severity])).toEqual([['PROP_REQUIRED_MAYBE_EMPTY', 'warning']]);
    expect(found[0].message).toMatch(/takes “Pic”.* while “Layout” is “Split”/);
  });

  it('refuses a required property’s conditional default that leaves it empty, and survives a damaged rule', () => {
    const { s, defId } = project();
    const { s: toned } = withTone(s);
    const def = toned.components[defId];
    def.properties.tone = { ...def.properties.tone, required: true, rules: undefined } as PropSchema;
    const found = validateState(toned, { sectionLinks: false }).filter((d) => d.code === 'PROP_REQUIRED_EMPTY');
    expect(found.map((d) => d.message)).toEqual(expect.arrayContaining([expect.stringMatching(/Tone \(conditional default 1\)/)]));
    // A rule that is no rule (a damaged file) is said, never a crash.
    const damaged = structuredClone(s);
    damaged.components[defId].properties.image.rules = [null, ...damaged.components[defId].properties.image.rules!] as never;
    expect(() => requiredProblems(damaged)).not.toThrow();
    expect(validateState(damaged, { sectionLinks: false }).map((d) => d.code)).toContain('PROP_RULE_INVALID');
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
    expect(found.some(blocksSaving)).toBe(false);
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
    // Reset, it follows its choices again.
    const reset = applyOperations(own, [{ type: 'instance.resetProp', owner, nodeId, prop: 'side' }]).state;
    expect(generateProject(reset, { instrument: false }).get('src/routes/+page.svelte')!).toMatch(/side=\{"right"\}/);
  });

  it('decides the default as the page runs where the axis is bound to the design’s UI state', () => {
    const { s, defId } = project();
    const outer = applyOperations(s, [{ type: 'component.create', name: 'Panel' }]);
    const panelId = outer.results[0].definitionId as string;
    const st = outer.state;
    const panel = st.components[panelId];
    nestBound(panel, defId);
    const svelte = generateManagedComponent(st, panel, { instrument: false });
    // Side follows the bound layout; columns follow side in turn, each as the page runs.
    // oxlint-disable-next-line typescript/no-implied-eval -- runs the generated code under test
    const run = (prop: string, mode: string) => new Function('so_state_mode', `return ${attribute(svelte, prop)};`)(mode);
    expect([run('side', 'split'), run('side', 'centered'), run('side', 'gone')]).toEqual(['right', 'left', 'left']);
    expect([run('columns', 'split'), run('columns', 'centered')]).toEqual([3, 1]);
    expect(() => compile(svelte, { generate: 'client' })).not.toThrow();
    expect(placementDefault(st.components[defId], 'columns', { props: {}, variants: { layout: { $state: 'mode' } } })).toBe(1);
  });

  it('works out a long chain of defaults that follow each other once each, never doubling as it goes', () => {
    const { s, defId } = project();
    const outer = applyOperations(s, [{ type: 'component.create', name: 'Panel' }]);
    const st = outer.state;
    const panel = st.components[outer.results[0].definitionId as string];
    nestBound(panel, defId);
    const def = st.components[defId];
    // f0 follows the bound layout; each next flag is the opposite of the one before, by two defaults reading it.
    const DEPTH = 16;
    def.properties.f0 = {
      type: 'boolean',
      label: 'F0',
      default: false,
      conditionalDefaults: [{ when: { axis: 'layout', equals: 'split' }, value: true }]
    } as PropSchema;
    for (let i = 1; i <= DEPTH; i++)
      def.properties[`f${i}`] = {
        type: 'boolean',
        label: `F${i}`,
        default: false,
        conditionalDefaults: [
          { when: { prop: `f${i - 1}`, equals: true }, value: false },
          { when: { prop: `f${i - 1}`, equals: false }, value: true }
        ]
      } as PropSchema;
    expect(propRuleProblems(def)).toEqual([]);
    const svelte = generateManagedComponent(st, panel, { instrument: false });
    const last = attribute(svelte, `f${DEPTH}`);
    expect(last.length).toBeLessThan(20_000);
    // oxlint-disable-next-line typescript/no-implied-eval -- runs the generated code under test
    const run = (mode: string) => new Function('so_state_mode', `return ${last};`)(mode);
    // An even number of flips after f0: the same as f0.
    expect([run('split'), run('centered')]).toEqual([true, false]);
    expect(() => compile(svelte, { generate: 'client' })).not.toThrow();
  });

  it('names its locals apart from any property the expression reads', () => {
    const { s, defId } = project();
    const outer = applyOperations(s, [{ type: 'component.create', name: 'Panel' }]);
    const st = outer.state;
    const panel = st.components[outer.results[0].definitionId as string];
    nestBound(panel, defId);
    // The panel's own property is called what a local would be, and passed in as the hero's side.
    panel.properties.so_default_0 = {
      type: 'enum',
      label: 'Side',
      default: 'right',
      options: [
        { value: 'left', label: 'Left' },
        { value: 'right', label: 'Right' }
      ]
    } as PropSchema;
    const def = st.components[defId];
    def.properties.flag = {
      type: 'boolean',
      label: 'Flag',
      default: false,
      conditionalDefaults: [{ when: { axis: 'layout', equals: 'split' }, value: true }]
    } as PropSchema;
    def.properties.side = { ...def.properties.side, conditionalDefaults: undefined, rules: undefined } as PropSchema;
    def.properties.columns = {
      type: 'number',
      label: 'Columns',
      default: 1,
      conditionalDefaults: [
        { when: { prop: 'flag', equals: true }, value: 2 },
        { when: { prop: 'side', equals: 'right' }, value: 3 }
      ]
    } as PropSchema;
    (panel.tree!.nodes.nested as InstanceNode).props = { side: { $prop: 'so_default_0' } };
    const svelte = generateManagedComponent(st, panel, { instrument: false });
    const columns = attribute(svelte, 'columns');
    expect(columns).toMatch(/const so_default_+\d+ = /);
    expect(columns).not.toMatch(/const so_default_0 = /);
    // oxlint-disable-next-line typescript/no-implied-eval -- runs the generated code under test
    const run = (mode: string, side: string) => new Function('so_state_mode', 'so_default_0', `return ${columns};`)(mode, side);
    expect([run('split', 'left'), run('centered', 'right'), run('centered', 'left')]).toEqual([2, 3, 1]);
    expect(() => compile(svelte, { generate: 'client' })).not.toThrow();
  });
});

/** The expression a generated placement passes for `prop`, read from between its braces. */
function attribute(svelte: string, prop: string): string {
  const start = svelte.indexOf(`\t${prop}={`);
  expect(start).toBeGreaterThan(-1);
  let depth = 0;
  for (let i = start + prop.length + 3; i < svelte.length; i++) {
    if (svelte[i] === '{') depth++;
    else if (svelte[i] === '}' && depth-- === 0) return svelte.slice(start + prop.length + 3, i);
  }
  throw new Error(`no end to ${prop}`);
}

describe('readers of a placement’s settings', () => {
  it('shows a page’s breadcrumb where its switch’s default follows a choice to on, or one the page makes as it runs', () => {
    const intro = {
      id: 'p.intro',
      kind: 'code',
      name: 'Intro',
      source: "const trail = getContext('siteorigin:breadcrumb');",
      variantAxes: structuredClone(LAYOUT_AXIS),
      properties: {
        showBreadcrumbs: {
          type: 'boolean',
          label: 'Show breadcrumbs',
          default: false,
          conditionalDefaults: [{ when: { axis: 'layout', equals: 'split' }, value: true }]
        }
      }
    } as unknown as ComponentDefinition;
    const s = { components: { [intro.id]: intro } } as unknown as ProjectState;
    const tree = (variants: InstanceNode['variants']) => ({
      rootIds: ['i'],
      nodes: { i: { id: 'i', kind: 'instance', definitionId: intro.id, props: {}, variants } }
    });
    expect(treeShowsBreadcrumb(s, tree({ layout: 'centered' }) as never)).toBe(false);
    expect(treeShowsBreadcrumb(s, tree({ layout: 'split' }) as never)).toBe(true);
    expect(treeShowsBreadcrumb(s, tree({ layout: { $prop: 'mode' } }) as never)).toBe(true);
  });
});
