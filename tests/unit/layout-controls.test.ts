/**
 * Layout controls on a project's own code component (#6333): a bounded variable its stylesheet reads and the canvas
 * handle that drags it, declared, changed and taken away through the editing pipeline, held to what a theme's release
 * is. The component is an original one (fixtures/layout-controls/StudioIntro.svelte): two columns divided between 5 and
 * 8 of twelve, stacked on phones and in its stacked layout.
 */
import { afterAll, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ComponentDefinition, InstanceNode, OwnerRef, ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations, sourceHash } from '@pipeline/apply';
import { validateState } from '@pipeline/validate';
import { generateProject } from '@generator/index';
import { controlLoss } from '@engine/layout-controls';
import { authorityFor, checkAuthority } from '@agent/scope';
import { confirmControlClearing, CONTROL_VALUES_CLEAR, CONTROL_VALUES_KEEP } from '@agent/control-clearing';
import type { ToolHost } from '@agent/tools';
import { ProjectSession } from '../../src/main/project/session';
import { buildComponentPackage, preparePackageImport, readComponentPackage } from '../../src/main/project/component-package';
import { checkSvelteSource, codeContractNamesNow, controlProblems as sourceProblems } from '../../src/main/codecheck';
import { newControlProblems } from '../../src/main/codecheck-offload';
import { componentDocPath } from '../../src/main/project/documents';
import {
  controlDraft,
  controlId,
  controlOperation,
  controlProblems,
  declaredControls,
  handleWords,
  newControl,
  unusedProperties,
  codeStart
} from '../../src/renderer/src/lib/layout-controls';
import { call, finish, setup, useTempDirs } from './helpers/agent-harness';

useTempDirs();

const SOURCE = readFileSync(join(import.meta.dirname, 'fixtures/layout-controls/StudioIntro.svelte'), 'utf8');
const PROPERTIES = {
  heading: { type: 'string', label: 'Heading', default: 'Made by hand' },
  text: { type: 'string', label: 'Text', default: 'Pots thrown in a small studio.' }
};
type SetControl = Extract<EditOperation, { type: 'component.setPartVariable' }>;
const CONTROL: Omit<SetControl, 'definitionId'> = {
  type: 'component.setPartVariable',
  partId: 'row',
  variable: 'copyShare',
  declaration: { css: '--copy-share', kind: 'number', label: 'Copy width', min: 5, max: 8, default: 6, variants: { layout: ['split'] } },
  handle: { kind: 'split', label: 'Copy and aside', between: ['copy', 'aside'], of: 12, sizing: 'tracks' }
};
const declare = (definitionId: string, patch: Partial<SetControl> = {}): SetControl => ({
  ...structuredClone(CONTROL),
  ...patch,
  definitionId
});
const bounds = (min: number, max: number, rest: object = {}) => ({ ...CONTROL.declaration, min, max, ...rest });

const dirs: string[] = [];
const tmp = () => {
  const dir = mkdtempSync(join(tmpdir(), 'so-controls-'));
  dirs.push(dir);
  return dir;
};
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

const home = (s: { state: ProjectState }): OwnerRef => ({ kind: 'page', id: s.state.site.homePageId });
const placed = (state: ProjectState, id: string) => state.pages[state.site.homePageId].nodes[id] as InstanceNode;
const share = (state: ProjectState, id: string) => placed(state, id).overrides?.row?.base?.['var:copyShare' as never] as unknown;
const ok = async <T extends { ok: boolean; error?: { message: string } }>(r: Promise<T> | T) => {
  const got = await r;
  expect(got.error?.message).toBeUndefined();
  expect(got.ok).toBe(true);
  return got;
};
const run = (s: ProjectSession, operations: EditOperation[], opts: object = {}) =>
  s.apply({ operations }, { label: 'Edit', source: 'user', ...opts });

/** A site holding the component with its stacked layout, placed twice, and no control declared yet. */
async function studio(name = 'Studio') {
  const s = await ProjectSession.create(tmp(), createStarterState('blank', name, false));
  const id = (await ok(run(s, [{ type: 'component.createCode', name: 'Studio intro', source: SOURCE, properties: PROPERTIES }])))
    .results![0].definitionId as string;
  const axis = { type: 'component.setVariant' as const, definitionId: id, axis: 'layout' };
  await ok(
    run(s, [
      { ...axis, variant: 'split', label: 'Split', makeDefault: true },
      { ...axis, variant: 'stacked', label: 'Stacked' }
    ])
  );
  const insert = { type: 'node.insert' as const, owner: home(s), parentId: null, definitionId: id };
  const two = await ok(run(s, [insert, insert] as EditOperation[]));
  const [a, b] = two.results!.map((r) => r.nodeId as string);
  return { s, id, a, b };
}
const setShare = (s: { state: ProjectState }, nodeId: string, value: number, scope = 'base') =>
  ({ type: 'node.setStyle', owner: home(s), nodeId, partId: 'row', scope, property: 'var:copyShare', value }) as unknown as EditOperation;

