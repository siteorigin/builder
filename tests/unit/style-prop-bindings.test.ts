/**
 * A managed design's element styles following the component's site style properties (#1801): `node.setStyle` with
 * `{ "$prop": name }` on the design's own elements, each placement's chosen token painting them in the generated site.
 */
import { afterAll, describe, expect, it } from 'vitest';
import { compile } from 'svelte/compiler';
import type { ElementNode, InstanceNode, ProjectState, StyleValue, TextNode } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { validateOperation } from '@shared/ops';
import { stylePropVar } from '@shared/styles';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { validateState } from '@pipeline/validate';
import { componentReusabilityDiagnostics } from '@engine/reusability';
import { generateManagedComponent, generateProject, generateStandaloneComponent } from '@generator/index';
import { effectiveTokens } from '@engine/effective-tokens';
import { nodeClass } from '@shared/component-names';
import { defFile } from '@shared/component-paths';
import { newStyleProperty, propertyUses } from '../../src/renderer/src/lib/component-contract';
import { removeRendered, serverHtml } from './generated-site';

afterAll(removeRendered);

const fresh = () => createStarterState('blank', 'Expo', false);
const home = (s: ProjectState) => ({ kind: 'page' as const, id: s.site.homePageId });
const errors = (s: ProjectState) => validateState(s).filter((d) => d.severity === 'error');

/**
 * A badge design: a container (the root) holding a heading and a button, with an accent color property (default
 * color.brand), a gap property and a tone axis whose "loud" option paints the button on hover.
 */
function badge(s = fresh()) {
  const created = applyOperations(s, [{ type: 'component.create', name: 'Badge' }]);
  const defId = created.results[0].definitionId as string;
  const root = created.results[0].rootNodeId as string;
  const owner = { kind: 'component' as const, id: defId };
  const r = applyOperations(created.state, [
    {
      type: 'component.setPropSchema',
      definitionId: defId,
      prop: 'accent',
      schema: { type: 'token', label: 'Accent color', tokenGroup: 'color', default: 'color.brand' }
    },
    {
      type: 'component.setPropSchema',
      definitionId: defId,
      prop: 'gap',
      schema: { type: 'token', label: 'Gap', tokenGroup: 'space', default: 'space.md' }
    },
    { type: 'component.setPropSchema', definitionId: defId, prop: 'title', schema: { type: 'string', label: 'Title', default: 'Hello' } },
    { type: 'node.insert', owner, parentId: root, primitive: 'heading', text: 'Hello' },
    { type: 'node.insert', owner, parentId: root, primitive: 'button', text: 'Go' },
    { type: 'component.setVariant', definitionId: defId, axis: 'tone', variant: 'loud', label: 'Loud' }
  ] as EditOperation[]);
  const tree = r.state.components[defId].tree!;
  const [heading, button] = (tree.nodes[root] as ElementNode).children;
  return { s: r.state, defId, owner, root, heading, button };
}

const style = (
  owner: { kind: 'component'; id: string } | { kind: 'page'; id: string },
  nodeId: string,
  property: string,
  value: StyleValue | null,
  extra: Record<string, unknown> = {}
) => ({ type: 'node.setStyle', owner, nodeId, scope: 'base', property, value, ...extra }) as EditOperation;

