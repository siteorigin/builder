/**
 * Which changed code a run's motion check loads, and where (#3512): code that may move or hide something, found on a
 * page by each placement as the preview marks it (inside designs placed there, however deep, and through code that
 * imports it), or in the shared header or footer of a page that shows them; and what the card says of each result.
 */
import { describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import type { ComponentDefinition, ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { animates, changedMotionCode, motionFindings, motionPlacement } from '@agent/motion-check';

const MOVING = `<script>\n\timport { reveal } from '../runtime/motion.js';\n</script>\n<p use:reveal>Hi</p>\n`;
const code = (id: string, source = MOVING, extra: Partial<ComponentDefinition> = {}) =>
  ({ id, kind: 'code', name: id, owner: 'project', source, properties: {}, ...extra }) as unknown as ComponentDefinition;
const design = (id: string, inner: Record<string, string>) =>
  ({
    id,
    kind: 'managed',
    name: id,
    owner: 'project',
    properties: {},
    tree: {
      rootIds: Object.keys(inner),
      nodes: Object.fromEntries(
        Object.entries(inner).map(([node, def]) => [node, { id: node, kind: 'instance', definitionId: def, props: {} }])
      )
    }
  }) as unknown as ComponentDefinition;
const place = (nodes: Record<string, unknown>, node: string, definitionId: string) =>
  void (nodes[node] = { id: node, kind: 'instance', definitionId, props: {} });

function site(): ProjectState {
  const s = createStarterState('business', 'Test', false);
  s.components.moving = code('moving');
  return s;
}

describe('where the motion check looks for a component (#3512)', () => {
  it('finds its placement on a page, in the order the run prefers', () => {
    const s = site();
    const [home, second] = s.site.pageOrder;
    place(s.pages[second].nodes, 'n_moving', 'moving');
    expect(motionPlacement(s, 'moving')).toEqual({ pageId: second, targets: [{ ctx: `page:${second}`, node: 'n_moving' }] });
    place(s.pages[home].nodes, 'n_home', 'moving');
    expect(motionPlacement(s, 'moving')?.pageId).toBe(home);
    expect(motionPlacement(s, 'moving', [second])?.pageId).toBe(second);
    expect(motionPlacement(s, 'moving', ['gone', second, home])?.pageId).toBe(second);
    expect(motionPlacement(site(), 'moving')).toBeNull();
  });

  it('marks a placement inside designs placed on a page by the path of placements to it', () => {
    const s = site();
    const home = s.site.homePageId;
    s.components.inner = design('inner', { d_code: 'moving' });
    s.components.middle = design('middle', { d_inner: 'inner' });
    s.components.outer = design('outer', { d_middle: 'middle' });
    place(s.pages[home].nodes, 'n_outer', 'outer');
    expect(motionPlacement(s, 'moving')).toEqual({
      pageId: home,
      targets: [{ ctx: `page:${home}|n_outer|d_middle|d_inner`, node: 'd_code' }]
    });
  });

  it('looks at the placement of code that imports it, which draws it inside its own markup', () => {
    const s = site();
    const home = s.site.homePageId;
    s.components.parent = code('parent', `<script>\n\timport Moving from './moving.svelte';\n</script>\n<Moving />\n`, {
      dependencies: ['moving']
    } as Partial<ComponentDefinition>);
    s.components.grand = code('grand', `<script>\n\timport Parent from './parent.svelte';\n</script>\n<Parent />\n`, {
      dependencies: ['parent']
    } as Partial<ComponentDefinition>);
    place(s.pages[home].nodes, 'n_grand', 'grand');
    expect(motionPlacement(s, 'moving')).toEqual({ pageId: home, targets: [{ ctx: `page:${home}`, node: 'n_grand' }] });
    place(s.pages[home].nodes, 'n_parent', 'parent');
    expect(motionPlacement(s, 'moving')?.targets).toContainEqual({ ctx: `page:${home}`, node: 'n_parent' });
  });

  it('follows code that imports a design that places it', () => {
    const s = site();
    const home = s.site.homePageId;
    s.components.holder = design('holder', { d_code: 'moving' });
    s.components.shell = code('shell', `<script>\n\timport Holder from './holder.svelte';\n</script>\n<Holder />\n`, {
      dependencies: ['holder']
    } as Partial<ComponentDefinition>);
    place(s.pages[home].nodes, 'n_shell', 'shell');
    expect(motionPlacement(s, 'moving')).toEqual({ pageId: home, targets: [{ ctx: `page:${home}`, node: 'n_shell' }] });
  });

  it('finds it in the shared header on a page that shows the header', () => {
    const s = site();
    const [home, second] = s.site.pageOrder;
    place(s.site.shell.header.nodes, 'h_moving', 'moving');
    s.pages[home].showHeader = false;
    expect(motionPlacement(s, 'moving')).toEqual({ pageId: second, targets: [{ ctx: 'shell:header', node: 'h_moving' }] });
  });
});

describe('which changed code the motion check loads (#3512)', () => {
  it('takes code that may move or hide something, however it names the helpers, and not prose about it', () => {
    expect(animates(code('a'))).toBe(true);
    expect(
      animates(code('a', `<script>\n\timport { revealWords as words } from '../runtime/motion.js';\n</script>\n<h2 use:words>Hi</h2>\n`))
    ).toBe(true);
    expect(animates(code('a', `<script>\n\tlet { on = false } = $props();\n</script>\n<p style:opacity={on ? 1 : 0}>Hi</p>\n`))).toBe(true);
    expect(animates(code('a', `<p class="x">Hi</p>\n<style>\n\t.x { transition: transform 0.2s; }\n</style>\n`))).toBe(true);
    expect(animates(code('a', `<p style="opacity: 0">Hi</p>\n`))).toBe(true);
    expect(animates(code('a', `<section data-appear="lift"><p>Hi</p></section>\n`))).toBe(true);
    expect(animates(code('a', `<script>\n\tconst css = 'opacity: 0; transition: opacity 0.2s';\n</script>\n<p style={css}>Hi</p>\n`))).toBe(
      true
    );
    expect(animates(code('a', `<p>Our transition: the next steps, and its animation: none at all.</p>\n`))).toBe(false);
    expect(animates(code('a', `<p>Hi</p>\n<style>\n\tp { color: red; }\n</style>\n`))).toBe(false);
  });

  it('lists the code the run wrote or patched, once each, in order, that still moves', () => {
    const s = site();
    s.components.still = code('still', '<p>Still</p>\n');
    s.components.patched = code('patched');
    const ops = [
      { type: 'component.createCode', name: 'Moving', source: MOVING },
      { type: 'component.createCode', name: 'Still', source: '<p>Still</p>\n' },
      { type: 'component.updateSource', definitionId: 'patched', source: MOVING },
      { type: 'component.updateSource', definitionId: 'moving', source: MOVING },
      { type: 'component.convertToCode', definitionId: 'design' }
    ] as unknown as EditOperation[];
    s.components.converted = code('converted');
    expect(
      changedMotionCode(ops, [{ definitionId: 'moving' }, { definitionId: 'still' }, {}, {}, { definitionId: 'converted' }], s)
    ).toEqual(['moving', 'patched', 'converted']);
  });
});

describe('what the card says of the motion check (#3512)', () => {
  it('names the page, or the preview with its starting content, and says the timing was not checked', () => {
    expect(motionFindings('Hero', 'Home', { status: 'shown', count: 3 }).row).toEqual({
      status: 'pass',
      text: '“Hero” shows its content on Home once its motion settles, and with reduced motion. The timing of its motion was not checked.'
    });
    expect(motionFindings('Hero', null, { status: 'shown', count: 3 }).row.text).toBe(
      '“Hero” shows its content in its preview, with its starting content, once its motion settles, and with reduced motion. The timing of its motion was not checked.'
    );
    expect(motionFindings('Hero', 'Home', { status: 'hidden', moving: ['“A”', '“B”'], reduced: ['“C”'] })).toEqual({
      row: {
        status: 'issue',
        text: 'On Home, “Hero” still hides “A” and “B” once its motion has settled. On Home, “Hero” hides “C” from a visitor who asks for reduced motion. The timing of its motion was not checked.'
      },
      problems: [
        'On Home, “Hero” still hides “A” and “B” once its motion has settled.',
        'On Home, “Hero” hides “C” from a visitor who asks for reduced motion.'
      ]
    });
    expect(motionFindings('Hero', null, { status: 'hidden', moving: [], reduced: ['“C”'] }).problems).toEqual([
      'In its preview, “Hero” hides “C” from a visitor who asks for reduced motion.'
    ]);
    expect(motionFindings('Hero', 'Home', { status: 'unchecked', why: 'The preview is not running.' })).toEqual({
      row: { status: 'unverified', text: 'The motion of “Hero” was not checked: The preview is not running.' },
      problems: []
    });
  });
});
