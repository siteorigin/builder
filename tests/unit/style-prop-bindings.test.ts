/**
 * A managed design's element styles following the component's site style properties (#1801): `node.setStyle` with
 * `{ "$prop": name }` on the design's own elements, each placement's chosen token painting them in the generated site.
 */
import { afterAll, describe, expect, it } from 'vitest';
import { compile } from 'svelte/compiler';
import type { ElementNode, ProjectState, StyleValue } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { validateOperation } from '@shared/ops';
import { stylePropVar } from '@shared/styles';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@engine/apply';
import { validateState } from '@engine/validate';
import { defFile, generateManagedComponent, generateProject, generateStandaloneComponent, nodeClass } from '@generator/index';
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
    { type: 'component.setPropSchema', definitionId: defId, prop: 'accent', schema: { type: 'token', label: 'Accent color', tokenGroup: 'color', default: 'color.brand' } },
    { type: 'component.setPropSchema', definitionId: defId, prop: 'gap', schema: { type: 'token', label: 'Gap', tokenGroup: 'space', default: 'space.md' } },
    { type: 'component.setPropSchema', definitionId: defId, prop: 'title', schema: { type: 'string', label: 'Title', default: 'Hello' } },
    { type: 'node.insert', owner, parentId: root, primitive: 'heading', text: 'Hello' },
    { type: 'node.insert', owner, parentId: root, primitive: 'button', text: 'Go' },
    { type: 'component.setVariant', definitionId: defId, axis: 'tone', variant: 'loud', label: 'Loud' }
  ] as EditOperation[]);
  const tree = r.state.components[defId].tree!;
  const [heading, button] = (tree.nodes[root] as ElementNode).children;
  return { s: r.state, defId, owner, root, heading, button };
}

const style = (owner: { kind: 'component'; id: string } | { kind: 'page'; id: string }, nodeId: string, property: string, value: StyleValue | null, extra: Record<string, unknown> = {}) =>
  ({ type: 'node.setStyle', owner, nodeId, scope: 'base', property, value, ...extra }) as EditOperation;

describe('managed design styles that follow site style properties (#1801)', () => {
  it('stores a binding on a design element, own and option rules alike, with no validation error', () => {
    const { s, defId, owner, root, heading, button } = badge();
    expect(validateOperation({ type: 'node.setStyle', owner, nodeId: heading, scope: 'base', property: 'color', value: { $prop: 'accent' } }).ok).toBe(true);
    const r = applyOperations(s, [
      style(owner, heading, 'color', { $prop: 'accent' }),
      style(owner, root, 'gap', { $prop: 'gap' }),
      style(owner, button, 'background', { $prop: 'accent' }, { state: 'hover', variant: 'loud', axis: 'tone' })
    ]);
    const def = r.state.components[defId];
    expect(def.tree!.nodes[heading]).toMatchObject({ styles: { base: { color: { $prop: 'accent' } } } });
    expect(def.tree!.nodes[root]).toMatchObject({ styles: { base: { gap: { $prop: 'gap' } } } });
    expect(def.variantAxes!.tone.options.loud.styles![button]).toEqual({ 'base:hover': { background: { $prop: 'accent' } } });
    expect(errors(r.state)).toEqual([]);
  });

  it('refuses a binding the property cannot fill, or on anything but a design element', () => {
    const { s, defId, owner, heading } = badge();
    const placed = applyOperations(s, [{ type: 'node.insert', owner: home(s), definitionId: defId }]);
    const instanceId = placed.results[0].nodeId as string;
    const refuse = (op: EditOperation, message: RegExp) => expect(() => applyOperations(placed.state, [op])).toThrow(message);
    refuse(style(owner, heading, 'color', { $prop: 'gap' }), /Text color takes a color style, and "Gap" picks a space style/);
    refuse(style(owner, heading, 'color', { $prop: 'title' }), /can only follow a site style property, and "Title" is a string property/);
    refuse(style(owner, heading, 'color', { $prop: 'missing' }), /has no property "missing"/);
    refuse(style(owner, heading, 'textStyle', { $prop: 'accent' }), /takes no site style/);
    refuse(style(home(placed.state), instanceId, 'background', { $prop: 'accent' }), /Only an element of a managed component's design/);
    refuse(style(home(placed.state), instanceId, 'background', { $prop: 'accent' }, { partId: 'root' }), /Only an element of a managed component's design/);
    // A mixed object is neither a token link nor a binding.
    expect(validateOperation({ type: 'node.setStyle', owner, nodeId: heading, scope: 'base', property: 'color', value: { $prop: 'accent', token: 'color.brand' } }).ok).toBe(false);
  });

  it('keeps padding from following a page width: a container property can pick any', () => {
    const { s, defId, owner, root } = badge();
    const r = applyOperations(s, [{ type: 'component.setPropSchema', definitionId: defId, prop: 'width', schema: { type: 'token', label: 'Width', tokenGroup: 'container', default: 'container.gutter' } }]);
    expect(() => applyOperations(r.state, [style(owner, root, 'paddingInline', { $prop: 'width' })])).toThrow(/Side padding takes only container\.gutter/);
    expect(applyOperations(r.state, [style(owner, root, 'maxWidth', { $prop: 'width' })]).state.components[defId].tree!.nodes[root]).toMatchObject({ styles: { base: { maxWidth: { $prop: 'width' } } } });
  });

  it('paints each placement with its own choice: the rule reads a variable each bound element sets from the property', async () => {
    const { s, defId, owner, heading, button } = badge();
    const styled = applyOperations(s, [
      style(owner, heading, 'color', { $prop: 'accent' }),
      style(owner, button, 'background', { $prop: 'accent' }, { state: 'hover', variant: 'loud', axis: 'tone' }),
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
    // A button paints its background through its hover-aware variable.
    expect(css).toMatch(new RegExp(`--tone-loud\\.${nodeClass(def, button)}:where\\(:hover\\) \\{[^}]*--so-btn-bg: var\\(${accent}\\)`));
    // Each bound element sets the variable from the placement's own choice, an option's rules included.
    const html = await serverHtml(files, 'style-prop-bindings-');
    expect(html).toContain(`${accent}: var(--so-color-brand)`);
    expect(html).toContain(`${accent}: var(--so-color-accent)`);
    const carriers = [...html.matchAll(new RegExp(`class="[^"]*\\b(so-[\\w-]+)\\b[^"]*"[^>]*style="${accent}: var\\(--so-color-(brand|accent)\\)"`, 'g'))].map((m) => m[2]);
    expect(carriers.filter((c) => c === 'brand')).toHaveLength(2);
    expect(carriers.filter((c) => c === 'accent')).toHaveLength(2);
    // The design compiles for the server and the browser, in the site and in the editor, and as converted code.
    for (const instrument of [false, true]) for (const generate of ['server', 'client'] as const) compile(generateManagedComponent(r.state, def, { instrument }), { filename: defFile(def), generate, runes: true });
    const standalone = generateStandaloneComponent(r.state, { ...def, kind: 'code' });
    expect(standalone).toContain(`${accent}: {accent}`);
    expect(standalone).toMatch(new RegExp(`color: var\\(${accent}\\)`));
  });
});
