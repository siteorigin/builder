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
import { stateEnterOf, stateEnterProblem, stateEnterSuperseded } from '@engine/schema';
import { applyOperations } from '@pipeline/apply';
import { blocksSaving, introducedDiagnostics, validateState } from '@pipeline/validate';
import { generateProject } from '@generator/index';
import {
  STATE_ENTER_ARMED_MS,
  STATE_ENTER_CLASS,
  STATE_ENTER_MS,
  STATE_ENTER_ON_CLASS,
  STATE_ENTER_SETTLE_MS,
  stateEnterCss
} from '@generator/style-rules';
import { defFile } from '@shared/component-paths';
import { nodeClass } from '@shared/component-names';
import { eq, prop, uiState } from '@catalogue/dsl';
import { stateEnterClearOps, stateEnterOffered, stateEnterOp, stateEnterRefusal } from '@shared/ui-state';
import { FOUNDATION_AUTHOR } from './fixtures/packs';
import { removeRendered, serverHtml } from './generated-site';
import { entranceFields, entranceValue } from '@agent/placement-fields';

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
      properties: { note: { type: 'string', label: 'Note', default: 'A note' } },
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
const enterProblems = (s: ProjectState) => validateState(s).filter((d) => d.code === 'STATE_ENTER_INVALID');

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
    expect(enterProblems(s)).toEqual([]);
    const cleared = apply(s, [set(def, 'panel-b', null), set(def, 'details', '')]);
    expect(nodeOf(cleared, def, 'panel-b')).not.toHaveProperty('stateEnter');
    expect(nodeOf(cleared, def, 'details')).not.toHaveProperty('stateEnter');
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
    // A dialog or drawer, or a scroll entrance, comes first: the choice is kept, never a problem, and gives way.
    for (const extra of [{ overlay: 'dialog' }, { appear: 'fade' }]) {
      expect(stateEnterProblem(d, node('panel-b', extra))).toBeNull();
      expect(stateEnterSuperseded(node('panel-b', extra))).toMatch(/dialog or drawer|enters as the page scrolls/);
      expect(stateEnterOf(d, node('panel-b', extra))).toBeNull();
      expect(stateEnterRefusal(d, node('panel-b', extra) as never)).toMatch(/dialog or drawer|enters as the page scrolls/);
    }
    expect(stateEnterOf(d, node('panel-b'))).toBe('lift');
    expect(stateEnterProblem(d, node('panel-b', { appear: 'none' }))).toBeNull();
    // A heading that reveals its words as it scrolls in takes that entrance alone.
    expect(stateEnterSuperseded(node('details', { tag: 'h2', appear: 'words' }))).toMatch(/enters as the page scrolls/);
    expect(stateEnterOffered(d, node('panel-a', { appear: 'lift' }))).toBe(false);
    expect(stateEnterOffered(d, node('panel-b', { appear: 'lift' }))).toBe(true);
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
    // The focused design tool offers it as content where it works, and "" shows the content at once again.
    expect(entranceFields(s, d, node('panel-a')).stateEnter).toMatchObject({
      type: 'enum',
      options: [{ value: '' }, { value: 'fade' }, { value: 'lift' }]
    });
    expect(entranceFields(s, d, node('details')).stateEnter).toBeDefined();
    expect(entranceFields(s, d, node('noted')).stateEnter).toBeUndefined();
    expect(entranceValue('stateEnter', '')).toBeNull();
    expect(entranceValue('stateEnter', 'lift')).toBe('lift');
  });

  it('takes an entrance in a whole design from the managed design tool, and refuses one that cannot work', () => {
    const s = createStarterState('blank', 'Blank', false);
    const upsert = (nodes: unknown[]): EditOperation =>
      ({ type: 'component.upsert', name: 'Faq', properties: {}, state: { open: { type: 'boolean' } }, nodes }) as unknown as EditOperation;
    const root = { kind: 'element', id: 'root', tag: 'section', children: ['toggle', 'answer', 'more'] };
    const toggle = { kind: 'link', id: 'toggle', link: '', label: 'Show', stateAction: { op: 'toggle', state: 'open' } };
    const more = { kind: 'element', id: 'more', tag: 'div', children: [], when: { $state: 'open' }, stateEnter: 'fade' };
    const next = apply(s, [
      upsert([root, toggle, { kind: 'text', id: 'answer', text: 'Yes', when: { $state: 'open' }, stateEnter: 'lift' }, more])
    ]);
    const made = Object.values(next.components).find((d) => d.name === 'Faq')!.tree!.nodes;
    expect(made.answer).toMatchObject({ stateEnter: 'lift' });
    expect(made.more).toMatchObject({ stateEnter: 'fade' });
    expect(() =>
      apply(s, [upsert([root, toggle, { kind: 'text', id: 'answer', text: 'Yes', stateEnter: 'fade' }, { ...more, when: undefined }])])
    ).toThrow(/reads no UI state/);
  });

  it('refuses an entrance its content cannot take, sets it with its condition in either order, and clears it with that condition', () => {
    const { s, def } = optedIn();
    const condition = (nodeId: string, binding: unknown) =>
      ({ type: 'node.setBinding', owner: owner(def), nodeId, field: 'when', binding }) as EditOperation;
    // The condition and the entrance can be set in one batch, in either order.
    for (const ops of [
      [set(def, 'noted', 'fade'), condition('noted', uiState('open'))],
      [condition('noted', uiState('open')), set(def, 'noted', 'fade')]
    ])
      expect(nodeOf(apply(s, ops), def, 'noted')).toMatchObject({ stateEnter: 'fade', when: uiState('open') });
    // Alone, content a property shows cannot take one; nor can a condition go while an entrance needs it: each brings
    // in a problem that blocks the save, which the editor refuses the edit for.
    const introduced = (ops: EditOperation[]) => {
      const blocking = (x: ProjectState) => validateState(x).filter(blocksSaving);
      return introducedDiagnostics(blocking(s), blocking(apply(s, ops))).map((d) => [d.code, d.message]);
    };
    expect(introduced([set(def, 'noted', 'fade')])).toEqual([['STATE_ENTER_INVALID', expect.stringMatching(/reads no UI state/)]]);
    expect(introduced([condition('details', null)])).toEqual([['STATE_ENTER_INVALID', expect.stringMatching(/reads no UI state/)]]);
    expect(introduced([condition('noted', uiState('open')), set(def, 'noted', 'lift')])).toEqual([]);
    // A scroll entrance or a dialog chosen for content with one takes over, never refused.
    const appear = { type: 'node.setContent', owner: owner(def), nodeId: 'panel-b', field: 'appear', value: 'fade' } as EditOperation;
    expect(introduced([appear])).toEqual([]);
    // The Inspector's Conditions clear the entrance with the condition that kept it, in the same edit.
    const d = s.components[def.id];
    const clears = stateEnterClearOps(d, nodeOf(s, def, 'details'), 'when', null);
    expect(clears).toEqual([set(def, 'details', null)]);
    expect(nodeOf(apply(s, [condition('details', null), ...clears]), def, 'details')).not.toHaveProperty('stateEnter');
    // Another state, or a guard that still reads one, keeps it; content without one has nothing to clear.
    expect(stateEnterClearOps(d, nodeOf(s, def, 'details'), 'when', uiState('plan'))).toEqual([]);
    expect(stateEnterClearOps(d, nodeOf(s, def, 'details'), 'unless', null)).toEqual([]);
    expect(stateEnterClearOps(d, nodeOf(s, def, 'panel-a'), 'when', null)).toEqual([]);
    // A document edited by hand to have one that cannot work is reported, and its content simply shows.
    const stale = structuredClone(s);
    (stale.components[def.id].tree!.nodes.noted as { stateEnter?: string }).stateEnter = 'fade';
    const problems = enterProblems(stale);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatchObject({ severity: 'error', nodeId: 'noted' });
    expect(problems[0].message).toMatch(/reads no UI state/);
    const svelte = file(generateProject(stale), defFile(s.components[def.id]));
    expect(openTagOf(svelte, nodeClass(def, 'noted'))).toMatch(/^<p class=/);
    expect(openTagOf(svelte, nodeClass(def, 'noted'))).not.toContain(STATE_ENTER_CLASS);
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
    // Each placement notes when it mounts, and arms itself for a moment on each change once its first draw has settled.
    expect(svelte).toContain(
      [
        `\tlet so_enter = $state(false);`,
        `\tlet so_enter_from;`,
        `\tlet so_enter_until = 0;`,
        `\t$effect.pre(() => {`,
        `\t\tvoid [so_state_open, so_state_plan];`,
        `\t\tconst now = globalThis.performance.now();`,
        `\t\tif (so_enter_from === undefined || (now >= so_enter_until && now - so_enter_from < ${STATE_ENTER_SETTLE_MS})) {`,
        `\t\t\tso_enter_from = now;`,
        `\t\t\treturn void (so_enter = false);`,
        `\t\t}`,
        `\t\tso_enter = true;`,
        `\t\tso_enter_until = now + ${STATE_ENTER_ARMED_MS};`,
        `\t\tconst so_enter_end = globalThis.setTimeout(() => (so_enter = false), ${STATE_ENTER_ARMED_MS});`,
        `\t\treturn () => globalThis.clearTimeout(so_enter_end);`,
        `\t});`
      ].join('\n')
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
    const start = css.indexOf('@media screen and (prefers-reduced-motion: no-preference) {\n\t.so-js .so-enter {');
    expect(start).toBeGreaterThan(-1);
    const block = css.slice(start, css.indexOf('\n}', start) + 2);
    // Every rule that animates sits inside that one block, and nowhere else; keyframes alone draw nothing.
    for (const rule of ['.so-js .so-enter {', '.so-js .so-enter--lift {', '.so-js .so-enter.so-enter-on {']) {
      expect(block).toContain(rule);
      expect(css.split(rule)).toHaveLength(2);
    }
    expect(block).toContain(`.so-js .so-enter.so-enter-on { animation-duration: ${STATE_ENTER_MS.standard}ms; }`);
    // Lift travels down from half a rem below, added to the element's own transform; fade starts transparent.
    expect(css).toContain('@keyframes so-enter-lift { from { transform: translateY(0.5rem); } to { transform: translateY(0); } }');
    expect(css).toContain('@keyframes so-enter-fade { from { opacity: 0; } }');
    expect(css).toContain('animation: so-enter-fade 0s');
    expect(css).not.toMatch(/prefers-reduced-motion: reduce[^}]*so-enter/);
    expect(stateEnterCss('brisk', false)).toContain(`animation-duration: ${STATE_ENTER_MS.brisk}ms`);
    expect(stateEnterCss('leisurely', false)).toContain(`animation-duration: ${STATE_ENTER_MS.leisurely}ms`);
  });

  it('never plays in the editor’s Edit mode, so content the selection reveals simply shows', () => {
    const { s } = optedIn();
    const dev = componentsCss(generateProject(s, { instrument: true }));
    expect(dev).toContain(`html.so-js:not([data-so-editing]) .so-enter.so-enter-on { animation-duration: ${STATE_ENTER_MS.standard}ms; }`);
    // That is the only rule that gives the entrance a duration.
    expect(dev.match(/animation-duration/g)).toHaveLength(1);
    expect(componentsCss(generateProject(s))).not.toContain('data-so-editing');
  });
});