describe('a project code component’s own layout control', () => {
  it('is declared, set apart by two placements, undone, reopened and exported', async () => {
    const { s, id, a, b } = await studio();
    await ok(run(s, [declare(id)]));
    const def = s.state.components[id];
    expect(def.parts.row.variables).toEqual({ copyShare: CONTROL.declaration });
    expect(def.handles).toEqual([{ ...CONTROL.handle, part: 'row', variable: 'copyShare' }]);
    expect(validateState(s.state).filter((d) => d.severity === 'error')).toEqual([]);

    await ok(run(s, [setShare(s, a, 8)]));
    await ok(run(s, [setShare(s, b, 5)]));
    expect([share(s.state, a), share(s.state, b)]).toEqual([8, 5]);
    await ok(s.undo());
    expect([share(s.state, a), share(s.state, b)]).toEqual([8, undefined]);
    await ok(s.redo());

    const dir = s.dir;
    await s.close();
    const again = await ProjectSession.open(dir, 'test');
    expect([share(again.state, a), share(again.state, b)]).toEqual([8, 5]);
    expect(again.state.components[id].handles).toEqual(def.handles);

    // The site holds the component's own markup and CSS, with each placement's value in a rule of its own.
    const files = generateProject(again.state);
    const css = [...files].filter(([path]) => path.endsWith('.css')).map(([, text]) => text);
    const rule = (nodeId: string) => new RegExp(`\\.so-o-${nodeId}-row \\{\\s*--copy-share: (\\d+)`).exec(css.join('\n'))?.[1];
    expect([rule(a), rule(b)]).toEqual(['8', '5']);
    expect(files.get(def.sourcePath!)).toContain('span var(--copy-share)');
    // Out of its bounds it is refused, as a theme's is.
    const out = await run(again, [setShare(again, a, 9)]);
    expect(out.error?.message).toMatch(/Copy width takes a number from 5 to 8/);
    await again.close();
  });

  it('keeps its controls, and what two placements in a design set, through a component package', async () => {
    const { s, id, a, b } = await studio();
    await ok(run(s, [declare(id), setShare(s, a, 8), setShare(s, b, 5)]));
    const owner = home(s);
    const section = (await ok(run(s, [{ type: 'node.insert', owner, parentId: null, primitive: 'container' } as EditOperation])))
      .results![0].nodeId as string;
    await ok(
      run(s, [
        { type: 'node.move', owner, nodeId: a, parentId: section, index: 0 },
        { type: 'node.move', owner, nodeId: b, parentId: section, index: 1 }
      ] as EditOperation[])
    );
    const pair = (await ok(run(s, [{ type: 'component.createFromNode', owner, nodeId: section, name: 'Intro pair' }]))).results![0]
      .definitionId as string;
    const { text } = await buildComponentPackage(s.dir, s.state, pair, 'test');
    const path = join(tmp(), 'pair.socomponent.json');
    writeFileSync(path, text);

    const dest = await ProjectSession.create(tmp(), createStarterState('blank', 'Other', false));
    const prepared = await preparePackageImport(dest.dir, dest.state, await readComponentPackage(path), { codeAllowed: true });
    await ok(
      run(dest, [...prepared.assets, { type: 'component.import', importId: prepared.input.id }], {
        codeAllowed: true,
        componentImport: prepared.input
      })
    );
    const defs = Object.values(dest.state.components);
    const intro = defs.find((d) => d.name === 'Studio intro')!;
    expect(intro.parts.row.variables).toEqual({ copyShare: CONTROL.declaration });
    expect(intro.handles).toEqual(s.state.components[id].handles);
    const wrapper = defs.find((d) => d.name === 'Intro pair')!;
    const held = Object.values(wrapper.tree!.nodes).find((n) => n.kind === 'element' && n.children?.length === 2) as { children: string[] };
    const values = held.children.map(
      (n) => (wrapper.tree!.nodes[n] as InstanceNode).overrides?.row?.base?.['var:copyShare' as never] as unknown
    );
    expect(values).toEqual([8, 5]);
    await Promise.all([s.close(), dest.close()]);
  });

  it('is revised in place, with its handle kept, changed or taken away', async () => {
    const { s, id, a } = await studio();
    await ok(run(s, [declare(id), setShare(s, a, 7)]));
    const { handle: _handle, ...keeps } = declare(id, { declaration: bounds(4, 9, { label: 'Text width' }) });
    await ok(run(s, [keeps]));
    expect(s.state.components[id].parts.row.variables!.copyShare).toMatchObject({ label: 'Text width', min: 4, max: 9 });
    expect(s.state.components[id].handles).toEqual([{ ...CONTROL.handle, part: 'row', variable: 'copyShare' }]);
    expect(share(s.state, a)).toBe(7);
    await ok(run(s, [declare(id, { handle: { kind: 'edge', label: 'Copy edge', edgePart: 'copy', edge: 'right', grows: 'right' } })]));
    expect(s.state.components[id].handles).toEqual([
      { kind: 'edge', label: 'Copy edge', edgePart: 'copy', edge: 'right', grows: 'right', part: 'row', variable: 'copyShare' }
    ]);
    await ok(run(s, [declare(id, { handle: null })]));
    expect(s.state.components[id].handles).toBeUndefined();
    // Coarser steps lose a value between them, though it is within the bounds.
    const coarse = await run(s, [declare(id, { handle: null, declaration: bounds(4, 8, { step: 2 }) })]);
    expect(coarse.error?.message).toMatch(/to a value it would no longer take \(4 to 8 in steps of 2\)/);
    await s.close();
  });

  it('names the placements a change would take a value from, and takes it only once asked to', async () => {
    const { s, id, a, b } = await studio();
    await ok(run(s, [declare(id), setShare(s, a, 8), setShare(s, b, 6), setShare(s, b, 8, 'desktop')]));
    const title = s.state.pages[s.state.site.homePageId].title;
    // A value kept while the placement shows its stacked layout is one too: it comes back with the split.
    await ok(run(s, [{ type: 'instance.setVariant', owner: home(s), nodeId: a, axis: 'layout', variant: 'stacked' } as EditOperation]));
    expect(controlLoss(s.state, s.state.components[id], 'copyShare')).toEqual({ placements: 2, places: [title], layouts: false });

    // One the author named in Layers is called that.
    const named = structuredClone(s.state);
    placed(named, b).name = 'Sidebar';
    expect(controlLoss(named, named.components[id], 'copyShare').places).toEqual([title, `Sidebar on ${title}`]);
    const narrower = declare(id, { declaration: bounds(5, 7) });
    const refused = await run(s, [narrower]);
    expect(refused.error?.message).toContain(`set on 2 placements (${title}) to a value it would no longer take`);
    const before = structuredClone([placed(s.state, a), placed(s.state, b)]);
    await ok(run(s, [{ ...narrower, clearValues: true }]));
    expect(share(s.state, a)).toBeUndefined();
    expect(placed(s.state, a).overrides?.row).toBeUndefined();
    // Only what no longer fits goes: the value that does stays.
    expect(placed(s.state, b).overrides?.row).toEqual({ base: { 'var:copyShare': 6 } });
    await ok(s.undo());
    expect([placed(s.state, a), placed(s.state, b)]).toEqual(before);
    expect(s.state.components[id].parts.row.variables!.copyShare.max).toBe(8);

    const remove = { type: 'component.removePartVariable' as const, definitionId: id, variable: 'copyShare' };
    expect((await run(s, [remove])).error?.message).toMatch(/“Copy width” is set on 2 placements/);
    expect((await run(s, [{ type: 'component.removePart', definitionId: id, partId: 'row' }])).error?.message).toMatch(
      /has the layout control “Copy width”, set on 2 placements/
    );
    await ok(run(s, [{ ...remove, clearValues: true }]));
    expect(s.state.components[id].parts.row.variables).toBeUndefined();
    expect(s.state.components[id].handles).toBeUndefined();
    expect(JSON.stringify(s.state.pages)).not.toContain('var:copyShare');
    await s.close();
  });

  it('clears what the items of a list set for a control on a repeated part', async () => {
    const state = createStarterState('blank', 'List', false);
    const made = applyOperations(state, [{ type: 'component.createCode', name: 'Rows', source: '<p>Rows</p>' }]);
    const id = (made.results[0] as { definitionId: string }).definitionId;
    const s = structuredClone(made.state);
    s.components[id].parts.card = {
      nodeId: 'card',
      label: 'Card',
      list: 'rows',
      variables: { depth: bounds(1, 4, { default: 1, css: '--depth', variants: undefined }) }
    };
    const owner: OwnerRef = { kind: 'page', id: s.site.homePageId };
    const put = applyOperations(s, [{ type: 'node.insert', owner, parentId: null, definitionId: id } as EditOperation]);
    const nodeId = (put.results[0] as { nodeId: string }).nodeId;
    const next = structuredClone(put.state);
    placed(next, nodeId).itemOverrides = {
      card: { list: 'rows', items: { one: { base: { 'var:depth': 4 } }, two: { base: { 'var:depth': 2 } } } }
    } as unknown as InstanceNode['itemOverrides'];
    expect(controlLoss(next, next.components[id], 'depth').placements).toBe(1);
    // A value the site already ignores has nothing to lose to new bounds.
    const ignored = structuredClone(next);
    (placed(ignored, nodeId).itemOverrides!.card.items.one.base as Record<string, unknown>)['var:depth'] = 9;
    expect(controlLoss(ignored, ignored.components[id], 'depth', bounds(1, 3, { default: 1, css: '--depth' })).placements).toBe(0);
    const after = applyOperations(next, [
      {
        type: 'component.setPartVariable',
        definitionId: id,
        partId: 'card',
        variable: 'depth',
        declaration: { css: '--depth', kind: 'number', label: 'Depth', min: 1, max: 3, default: 1 },
        clearValues: true
      }
    ]).state;
    expect(placed(after, nodeId).itemOverrides?.card).toEqual({ list: 'rows', items: { two: { base: { 'var:depth': 2 } } } });
  });
});