describe('managed design styles that follow site style properties (#1801)', () => {
  it('stores a binding on a design element, own and option rules alike, with no validation error', () => {
    const { s, defId, owner, root, heading, button } = badge();
    expect(
      validateOperation({ type: 'node.setStyle', owner, nodeId: heading, scope: 'base', property: 'color', value: { $prop: 'accent' } }).ok
    ).toBe(true);
    const r = applyOperations(s, [
      style(owner, heading, 'color', { $prop: 'accent' }),
      style(owner, root, 'gap', { $prop: 'gap' }),
      style(owner, button, 'background', { $prop: 'accent' }, { state: 'hover', variant: 'loud', axis: 'tone' }),
      style(owner, heading, 'background', { $prop: 'accent' }, { scope: 'phone', state: 'focus' })
    ]);
    const def = r.state.components[defId];
    expect(def.tree!.nodes[heading]).toMatchObject({
      styles: { base: { color: { $prop: 'accent' } }, 'phone:focus': { background: { $prop: 'accent' } } }
    });
    expect(Object.keys(def.tree!.nodes[heading].styles!).sort()).toEqual(['base', 'phone:focus']);
    expect(def.tree!.nodes[root]).toMatchObject({ styles: { base: { gap: { $prop: 'gap' } } } });
    expect(def.variantAxes!.tone.options.loud.styles![button]).toEqual({ 'base:hover': { background: { $prop: 'accent' } } });
    expect(errors(r.state)).toEqual([]);
  });

  it('refuses a binding the property cannot fill, or on anything but a design element', () => {
    const { s, defId, owner, root, heading } = badge();
    const placed = applyOperations(s, [{ type: 'node.insert', owner: home(s), definitionId: defId }]);
    const instanceId = placed.results[0].nodeId as string;
    const refuse = (op: EditOperation, message: RegExp) => expect(() => applyOperations(placed.state, [op])).toThrow(message);
    refuse(style(owner, heading, 'color', { $prop: 'gap' }), /Text color takes a color style, and "Gap" picks a space style/);
    refuse(style(owner, heading, 'color', { $prop: 'title' }), /can only follow a site style property, and "Title" is a string property/);
    refuse(style(owner, heading, 'color', { $prop: 'missing' }), /has no property "missing"/);
    refuse(style(owner, heading, 'textStyle', { $prop: 'accent' }), /takes no site style/);
    refuse(style(home(placed.state), instanceId, 'background', { $prop: 'accent' }), /Only an element of a managed component's design/);
    refuse(
      style(home(placed.state), instanceId, 'background', { $prop: 'accent' }, { partId: 'root' }),
      /Only an element of a managed component's design/
    );
    // A component placed inside the design is another component's element, styled by its own rules.
    const inner = applyOperations(placed.state, [{ type: 'component.create', name: 'Inner' }]);
    const nested = applyOperations(inner.state, [
      { type: 'node.insert', owner, parentId: root, definitionId: inner.results[0].definitionId as string }
    ]);
    expect(() =>
      applyOperations(nested.state, [style(owner, nested.results[0].nodeId as string, 'background', { $prop: 'accent' })])
    ).toThrow(/not a nested component/);
    // A mixed object is neither a token link nor a binding.
    expect(
      validateOperation({
        type: 'node.setStyle',
        owner,
        nodeId: heading,
        scope: 'base',
        property: 'color',
        value: { $prop: 'accent', token: 'color.brand' }
      }).ok
    ).toBe(false);
  });

  it('keeps padding from following a page width: a container property can pick any', () => {
    const { s, defId, owner, root } = badge();
    const r = applyOperations(s, [
      {
        type: 'component.setPropSchema',
        definitionId: defId,
        prop: 'width',
        schema: { type: 'token', label: 'Width', tokenGroup: 'container', default: 'container.gutter' }
      }
    ]);
    expect(() => applyOperations(r.state, [style(owner, root, 'paddingInline', { $prop: 'width' })])).toThrow(
      /Side padding takes only container\.gutter/
    );
    for (const side of ['paddingInlineStart', 'paddingInlineEnd'])
      expect(() => applyOperations(r.state, [style(owner, root, side, { $prop: 'width' })])).toThrow(/takes only container\.gutter/);
    expect(
      applyOperations(r.state, [style(owner, root, 'maxWidth', { $prop: 'width' })]).state.components[defId].tree!.nodes[root]
    ).toMatchObject({ styles: { base: { maxWidth: { $prop: 'width' } } } });
  });

  it('refuses removing or retyping a property a style follows, and still takes a new default or label', () => {
    const { s, defId, owner, heading } = badge();
    const bound = applyOperations(s, [style(owner, heading, 'color', { $prop: 'accent' }, { variant: 'loud', axis: 'tone' })]).state;
    expect(() => applyOperations(bound, [{ type: 'component.removePropSchema', definitionId: defId, prop: 'accent' }])).toThrow(
      /"accent" still paints the text color of .* in its loud look/
    );
    expect(() =>
      applyOperations(bound, [
        {
          type: 'component.setPropSchema',
          definitionId: defId,
          prop: 'accent',
          schema: { type: 'token', label: 'Accent color', tokenGroup: 'space', default: 'space.md' }
        }
      ])
    ).toThrow(
      /"accent" cannot change this way: the text color of .* follows it\. Text color takes a color style, and "Accent color" picks a space style/
    );
    expect(() =>
      applyOperations(bound, [
        {
          type: 'component.setPropSchema',
          definitionId: defId,
          prop: 'accent',
          schema: { type: 'string', label: 'Accent color', default: '' }
        }
      ])
    ).toThrow(/cannot change this way/);
    const changed = applyOperations(bound, [
      {
        type: 'component.setPropSchema',
        definitionId: defId,
        prop: 'accent',
        schema: { type: 'token', label: 'Highlight', tokenGroup: 'color', default: 'color.accent' }
      }
    ]).state;
    expect(changed.components[defId].properties.accent).toMatchObject({ label: 'Highlight', default: { token: 'color.accent' } });
    // Studio counts the style as a use, so it never offers to remove the property.
    expect(propertyUses(changed.components[defId], 'accent').join(' ')).toMatch(/text color/);
    expect(propertyUses(changed.components[defId], 'gap')).toEqual([]);
    // A style of the design itself, with no option, holds it just the same.
    const own = applyOperations(s, [style(owner, heading, 'color', { $prop: 'accent' })]).state;
    expect(() => applyOperations(own, [{ type: 'component.removePropSchema', definitionId: defId, prop: 'accent' }])).toThrow(
      /"accent" still paints the text color of [^,]*\. Give/
    );
    expect(propertyUses(own.components[defId], 'accent').join(' ')).toMatch(/text color/);
  });

  it('builds a design whose styles follow its properties in one component.upsert, and refuses one that cannot', () => {
    const s = fresh();
    const upsert = (title: Record<string, unknown>) =>
      ({
        type: 'component.upsert',
        name: 'Callout',
        properties: {
          accent: { type: 'token', label: 'Accent', tokenGroup: 'color', default: 'color.accent' },
          heading: { type: 'string', label: 'Heading', default: 'Hi' }
        },
        nodes: [
          { kind: 'element', id: 'root', tag: 'div', children: ['title'], styles: { 'base:hover': { background: { $prop: 'accent' } } } },
          { kind: 'text', id: 'title', tag: 'h2', text: { $prop: 'heading' }, styles: title }
        ],
        variantAxes: {
          tone: {
            label: 'Tone',
            options: {
              plain: { label: 'Plain' },
              loud: { label: 'Loud', styles: { title: { 'base:hover': { background: { $prop: 'accent' } } } } }
            }
          }
        }
      }) as EditOperation;
    const r = applyOperations(s, [upsert({ color: { $prop: 'accent' } })]);
    const def = r.state.components[r.results[0].definitionId as string];
    expect(def.tree!.nodes.title).toMatchObject({ styles: { base: { color: { $prop: 'accent' } } } });
    expect(def.tree!.nodes.root).toMatchObject({ styles: { 'base:hover': { background: { $prop: 'accent' } } } });
    expect(def.variantAxes!.tone.options.loud.styles).toEqual({ title: { 'base:hover': { background: { $prop: 'accent' } } } });
    expect(errors(r.state)).toEqual([]);
    expect(() => applyOperations(s, [upsert({ color: { $prop: 'heading' } })])).toThrow(
      /"title": Text color can only follow a site style property, and "Heading" is a string property/
    );
  });

  it('detaches a placement into elements linked to the token that placement chose', () => {
    const { s, defId, owner, root, heading } = badge();
    const styled = applyOperations(s, [
      style(owner, heading, 'color', { $prop: 'accent' }),
      style(owner, root, 'gap', { $prop: 'gap' })
    ]).state;
    const placed = applyOperations(styled, [
      { type: 'node.insert', owner: home(styled), definitionId: defId, props: { accent: { token: 'color.accent' } } }
    ]);
    const r = applyOperations(placed.state, [
      { type: 'component.detachInstance', owner: home(placed.state), nodeId: placed.results[0].nodeId as string }
    ]);
    const page = r.state.pages[r.state.site.homePageId];
    const top = page.nodes[r.results[0].nodeId as string] as ElementNode;
    // A property left at its default links its default token.
    expect(top.styles?.base?.gap).toEqual({ token: 'space.md' });
    const title = top.children.map((id) => page.nodes[id]).find((n) => n.kind === 'text') as TextNode;
    expect(title.styles?.base?.color).toEqual({ token: 'color.accent' });
    expect(JSON.stringify(page)).not.toContain('$prop');
    expect(errors(r.state)).toEqual([]);
  });

  it('carries a style binding into a component made from part of the design, through a property of its own', () => {
    const { s, defId, owner, heading } = badge();
    const styled = applyOperations(s, [style(owner, heading, 'color', { $prop: 'accent' })]).state;
    const r = applyOperations(styled, [{ type: 'component.createFromNode', owner, nodeId: heading, name: 'Title' }]);
    const made = r.state.components[r.results[0].definitionId as string];
    const name = Object.keys(made.properties).find((k) => made.properties[k].type === 'token')!;
    expect(made.properties[name]).toMatchObject({ type: 'token', tokenGroup: 'color', default: { token: 'color.brand' } });
    expect(made.tree!.nodes[made.tree!.rootIds[0]]).toMatchObject({ styles: { base: { color: { $prop: name } } } });
    // The placement in the old design passes the old property straight through.
    expect((r.state.components[defId].tree!.nodes[r.results[0].nodeId as string] as InstanceNode).props[name]).toEqual({ $prop: 'accent' });
    expect(errors(r.state)).toEqual([]);
    // An option's rule on the selection itself would land on the placement that takes its place, which cannot follow one.
    const looked = applyOperations(s, [style(owner, heading, 'color', { $prop: 'accent' }, { variant: 'loud', axis: 'tone' })]).state;
    expect(() => applyOperations(looked, [{ type: 'component.createFromNode', owner, nodeId: heading, name: 'Title' }])).toThrow(
      /variant makes the selection's styles follow a component property/
    );
  });

  it('reports a binding outside a design, or to a property that no longer fits, when a project is loaded', () => {
    const made = badge();
    const pageId = made.s.site.homePageId;
    const inserted = applyOperations(made.s, [{ type: 'node.insert', owner: home(made.s), primitive: 'container' }]);
    const broken = structuredClone(inserted.state);
    const def = broken.components[made.defId];
    (def.tree!.nodes[made.heading] as TextNode).styles = { base: { color: { $prop: 'gap' } } };
    (broken.pages[pageId].nodes[inserted.results[0].nodeId as string] as ElementNode).styles = { base: { color: { $prop: 'accent' } } };
    def.variantAxes!.tone.options.loud.styles = { [made.button]: { base: { background: { $prop: 'title' } } } };
    const found = errors(broken);
    expect(found).toContainEqual(
      expect.objectContaining({ code: 'BINDING_INVALID', nodeId: made.button, site: `${made.button}|variant:tone:loud|base|background` })
    );
    expect(found).toContainEqual(
      expect.objectContaining({ code: 'BINDING_INVALID', owner: { kind: 'component', id: made.defId }, nodeId: made.heading })
    );
    expect(found).toContainEqual(expect.objectContaining({ code: 'BINDING_SCOPE', owner: { kind: 'page', id: pageId } }));
    // Neither writes a declaration.
    const css = generateProject(broken).get('src/lib/siteorigin/styles/components.css')!;
    expect(css).not.toContain('--_so-prop');
  });

  it('makes a new site style property from a style, carrying over the site style it shows, in one change with the binding', () => {
    const { s, defId, owner, root, heading } = badge();
    const def = s.components[defId];
    const plan = newStyleProperty(s, def, def.tree!.nodes[heading], 'color', { token: 'color.accent' })!;
    const r = applyOperations(s, [plan.operation, style(owner, heading, 'color', { $prop: plan.prop })]);
    const made = r.state.components[defId];
    expect(made.properties[plan.prop]).toMatchObject({ type: 'token', tokenGroup: 'color', default: { token: 'color.accent' } });
    expect(made.properties[plan.prop].label).toMatch(/text color$/);
    expect(made.tree!.nodes[heading]).toMatchObject({ styles: { base: { color: { $prop: plan.prop } } } });
    // A style that takes several groups keeps the one it shows.
    expect(newStyleProperty(s, def, def.tree!.nodes[root], 'maxWidth', { token: 'space.md' })!.operation).toMatchObject({
      schema: { type: 'token', tokenGroup: 'space', default: 'space.md' }
    });
    // Nothing a property could carry over unchanged: a see-through color, a page gutter as padding, a value of its own, a text style.
    expect(newStyleProperty(s, def, def.tree!.nodes[heading], 'color', { token: 'color.accent', alpha: 0.5 })).toBeNull();
    expect(newStyleProperty(s, def, def.tree!.nodes[root], 'paddingInline', { token: 'container.gutter' })).toBeNull();
    expect(newStyleProperty(s, def, def.tree!.nodes[heading], 'color', '#ff0000')).toBeNull();
    expect(newStyleProperty(s, def, def.tree!.nodes[heading], 'textStyle', { token: 'text.h2' })).toBeNull();
  });

  it('keeps an option rule following a property renamed when the design is converted to code', () => {
    const { s, defId, heading } = badge();
    const renamed = structuredClone(s);
    const def = renamed.components[defId];
    // A property named as a code component's own class prop (a design from an older pack can have one) moves aside.
    def.properties = { ...def.properties, class: def.properties.accent };
    delete def.properties.accent;
    def.variantAxes!.tone.options.loud.styles = { [heading]: { base: { color: { $prop: 'class' } } } };
    const placed = applyOperations(renamed, [{ type: 'node.insert', owner: home(renamed), definitionId: defId }]);
    const r = applyOperations(placed.state, [
      { type: 'component.convertToCode', owner: home(placed.state), nodeId: placed.results[0].nodeId as string }
    ]);
    const code = Object.values(r.state.components).find((d) => d.kind === 'code' && d.name.startsWith('Badge'))!;
    expect(code.source).toContain(`var(${stylePropVar('classValue')})`);
    expect(code.source).toMatch(new RegExp(`${stylePropVar('classValue')}: \\{`));
    expect(code.source).not.toMatch(/--_so-prop-class(?!Value)/);
  });

  it("counts a background that follows a property as the element's own surface, as a site style is", () => {
    const { s, defId, owner, heading } = badge();
    const padded = applyOperations(s, [style(owner, heading, 'paddingInline', '24px')]).state;
    const flagged = (state: ProjectState) =>
      componentReusabilityDiagnostics(state.components[defId], effectiveTokens(state))
        .filter((d) => d.nodeId === heading)
        .map((d) => JSON.parse(d.site!)[4]);
    expect(flagged(padded)).toContain('paddingInline');
    // A badge's own padding is its shape, whichever placement chooses its color.
    expect(flagged(applyOperations(padded, [style(owner, heading, 'background', { $prop: 'accent' })]).state)).not.toContain(
      'paddingInline'
    );
  });

  it('paints each placement with its own choice: the rule reads a variable each bound element sets from the property', async () => {
    const { s, defId, owner, root, heading, button } = badge();
    const styled = applyOperations(s, [
      style(owner, heading, 'color', { $prop: 'accent' }),
      style(owner, button, 'background', { $prop: 'accent' }, { state: 'hover', variant: 'loud', axis: 'tone' }),
      // One element following two properties carries both.
      style(owner, root, 'background', { $prop: 'accent' }),
      style(owner, root, 'gap', { $prop: 'gap' }),
      // A button with nowhere to go shows visitors nothing.
      { type: 'node.setContent', owner, nodeId: button, field: 'link', value: { type: 'url', target: 'https://example.com/' } }
    ]).state;
    const r = applyOperations(styled, [
      { type: 'node.insert', owner: home(styled), definitionId: defId },
      { type: 'node.insert', owner: home(styled), definitionId: defId, props: { accent: { token: 'color.accent' } } }
    ]);
    const def = r.state.components[defId];
    const files = generateProject(r.state);
    const css = files.get('src/lib/siteorigin/styles/components.css')!;
    const accent = stylePropVar('accent');
    expect(css).toMatch(new RegExp(`\\.${nodeClass(def, heading)} \\{[^}]*color: var\\(${accent}\\)`));
    expect(css).toMatch(new RegExp(`\\.${nodeClass(def, root)} \\{[^}]*gap: var\\(${stylePropVar('gap')}\\)`));
    // A button paints its background through its hover-aware variable.
    expect(css).toMatch(new RegExp(`--tone-loud\\.${nodeClass(def, button)}:where\\(:hover\\) \\{[^}]*--so-btn-bg: var\\(${accent}\\)`));
    // Each bound element sets the variable from the placement's own choice, an option's rules included.
    const html = await serverHtml(files, 'style-prop-bindings-');
    expect(html).toContain(`${accent}: var(--so-color-brand)`);
    expect(html).toContain(`${accent}: var(--so-color-accent)`);
    const gap = stylePropVar('gap');
    expect(html).toContain(`style="${accent}: var(--so-color-brand); ${gap}: var(--so-space-md)"`);
    expect(html).toContain(`style="${accent}: var(--so-color-accent); ${gap}: var(--so-space-md)"`);
    const carriers = [
      ...html.matchAll(new RegExp(`class="[^"]*\\b(so-[\\w-]+)\\b[^"]*"[^>]*style="${accent}: var\\(--so-color-(brand|accent)\\)"`, 'g'))
    ].map((m) => m[2]);
    expect(carriers.filter((c) => c === 'brand')).toHaveLength(2);
    expect(carriers.filter((c) => c === 'accent')).toHaveLength(2);
    // The design compiles for the server and the browser, in the site and in the editor, and as converted code.
    for (const instrument of [false, true])
      for (const generate of ['server', 'client'] as const)
        compile(generateManagedComponent(r.state, def, { instrument }), { filename: defFile(def), generate, runes: true });
    const standalone = generateStandaloneComponent(r.state, { ...def, kind: 'code' });
    expect(standalone).toContain(`${accent}: {accent}`);
    expect(standalone).toMatch(new RegExp(`color: var\\(${accent}\\)`));
  });
});
