/**
 * Content a component's UI state shows coming into view as a visitor's click shows it (#5376, `stateEnter`): which
 * content can take an entrance and how the editor's operation, a whole component and load validation treat it, and
 * what the generated site and the editor's preview carry for it: the classes on the content, the placement's arming,
 * and rules that play only on screens, while scripts run, for visitors who have not asked for reduced motion.
 */
import { afterAll, describe, expect, it } from 'vitest';
import { compile } from 'svelte/compiler';
import type { ComponentDefinition, GraphNode, ProjectState, UiStateSchema } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { validateOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { makeInstance } from '@engine/install';
import { stateEnterProblem } from '@engine/schema';
import { applyOperations } from '@pipeline/apply';
import { validateState } from '@pipeline/validate';
import { generateProject } from '@generator/index';
import { STATE_ENTER_CLASS, STATE_ENTER_MS, STATE_ENTER_ON_CLASS, stateEnterCss } from '@generator/style-rules';
import { defFile } from '@shared/component-paths';
import { nodeClass } from '@shared/component-names';
import { eq, prop, uiState } from '@catalogue/dsl';
import { stateEnterOffered } from '../../src/renderer/src/panels/InteractionControls';
import { stateEnterOp, stateEnterRefusal } from '@shared/ui-state';
import { FOUNDATION_AUTHOR } from './fixtures/packs';
import { removeRendered, serverHtml } from './generated-site';

afterAll(removeRendered);

const NONE = { type: 'none' as const, target: '' };
const PLAN: UiStateSchema = {
  type: 'enum',
  label: 'Plan',
  options: [
    { value: 'a', label: 'Starter' },
    { value: 'b', label: 'Team' }
  ],
  initial: 'a'
};

/** A design with a tab list over a choice (kept panels), a disclosure shown by `{#if}`, and a note a property shows. */
function project(): { s: ProjectState; def: ComponentDefinition } {
  const s = createStarterState('business', 'Test Studio', false);
  const def = {
    ...FOUNDATION_AUTHOR.managed({
      componentId: 'test.enter',
      name: 'Enter tabs',
      category: 'content',
      tags: [],
      icon: 'sparkles',
      description: '',
      properties: { note: { type: 'text', label: 'Note', default: 'A note' } },
      parts: {},
      state: { plan: PLAN, open: { type: 'boolean', label: 'Open', initial: false } },
      build: (b) =>
        b.el('root', 'section', {}, [
          b.el('list', 'div', {}, [
            b.link('tab-a', NONE, 'Starter', 'secondary', { stateAction: { state: 'plan', op: 'set', value: 'a' } }),
            b.link('tab-b', NONE, 'Team', 'secondary', { stateAction: { state: 'plan', op: 'set', value: 'b' } })
          ]),
          b.el('panel-a', 'div', { when: eq(uiState('plan'), 'a') }, [b.text('text-a', 'p', 'Starter details')]),
          b.el('panel-b', 'div', { when: eq(uiState('plan'), 'b') }, [b.text('text-b', 'p', 'Team details')]),
          b.link('more', NONE, 'More', 'text', { stateAction: { state: 'open', op: 'toggle' } }),
          b.text('details', 'p', 'Cancel any time', { when: uiState('open') }),
          // Content a state shows that is no tab panel or disclosure: put in the page by {#if} as it shows.
          b.el('promo', 'div', { unless: uiState('open') }, [b.text('promo-text', 'p', 'Ask us anything')]),
          b.text('noted', 'p', prop('note'), { when: prop('note') })
        ])
    }),
    owner: 'project' as const
  };
  s.components[def.id] = def;
  const home = s.pages[s.site.homePageId];
  const node = makeInstance(def, {});
  home.nodes[node.id] = node;
  home.rootIds.push(node.id);
  return { s, def };
}

const owner = (def: ComponentDefinition) => ({ kind: 'component' as const, id: def.id });
const set = (def: ComponentDefinition, nodeId: string, value: unknown): EditOperation => ({
  type: 'node.setContent',
  owner: owner(def),
  nodeId,
  field: 'stateEnter',
  value: value as string
});
const apply = (s: ProjectState, ops: EditOperation[]) => applyOperations(s, ops).state;
const nodeOf = (s: ProjectState, def: ComponentDefinition, id: string) => s.components[def.id].tree!.nodes[id] as GraphNode;
const enterWarnings = (s: ProjectState) => validateState(s).filter((d) => d.code === 'STATE_ENTER_INVALID');

/** The opted-in project: Team's panel lifts, the disclosure's text fades. */
function optedIn() {
  const { s, def } = project();
  return { s: apply(s, [set(def, 'panel-b', 'lift'), set(def, 'details', 'fade'), set(def, 'promo', 'fade')]), def };
}

/** The opening tag (Svelte source or HTML) of the element whose first class is `cls`. */
const openTagOf = (src: string, cls: string) => new RegExp(`<[A-Za-z0-9]+\\b[^\\n]*?${cls}\\b[^\\n]*`).exec(src)?.[0] ?? '';
const file = (out: Map<string, string | Uint8Array>, path: string) => out.get(path) as string;
const componentsCss = (out: Map<string, string | Uint8Array>) => file(out, 'src/lib/siteorigin/styles/components.css');

describe('which content comes into view as its UI state shows it', () => {
  it('sets, clears and refuses an entrance through the editor’s operation', () => {
    const { s, def } = optedIn();
    expect(nodeOf(s, def, 'panel-b')).toMatchObject({ stateEnter: 'lift' });
    expect(nodeOf(s, def, 'details')).toMatchObject({ stateEnter: 'fade' });
    expect(enterWarnings(s)).toEqual([]);
    const cleared = apply(s, [set(def, 'panel-b', null)]);
    expect(nodeOf(cleared, def, 'panel-b')).not.toHaveProperty('stateEnter');
    expect(() => apply(s, [set(def, 'panel-a', 'slide')])).toThrow(/fade or lift/);
    expect(() => apply(s, [set(def, 'more', 'fade')])).toThrow(/Only a container or text/);
    // A page's own content has no UI state to show it.
    const home = s.pages[s.site.homePageId];
    home.nodes['pg-box'] = { id: 'pg-box', kind: 'element', tag: 'div', children: [] };
    home.rootIds.push('pg-box');
    expect(() =>
      apply(s, [{ type: 'node.setContent', owner: { kind: 'page', id: home.id }, nodeId: 'pg-box', field: 'stateEnter', value: 'fade' }])
    ).toThrow(/component’s design/);
    expect(validateOperation(set(def, 'panel-b', 'fade'))).toMatchObject({ ok: true });
  });

  it('takes an entrance only on content its own condition shows by a UI state, below the top, never a dialog or a scroll entrance', () => {
    const { s, def } = optedIn();
    const d = s.components[def.id];
    const node = (id: string, extra: object = {}) => ({ ...nodeOf(s, def, id), ...extra }) as GraphNode;
    expect(stateEnterProblem(d, node('panel-b'))).toBeNull();
    expect(stateEnterProblem(d, node('noted', { stateEnter: 'fade' }))).toMatch(/reads no UI state/);
    expect(stateEnterProblem(d, node('root', { stateEnter: 'fade' }))).toMatch(/top element/);
    expect(stateEnterProblem(d, node('panel-b', { overlay: 'dialog' }))).toMatch(/dialog or drawer/);
    expect(stateEnterProblem(d, node('panel-b', { appear: 'fade' }))).toMatch(/one entrance or the other/);
    expect(stateEnterProblem(d, node('panel-b', { appear: 'none' }))).toBeNull();
    expect(stateEnterProblem(d, node('panel-b', { stateEnter: 'spin' }))).toMatch(/not "fade", "lift"/);
    expect(stateEnterProblem(undefined, node('panel-b'))).toMatch(/component’s design/);
    // The Inspector offers it where it works, and on content that already has one so it can be cleared.
    expect(stateEnterOffered(d, node('panel-a'))).toBe(true);
    expect(stateEnterOffered(d, node('details'))).toBe(true);
    expect(stateEnterOffered(d, node('noted'))).toBe(false);
    expect(stateEnterOffered(d, node('root'))).toBe(false);
    expect(stateEnterOffered(d, node('noted', { stateEnter: 'fade' }))).toBe(true);
    expect(stateEnterRefusal(d, node('noted') as never)).toMatch(/reads no UI state/);
    expect(stateEnterRefusal(d, node('panel-a') as never)).toBeNull();
    expect(stateEnterOp(d, node('panel-a'), 'fade')).toEqual(set(def, 'panel-a', 'fade'));
  });

  it('takes an entrance in a whole design from the managed design tool, and refuses one that cannot work', () => {
    const s = createStarterState('blank', 'Blank', false);
    const upsert = (nodes: unknown[]): EditOperation =>
      ({ type: 'component.upsert', name: 'Faq', properties: {}, state: { open: { type: 'boolean' } }, nodes }) as unknown as EditOperation;
    const root = { kind: 'element', id: 'root', tag: 'section', children: ['toggle', 'answer'] };
    const toggle = { kind: 'link', id: 'toggle', link: '', label: 'Show', stateAction: { op: 'toggle', state: 'open' } };
    const next = apply(s, [
      upsert([root, toggle, { kind: 'text', id: 'answer', text: 'Yes', when: { $state: 'open' }, stateEnter: 'lift' }])
    ]);
    expect(Object.values(next.components).find((d) => d.name === 'Faq')!.tree!.nodes.answer).toMatchObject({ stateEnter: 'lift' });
    expect(() => apply(s, [upsert([root, toggle, { kind: 'text', id: 'answer', text: 'Yes', stateEnter: 'fade' }])])).toThrow(
      /reads no UI state/
    );
  });

  it('reports an entrance its content cannot take, which then simply shows, without blocking a save', () => {
    const { s, def } = optedIn();
    // The condition and the entrance can be set in one batch, in either order.
    const both = apply(s, [
      set(def, 'noted', 'fade'),
      { type: 'node.setBinding', owner: owner(def), nodeId: 'noted', field: 'when', binding: uiState('open') } as EditOperation
    ]);
    expect(enterWarnings(both)).toEqual([]);
    const stale = apply(s, [set(def, 'noted', 'fade')]);
    const warnings = enterWarnings(stale);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatchObject({ severity: 'warning', nodeId: 'noted' });
    expect(warnings[0].message).toMatch(/reads no UI state/);
    const out = generateProject(stale);
    expect(openTagOf(file(out, defFile(s.components[def.id])), nodeClass(def, 'noted'))).not.toContain(STATE_ENTER_CLASS);
  });
});

describe('the generated site and the editor’s preview', () => {
  it('marks the content, arms each placement on its first change of state, and adds nothing to designs without one', async () => {
    const { s, def } = optedIn();
    const out = generateProject(s);
    const svelte = file(out, defFile(s.components[def.id]));
    const lifts = `"${STATE_ENTER_CLASS}", "${STATE_ENTER_CLASS}--lift", so_enter && "${STATE_ENTER_ON_CLASS}"`;
    const fades = `"${STATE_ENTER_CLASS}", so_enter && "${STATE_ENTER_ON_CLASS}"`;
    // A tab's panel and a disclosure's text, kept in the page and hidden by a class, and content {#if} puts in the page.
    expect(openTagOf(svelte, nodeClass(def, 'panel-b'))).toContain(lifts);
    expect(openTagOf(svelte, nodeClass(def, 'details'))).toContain(`"so-state-off", ${fades}`);
    const lines = svelte.split('\n');
    const promo = lines.findIndex((l) => l.includes(`"${nodeClass(def, 'promo')}"`));
    expect(lines[promo - 1]).toMatch(/^\t*\{#if /);
    expect(lines[promo]).toContain(fades);
    // Content without one has none.
    expect(openTagOf(svelte, nodeClass(def, 'panel-a'))).not.toContain(STATE_ENTER_CLASS);
    expect(svelte).toMatch(
      /let so_enter = \$state\(false\);\n\tlet so_enter_seen = false;\n\t\$effect\.pre\(\(\) => \{\n\t\tvoid \[[^\]]+\];/
    );
    // It compiles cleanly for the server and the browser, in the site and in the editor.
    for (const instrument of [false, true]) {
      const source = file(generateProject(s, { instrument }), defFile(s.components[def.id]));
      for (const generate of ['server', 'client'] as const)
        expect(compile(source, { filename: 'enter.svelte', generate, runes: true }).warnings.map((w) => w.code)).toEqual([]);
    }
    // The server's page is drawn unarmed: what shows at first never plays.
    const html = await serverHtml(out as Map<string, string>, 'state-enter-');
    expect(html).toContain(STATE_ENTER_CLASS);
    expect(html).not.toContain(STATE_ENTER_ON_CLASS);
    // A design without one has neither the classes, the arming nor the rules.
    const plain = generateProject(project().s);
    expect(file(plain, defFile(def))).not.toContain('so_enter');
    expect(componentsCss(plain)).not.toContain('so-enter');
  });

  it('plays only on screens, for visitors who have not asked for reduced motion, at the site’s speed', () => {
    const { s } = optedIn();
    const css = componentsCss(generateProject(s));
    const motion = css.indexOf('@media screen and (prefers-reduced-motion: no-preference) {\n\t.so-js .so-enter {');
    expect(motion).toBeGreaterThan(-1);
    // Every rule that animates sits inside that block; keyframes alone draw nothing.
    for (const rule of ['.so-js .so-enter {', '.so-js .so-enter--lift {', '.so-js .so-enter.so-enter-on {'])
      expect(css.indexOf(rule)).toBeGreaterThan(motion);
    expect(css).toContain(`.so-js .so-enter.so-enter-on { animation-duration: ${STATE_ENTER_MS.standard}ms; }`);
    expect(css).toContain('animation: so-enter-fade 0s');
    expect(css).not.toMatch(/prefers-reduced-motion: reduce[^}]*so-enter/);
    expect(stateEnterCss('brisk', false)).toContain(`animation-duration: ${STATE_ENTER_MS.brisk}ms`);
    expect(stateEnterCss('leisurely', false)).toContain(`animation-duration: ${STATE_ENTER_MS.leisurely}ms`);
  });

  it('never plays in the editor’s Edit mode, so content the selection reveals simply shows', () => {
    const { s } = optedIn();
    const dev = componentsCss(generateProject(s, { instrument: true }));
    expect(dev).toContain(`html.so-js:not([data-so-editing]) .so-enter.so-enter-on { animation-duration: ${STATE_ENTER_MS.standard}ms; }`);
    expect(componentsCss(generateProject(s))).not.toContain('data-so-editing');
  });
});