describe('what a layout control is held to', () => {
  it('refuses parts, bounds and options the component does not have', async () => {
    const { s, id } = await studio();
    const message = async (patch: Partial<SetControl>) => (await run(s, [declare(id, patch)])).error?.message;
    expect(await message({ partId: 'sidebar' })).toMatch(/has no part "sidebar"/);
    expect(await message({ declaration: bounds(8, 5) })).toMatch(/needs a min below its max/);
    expect(await message({ declaration: bounds(5, 8, { default: 9 }) })).toMatch(/default that is not one of its values/);
    expect(await message({ declaration: bounds(5, 12) })).toMatch(/a split of 12 takes 1 to 11/);
    expect(await message({ declaration: bounds(5, 8, { variants: { layout: ['wide'] } }) })).toMatch(/names the layout "wide"/);
    expect(await message({ declaration: bounds(5, 8, { css: '--so-space' }) })).toMatch(/never --so-/);
    for (const between of [
      ['copy', 'picture'],
      ['copy', 'copy']
    ])
      expect(await message({ handle: { ...CONTROL.handle!, between } as SetControl['handle'] })).toMatch(
        /two different parts of the component/
      );
    expect(s.state.components[id].parts.row.variables).toBeUndefined();
    await s.close();
  });

  it('refuses a control its saved code does not set or read, and code that stops doing so', async () => {
    const { s, id, a } = await studio();
    const unread = await run(s, [declare(id, { declaration: bounds(5, 8, { css: '--aside-share' }) })]);
    expect(unread.error?.message).toMatch(/isn't ready for that layout control/);
    expect(unread.error?.message).toContain('--aside-share');
    await ok(run(s, [declare(id), setShare(s, a, 8)]));
    const update = (source: string): EditOperation => ({
      type: 'component.updateSource',
      definitionId: id,
      source,
      expectedHash: sourceHash(s.state.components[id].source!)
    });
    const gone = await run(s, [update(SOURCE.replaceAll('--copy-share', '--other-share'))]);
    expect(gone.error?.message).toContain('--copy-share');
    const noAside = await run(s, [
      update(SOURCE.replace('class={[\'intro-aside\', so_o?.aside]} data-so-part="aside"', 'class="intro-aside"'))
    ]);
    expect(noAside.error?.message).toMatch(/canvas handle “Copy and aside” needs the code to give its part “Aside” the placement's class/);
    // A handle offered for some options only is held to its parts as well.
    await ok(run(s, [declare(id, { handle: { ...CONTROL.handle!, variants: { layout: ['split'] } } as SetControl['handle'] })]));
    expect((await run(s, [update(SOURCE.replace(', so_o?.aside', '').replace(' data-so-part="aside"', ''))])).error?.message).toMatch(
      /canvas handle “Copy and aside” needs/
    );
    // New CSS and the control written as it land together, whichever the batch holds first.
    const renamed = SOURCE.replaceAll('--copy-share', '--text-share');
    await ok(run(s, [declare(id, { declaration: bounds(5, 8, { css: '--text-share' }) }), update(renamed)]));
    expect(share(s.state, a)).toBe(8);
    await s.close();
  });

  it('holds a file edited outside the app to them too, and takes it once its CSS is back', async () => {
    const { s, id } = await studio();
    await ok(run(s, [declare(id)]));
    const path = s.state.components[id].sourcePath!;
    const file = join(s.dir, path);
    const kept = readFileSync(file, 'utf8');
    writeFileSync(file, kept.replaceAll('--copy-share', '--other-share'));
    const refused = await s.reloadChanged([path]);
    expect(refused.ok).toBe(false);
    const refusals = () => s.refusedSourceDiagnostics().map((d) => d.message);
    expect(refusals()).toEqual([expect.stringContaining('--copy-share')]);
    expect(s.state.components[id].source).toBe(kept);
    const edited = kept.replace('gap: 24px', 'gap: 32px');
    writeFileSync(file, edited);
    expect((await s.reloadChanged([path])).ok).toBe(true);
    expect(s.state.components[id].source).toBe(edited);
    expect(s.state.components[id].parts.row.variables?.copyShare).toEqual(CONTROL.declaration);
    // So is the declaration, edited in the component's own document with its code left alone.
    const doc = join(s.dir, componentDocPath(id));
    const declared = readFileSync(doc, 'utf8');
    writeFileSync(doc, declared.replace('"--copy-share"', '"--no-such-share"'));
    const unread = await s.reloadChanged([componentDocPath(id)]);
    expect(unread.message).toMatch(/The edited layout controls for "Studio intro" have problems, so they were not loaded/);
    expect(unread.message).toContain('--no-such-share');
    expect(s.state.components[id].parts.row.variables?.copyShare.css).toBe('--copy-share');
    writeFileSync(doc, declared.replace('"Copy width"', '"Text width"'));
    expect((await s.reloadChanged([componentDocPath(id)])).ok).toBe(true);
    expect(s.state.components[id].parts.row.variables?.copyShare.label).toBe('Text width');
    expect(refusals()).toEqual([]);
    await s.close();
  });

  it('reads a part only the script takes the class of as shown', () => {
    const def = {
      kind: 'code',
      parts: {
        root: { nodeId: 'root', label: 'Root' },
        row: { nodeId: 'row', label: 'Row', variables: { copyShare: CONTROL.declaration } }
      }
    } as unknown as ComponentDefinition;
    const gives = expect.stringMatching(/“Copy width” needs the code to give its part “Row” the placement's class/);
    const css = '<style>.row { --copy-share: 6; width: calc(var(--copy-share) * 1%); }</style>';
    const problems = (source: string, d = def) => sourceProblems(source, d, codeContractNamesNow(source)!);
    const aliased = '<script>let { so_o } = $props(); const row = so_o?.row;</script><div class={row}></div>';
    expect(problems(aliased + css)).toEqual([]);
    expect(problems(`<div class="row"></div>${css}`)).toEqual([gives]);
    // Marked for the canvas alone, or named in a comment, the part takes no value a placement sets.
    expect(problems(`<!-- class={so_o?.row} --><div class="row" data-so-part="row"></div>${css}`)).toEqual([gives]);
    expect(problems(`<script>// so_o?.row</script><div class="row"></div>${css}`)).toEqual([gives]);
    // Set without being read, or read without being set, each is its own problem.
    expect(problems(`${aliased}<style>.row { --copy-share: 6; }</style>`)).toEqual([expect.stringContaining('never reads')]);
    expect(problems(`${aliased}<style>.row { width: var(--copy-share); }</style>`)).toEqual([expect.stringContaining('never sets')]);
    // The whole component's value arrives in its class.
    const whole = structuredClone(def);
    whole.parts.root.variables = whole.parts.row.variables;
    delete whole.parts.row.variables;
    expect(problems(`<div></div>${css}`, whole)).toEqual([expect.stringMatching(/outermost element/)]);
    expect(problems(`<script>let { class: cls } = $props();</script><div class={cls}></div>${css}`, whole)).toEqual([]);
    for (const read of ['props.class', "props['class']"])
      expect(problems(`<script>let props = $props();</script><div class={${read}}></div>${css}`, whole)).toEqual([]);
    const chosen = "let { so_o, href } = $props(); const row = href.startsWith('https://') ? so_o?.row : '';";
    expect(problems(`<script>${chosen}</script><div class={row}></div>${css}`)).toEqual([]);
  });

  it('asks nothing of a theme’s own code, which its release is held to, or of code with no control', async () => {
    const def = {
      id: 'x',
      kind: 'code',
      owner: 'project',
      source: '<div></div>',
      parts: {
        root: { nodeId: 'root', label: 'Root' },
        row: { nodeId: 'row', label: 'Row', variables: { copyShare: CONTROL.declaration } }
      }
    } as unknown as ComponentDefinition;
    expect(await newControlProblems(undefined, def)).not.toEqual([]);
    expect(await newControlProblems(def, def)).toEqual([]);
    // Code that can't be parsed is still held to its stylesheet.
    const broken = { ...def, source: '<div class={' } as ComponentDefinition;
    expect(await newControlProblems(undefined, broken)).toEqual(expect.arrayContaining([expect.stringContaining('never sets')]));
    expect(await newControlProblems(undefined, { ...def, owner: 'theme' })).toEqual([]);
    const found = await checkSvelteSource(SOURCE.replace(' data-so-part="aside"', '').replace(', so_o?.aside', ''), {
      contract: { parts: { root: { nodeId: 'root', label: 'Root' }, aside: { nodeId: 'aside', label: 'Aside' } }, slots: {}, filled: [] }
    });
    expect(found.filter((p) => p.severity === 'error')).toEqual([]);
  });

  it('is for the project’s own code: a theme’s component and a design are refused, and so is anyone without Developer mode', async () => {
    const { s, id } = await studio();
    const theirs = Object.values(s.state.components).find((d) => d.owner !== 'project' && d.kind === 'code');
    const themed = structuredClone(s.state);
    themed.components[id] = { ...themed.components[id], owner: 'theme' } as ComponentDefinition;
    expect(() => applyOperations(themed, [declare(id)])).toThrow();
    if (theirs) expect(() => applyOperations(s.state, [declare(theirs.id)])).toThrow();
    const design = structuredClone(s.state);
    design.components[id] = { ...design.components[id], kind: 'managed' } as ComponentDefinition;
    expect(() => applyOperations(design, [declare(id)])).toThrow(/only a code component declares layout controls/);
    await ok(run(s, [declare(id)]));
    for (const op of [declare(id), { type: 'component.removePartVariable' as const, definitionId: id, variable: 'copyShare' }]) {
      const off = await run(s, [op], { codeAllowed: false });
      expect(off.ok).toBe(false);
      expect(off.error?.message).toMatch(/Developer mode/);
    }
    await s.close();
  });
});

describe('the assistant on a code component', () => {
  it('reads its controls and declares one in the component’s own run, and nothing beyond that component', async () => {
    let id = '';
    // The component as this run finds it has no layout options to name.
    const { variants: _options, ...declaration } = CONTROL.declaration;
    let read: { layoutControls?: unknown[]; revision: number } = { revision: 0 };
    let denied: { error?: { message?: string } } = {};
    const resultOf = (req: { items: unknown[] }) => JSON.parse((req.items.at(-1) as { content: string }).content);
    const env = await setup(
      [
        () => [call('c1', 'apply_operations', { expectedRevision: env.session.revision, operations: [declare(id, { declaration })] })],
        () => [call('c2', 'read_source', { definitionId: id })],
        (req) => {
          read = resultOf(req);
          return [
            call('c3', 'apply_operations', {
              expectedRevision: read.revision,
              operations: [{ type: 'component.removePart', definitionId: id, partId: 'aside' }]
            })
          ];
        },
        (req) => {
          denied = resultOf(req);
          return finish('Added the control.');
        }
      ],
      { codeEnabled: true }
    );
    const made = await env.session.apply(
      { operations: [{ type: 'component.createCode', name: 'Studio intro', source: SOURCE, properties: PROPERTIES }] },
      { label: 'Add', source: 'user' }
    );
    id = made.results![0].definitionId as string;
    await env.run('Let clients drag the divider', { component: { id, name: 'Studio intro' } });
    expect(env.session.state.components[id].parts.row.variables?.copyShare).toEqual(declaration);
    expect(read.layoutControls).toEqual([{ partId: 'row', variable: 'copyShare', declaration, handle: CONTROL.handle }]);
    expect(denied.error).toBeDefined();
    expect(env.session.state.components[id].parts.aside).toBeDefined();
  });

  it('asks the author before it clears what placements set, naming them, and clears nothing they keep', async () => {
    let id = '';
    let nodeId = '';
    let kept: { error?: { message?: string } } = {};
    const { variants: _options, ...declaration } = CONTROL.declaration;
    const remove = { type: 'component.removePartVariable', definitionId: '', variable: 'copyShare', clearValues: true };
    const send = (callId: string, operations: unknown[]) => [
      call(callId, 'apply_operations', { expectedRevision: env.session.revision, operations })
    ];
    const env = await setup(
      [
        () => send('c1', [declare(id, { declaration: { ...declaration, max: 7 }, clearValues: true })]),
        (req) => {
          kept = JSON.parse((req.items.at(-1) as { content: string }).content);
          return send('c2', [{ ...remove, definitionId: id }]);
        },
        () => finish('Removed it.')
      ],
      { codeEnabled: true }
    );
    const apply = (operations: EditOperation[]) => ok(env.session.apply({ operations }, { label: 'Set up', source: 'user' }));
    id = (await apply([{ type: 'component.createCode', name: 'Studio intro', source: SOURCE, properties: PROPERTIES }])).results![0]
      .definitionId as string;
    const insert = { type: 'node.insert', owner: home(env.session), parentId: null, definitionId: id } as EditOperation;
    nodeId = (await apply([declare(id, { declaration }), insert])).results![1].nodeId as string;
    await apply([setShare(env.session, nodeId, 8)]);
    const page = env.session.state.pages[env.session.state.site.homePageId].title;
    const asked = () =>
      env.events
        .flatMap((e) => e.message?.questions ?? [])
        .filter((q) => q.answered === undefined)
        .at(-1);
    const answered = new Set<string>();
    const question = async () => {
      await vi.waitFor(() => expect(asked()?.id && !answered.has(asked()!.id!)).toBe(true), { timeout: 5000, interval: 10 });
      answered.add(asked()!.id!);
      return asked()!;
    };
    const pending = env.run('Remove the divider', { component: { id, name: 'Studio intro' } });
    const first = await question();
    expect(first.text).toBe('Clear what placements set for “Copy width”?');
    expect(first.detail).toContain(`It is set on 1 placement (${page})`);
    expect(first.choices).toEqual([CONTROL_VALUES_KEEP, CONTROL_VALUES_CLEAR]);
    const runId = env.events.find((e) => e.runId)!.runId!;
    env.orch.answer(runId, first.id!, CONTROL_VALUES_KEEP);
    const second = await question();
    expect(kept.error?.message).toMatch(/the author chose to keep/);
    expect(share(env.session.state, nodeId)).toBe(8);
    expect(env.session.state.components[id].parts.row.variables).toBeDefined();
    env.orch.answer(runId, second.id!, CONTROL_VALUES_CLEAR);
    await pending;
    expect(share(env.session.state, nodeId)).toBeUndefined();
    expect(env.session.state.components[id].parts.row.variables).toBeUndefined();
  });

  it('weighs no batch that stops before the clearing, so a font it waits for brings nothing past the question', async () => {
    const { s, id, a } = await studio();
    await ok(run(s, [declare(id), setShare(s, a, 8)]));
    const asked: string[] = [];
    const host = { revision: () => 1, confirm: async (q: string) => (asked.push(q), CONTROL_VALUES_CLEAR) } as unknown as ToolHost;
    const clear = { type: 'component.removePartVariable', definitionId: id, variable: 'copyShare', clearValues: true } as EditOperation;
    const font = { type: 'token.set', token: 'font.body', value: 'No Such Family' } as unknown as EditOperation;
    const refused = await confirmControlClearing([font, clear], s.state, host, 1);
    expect(JSON.stringify(refused)).toContain('in a batch of its own');
    expect(asked).toEqual([]);
    expect(await confirmControlClearing([clear], s.state, host, 1)).toBeNull();
    expect(asked).toEqual(['Clear what placements set for “Copy width”?']);
    await s.close();
  });

  it('is kept to the component it was opened on', async () => {
    const { s, id } = await studio();
    const other = (await ok(run(s, [{ type: 'component.createCode', name: 'Other', source: SOURCE }]))).results![0].definitionId as string;
    const authority = authorityFor(null, null, { id, name: 'Studio intro' });
    const reason = (op: EditOperation) => checkAuthority(s.state, [op], authority);
    expect(reason(declare(id))).toBeNull();
    expect(reason(declare(other))).not.toBeNull();
    const remove = { type: 'component.removePartVariable' as const, variable: 'copyShare' };
    await ok(run(s, [declare(id), declare(other, { declaration: bounds(5, 8, { variants: undefined }) })]));
    expect(reason({ ...remove, definitionId: id })).toBeNull();
    expect(reason({ ...remove, definitionId: other })).not.toBeNull();
    await s.close();
  });
});

describe('the Layout tab’s form', () => {
  const def = {
    id: 'proj.intro',
    kind: 'code',
    parts: {
      root: { nodeId: 'root', label: 'Component' },
      row: {
        nodeId: 'row',
        label: 'Row',
        variables: { copyShare: { ...CONTROL.declaration, presets: [{ value: 6, label: 'Even' }], variants: { layout: ['split'] } } }
      },
      copy: { nodeId: 'copy', label: 'Copy' },
      aside: { nodeId: 'aside', label: 'Aside' }
    },
    handles: [{ ...CONTROL.handle, part: 'row', variable: 'copyShare', variants: { layout: ['split', 'stacked'] } }],
    variantAxes: { layout: { label: 'Layout', default: 'split', options: { split: { label: 'Split' }, stacked: { label: 'Stacked' } } } }
  } as unknown as ComponentDefinition;

  it('saves a control it opens unchanged as it was', () => {
    const draft = controlDraft(def, 'copyShare', SOURCE)!;
    expect(controlProblems(def, draft)).toEqual({});
    const op = controlOperation(def, draft);
    expect(op.declaration).toEqual(def.parts.row.variables!.copyShare);
    expect({ ...op.handle, part: op.partId, variable: op.variable }).toEqual(def.handles![0]);
    // The handle's own options are its own, whatever the control is offered for.
    expect(controlOperation(def, { ...draft, variants: {} }).handle).toMatchObject({ variants: { layout: ['split', 'stacked'] } });
    expect(controlOperation(def, { ...draft, handleVariants: { layout: [] } }).handle).not.toHaveProperty('variants');
    // A handle that goes by the control's name follows a new one; one with a name of its own keeps it.
    expect(controlOperation(def, { ...draft, label: 'Text' }).handle?.label).toBe('Copy and aside');
    expect(controlOperation(def, { ...draft, label: 'Text', handleLabel: '' }).handle?.label).toBe('Text');
    const same = { ...def, handles: [{ ...def.handles![0], label: 'Copy width' }] } as ComponentDefinition;
    expect(controlOperation(same, { ...controlDraft(same, 'copyShare', SOURCE)!, label: 'Text' }).handle?.label).toBe('Text');
    expect(declaredControls(def).map((c) => handleWords(def, c.handle))).toEqual(['Divider between Copy and Aside']);
  });

  it('suggests the property the code sets, makes the ID from the name, and says what is wrong beside its field', () => {
    const bare = { ...def, parts: { ...def.parts, row: { nodeId: 'row', label: 'Row' } }, handles: undefined } as ComponentDefinition;
    expect(unusedProperties(SOURCE, bare)).toEqual(['--copy-share']);
    expect(unusedProperties(SOURCE, def)).toEqual([]);
    // Where the code starts it, unless its rules differ or work it out.
    expect(codeStart(SOURCE, '--copy-share')).toBe(6);
    expect(codeStart('<style>.a { --x: 1; } .b { --x: 2 }</style>', '--x')).toBeNull();
    expect(codeStart('<style>.a { --x: calc(1 + 1); --y: 3 }</style>', '--x')).toBeNull();
    const draft = { ...newControl(bare, SOURCE), label: 'Copy width', min: '5', max: '8', start: '6' };
    expect(draft.css).toBe('--copy-share');
    expect(controlProblems(bare, draft)).toEqual({});
    expect(controlId(bare, draft)).toBe('copyWidth');
    expect(controlProblems(bare, newControl(bare, ''))).toMatchObject({
      label: expect.any(String),
      css: expect.any(String),
      min: expect.any(String)
    });
    expect(controlProblems(bare, { ...draft, max: '4' }).max).toBe('Must be more than the smallest.');
    expect(controlProblems(bare, { ...draft, start: '9' }).start).toBe('Use one of its values, from 5 to 8.');
    const split = { ...draft, handle: 'split' as const, first: 'copy', second: 'aside' };
    expect(controlProblems(bare, split)).toEqual({});
    expect(controlProblems(bare, { ...split, second: 'copy' }).second).toBe('Choose two different parts.');
    expect(controlProblems(bare, { ...split, max: '12' }).max).toBe('Leave the other part some room: 11 at most.');
  });
});
