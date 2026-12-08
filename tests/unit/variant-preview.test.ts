/**
 * An option of a design shown on the canvas before it is chosen or saved (lib/variant-preview, #4595): what the page is
 * told for it, the one-at-a-time way options pointed at reach the page, the options an open list keeps worked out, and a
 * choice kept on the page until its save shows.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InstanceNode, ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { installComponent, makeInstance } from '@engine/install';
import { tok } from '@catalogue/dsl';
import { placementCss } from '@generator/style-rules';
import {
  ANSWER_WAIT_MS,
  HOLD_MS,
  KEPT_OPTIONS,
  VariantPicker,
  replayHolds,
  setVariantPreviewSink,
  variantReply,
  variantShow,
  type VariantContext,
  type VariantShow
} from '../../src/renderer/src/lib/variant-preview';
import { foundationDesign, type DesignSpec } from './fixtures/packs';

const fresh = () => createStarterState('business', 'Test Studio', false);
const home = (s: ProjectState) => s.pages[s.site.homePageId];
const owner = (s: ProjectState) => ({ kind: 'page' as const, id: s.site.homePageId });

/** A card grid with a tone axis styling its root and a layout axis styling its grid (and one that hides it). */
const GRID: DesignSpec = {
  componentId: 'cards.grid',
  name: 'Cards',
  properties: {},
  parts: { root: { nodeId: 'root', label: 'Cards' }, grid: { nodeId: 'grid', label: 'Card grid' } },
  variantAxes: {
    tone: {
      label: 'Tone',
      default: 'default',
      options: {
        default: { label: 'Default' },
        inverse: { label: 'Dark', styles: { root: { base: { background: tok('color.inverse') } } } }
      }
    },
    layout: {
      label: 'Layout',
      default: 'default',
      options: {
        default: { label: 'Three columns' },
        'two-columns': { label: 'Two columns', styles: { grid: { desktop: { columns: 2 } } } },
        none: { label: 'No grid', styles: { grid: { base: { hidden: true } } } }
      }
    }
  },
  build: (b) =>
    b.el('root', 'section', { name: 'Cards' }, [
      b.el('grid', 'ul', { name: 'Card grid', styles: { base: { layout: 'grid', columns: 1 }, desktop: { columns: 3 } } }, [])
    ])
};
const GRID_KEY = 'so-foundation-cards-grid';

function placeGrid(s: ProjectState, variants?: Record<string, string>): InstanceNode {
  const def = structuredClone(foundationDesign(GRID));
  s.components[def.id] = def;
  const node = makeInstance(def, {}, variants);
  home(s).nodes[node.id] = node;
  home(s).rootIds.push(node.id);
  return node;
}

describe('what the page is told for an option', () => {
  it('names the axis’s classes and every place that carries them: the placement’s root and the nodes an option styles', () => {
    const s = fresh();
    const n = placeGrid(s);
    const layout = variantShow(s, { owner: owner(s), nodeId: n.id, axis: 'layout' }, 'two-columns');
    expect(layout).toEqual({
      prefix: `${GRID_KEY}--layout-`,
      cls: `${GRID_KEY}--layout-two-columns`,
      refs: [
        { owner: owner(s), instancePath: [], nodeId: n.id },
        { owner: owner(s), instancePath: [n.id], nodeId: 'grid' }
      ]
    });
    // An option that styles nothing still names every place the axis's class is on: the one it replaces may style them.
    expect(variantShow(s, { owner: owner(s), nodeId: n.id, axis: 'layout' }, 'default')?.refs).toEqual(layout?.refs);
    // Tone styles only the root, which carries every axis's class.
    expect(variantShow(s, { owner: owner(s), nodeId: n.id, axis: 'tone' }, 'inverse')?.refs).toEqual([
      { owner: owner(s), instancePath: [], nodeId: n.id }
    ]);
  });

  it('shows nothing early for code, an axis a property sets, an option the design lacks, or a design edited everywhere', () => {
    const s = fresh();
    const n = placeGrid(s);
    const code = makeInstance(s.components[installComponent(s, 'features.grid')], {});
    home(s).nodes[code.id] = code;
    expect(variantShow(s, { owner: owner(s), nodeId: code.id, axis: 'layout' }, 'two-columns')).toBeNull();
    expect(variantShow(s, { owner: owner(s), nodeId: n.id, axis: 'layout' }, 'five-columns')).toBeNull();
    expect(variantShow(s, { owner: owner(s), nodeId: n.id, axis: 'size' }, 'default')).toBeNull();
    expect(variantShow(s, { owner: { kind: 'component', id: 'x' }, nodeId: n.id, axis: 'layout' }, 'two-columns')).toBeNull();
    (n.variants as Record<string, unknown>) = { layout: { $prop: 'layout' } };
    expect(variantShow(s, { owner: owner(s), nodeId: n.id, axis: 'layout' }, 'two-columns')).toBeNull();
  });

  it('waits for the save where the placement’s own styles would write something else with the option', () => {
    const s = fresh();
    const n = placeGrid(s);
    // Shown again over an option that hides the grid: written only while that option is chosen.
    n.overrides = { grid: { base: { hidden: false, layout: 'stack' } } };
    expect(placementCss(s, { ...n, variants: { layout: 'none' } })).not.toBe(placementCss(s, n));
    expect(variantShow(s, { owner: owner(s), nodeId: n.id, axis: 'layout' }, 'none')).toBeNull();
    // Styles of its own that write the same either way leave the option to show early.
    n.overrides = { root: { base: { paddingBlock: '2rem' } } };
    expect(variantShow(s, { owner: owner(s), nodeId: n.id, axis: 'layout' }, 'none')?.cls).toBe(`${GRID_KEY}--layout-none`);
  });
});

describe('an open list of options', () => {
  type Call = ['show', string, number, VariantShow, boolean] | ['handoff', string, number, number] | ['clear', string, number];
  let calls: Call[];
  let state: ProjectState;
  let node: InstanceNode;
  let ctx: VariantContext;
  let accept: boolean;
  const target = () => ({ owner: owner(state), nodeId: node.id, axis: 'layout' });
  const picker = () => new VariantPicker(target(), () => ctx);
  const shows = () => calls.filter((c) => c[0] === 'show') as Array<['show', string, number, VariantShow, boolean]>;

  beforeEach(() => {
    vi.useFakeTimers();
    state = fresh();
    node = placeGrid(state);
    ctx = { state, view: 'home', quiet: false, workspace: 'w1' };
    calls = [];
    accept = true;
    setVariantPreviewSink({
      show: (id, seq, show, hold) => (calls.push(['show', id, seq, show, hold]), accept),
      handoff: (id, seq, revision) => void calls.push(['handoff', id, seq, revision]),
      clear: (id, seq) => void calls.push(['clear', id, seq])
    });
  });
  afterEach(() => {
    setVariantPreviewSink(null);
    vi.useRealTimers();
  });

  it('sends one option at a time, with only the latest pointed at waiting behind it', () => {
    const p = picker();
    p.point('two-columns');
    p.point('none');
    p.point('default');
    expect(shows().map((c) => c[3].cls)).toEqual([`${GRID_KEY}--layout-two-columns`]);
    // The page's answer to the first: the latest pointed at goes next, the one passed over never does.
    variantReply({ id: shows()[0][1], answer: shows()[0][2] });
    expect(shows().map((c) => c[3].cls)).toEqual([`${GRID_KEY}--layout-two-columns`, `${GRID_KEY}--layout-default`]);
    // An answer to an option no longer on its way sends nothing, even with one waiting.
    p.point('none');
    variantReply({ id: shows()[0][1], answer: shows()[0][2] });
    expect(shows()).toHaveLength(2);
    variantReply({ id: shows()[1][1], answer: shows()[1][2] });
    expect(
      shows()
        .map((c) => c[3].cls)
        .at(-1)
    ).toBe(`${GRID_KEY}--layout-none`);
    p.close();
  });

  it('sends the next anyway when the page never answers', () => {
    const p = picker();
    p.point('two-columns');
    p.point('none');
    expect(shows()).toHaveLength(1);
    vi.advanceTimersByTime(ANSWER_WAIT_MS);
    expect(shows().map((c) => c[3].cls)).toEqual([`${GRID_KEY}--layout-two-columns`, `${GRID_KEY}--layout-none`]);
    p.close();
  });

  it('works an option out once while the project and page are the same, and again once either changes', () => {
    const p = picker();
    const first = p.plan('two-columns');
    expect(p.plan('two-columns')).toBe(first);
    ctx = { ...ctx, view: 'about' };
    expect(p.plan('two-columns')).not.toBe(first);
    const again = p.plan('two-columns');
    ctx = { ...ctx, state: structuredClone(state) };
    expect(p.plan('two-columns')).not.toBe(again);
    p.close();
  });

  it('keeps a bounded number of options worked out', () => {
    const p = picker();
    const kept = p.plan('two-columns');
    // Options the design lacks are worked out (to nothing) and kept too: enough of them push the first out.
    for (let i = 0; i < KEPT_OPTIONS; i++) p.plan(`missing-${i}`);
    expect(p.plan('two-columns')).not.toBe(kept);
    p.close();
  });

  it('takes the option pointed at off the page as the list closes, and then sends nothing', () => {
    const p = picker();
    p.point('two-columns');
    const [, id, seq] = shows()[0];
    p.close();
    expect(calls.at(-1)).toEqual(['clear', id, seq]);
    p.point('none');
    vi.advanceTimersByTime(ANSWER_WAIT_MS);
    expect(shows()).toHaveLength(1);
  });

  it('shows nothing early while the AI changes the project', () => {
    ctx = { ...ctx, quiet: true };
    const p = picker();
    p.point('two-columns');
    expect(shows()).toHaveLength(0);
    p.close();
  });

  it('keeps a choice on the page before the one pointed at comes off, and hands it to its save’s revision', async () => {
    const p = picker();
    p.point('none');
    const hoverSeq = shows()[0][2];
    let answer!: (r: unknown) => void;
    const saved = p.choose('two-columns', () => new Promise((r) => (answer = r)));
    const hold = shows()[1];
    expect(hold[4]).toBe(true);
    expect(hold[3].cls).toBe(`${GRID_KEY}--layout-two-columns`);
    // The choice shows before the option pointed at comes off: never the option the page had between them.
    expect(calls.findIndex((c) => c[0] === 'show' && c[4])).toBeLessThan(calls.findIndex((c) => c[0] === 'clear'));
    expect(calls.find((c) => c[0] === 'clear')?.[2]).toBe(hoverSeq);
    answer({ ok: true, revision: 41 });
    await saved;
    expect(calls.at(-1)).toEqual(['handoff', hold[1], hold[2], 41]);
    p.close();
    // Closing the list leaves the choice on the page.
    expect(calls.filter((c) => c[0] === 'clear' && c[1] === hold[1])).toHaveLength(0);
    // A page that reloads is told to keep it, handed to the same revision, while the project chooses it.
    node.variants = { layout: 'two-columns' };
    calls = [];
    replayHolds({ state, revision: 41, workspaceKey: 'w1' });
    expect(calls).toEqual([
      ['show', hold[1], hold[2], hold[3], true],
      ['handoff', hold[1], hold[2], 41]
    ]);
    // A canvas that cannot take it yet keeps it for the next page that can.
    accept = false;
    replayHolds({ state, revision: 41, workspaceKey: 'w1' });
    accept = true;
    calls = [];
    replayHolds({ state, revision: 41, workspaceKey: 'w1' });
    expect(calls.map((c) => c[0])).toEqual(['show', 'handoff']);
    // Once the page lets it go it is told no more.
    variantReply({ id: hold[1], done: hold[2] });
    calls = [];
    replayHolds({ state, revision: 41, workspaceKey: 'w1' });
    expect(calls).toEqual([]);
  });

  it('lets a choice go that the project no longer makes when a page reloads (an Undo since)', async () => {
    const p = picker();
    await p.choose('two-columns', () => Promise.resolve({ ok: true, revision: 5 }));
    // A project the editor has not yet had the save from is no word on it: kept and told.
    node.variants = {};
    calls = [];
    replayHolds({ state, revision: 4, workspaceKey: 'w1' });
    expect(calls.map((c) => c[0])).toEqual(['show', 'handoff']);
    // One that has the save and chooses another option since: let go.
    calls = [];
    replayHolds({ state, revision: 6, workspaceKey: 'w1' });
    expect(calls).toEqual([]);
    node.variants = { layout: 'two-columns' };
    replayHolds({ state, revision: 6, workspaceKey: 'w1' });
    expect(calls).toEqual([]);
  });

  it('lets a choice go when a page of another project loads', async () => {
    const p = picker();
    await p.choose('two-columns', () => Promise.resolve({ ok: true, revision: 5 }));
    node.variants = { layout: 'two-columns' };
    calls = [];
    // Another opening, its revision short of the save: still no word on this project's choice.
    replayHolds({ state, revision: 2, workspaceKey: 'w2' });
    expect(calls).toEqual([]);
    replayHolds({ state, revision: 2, workspaceKey: 'w1' });
    expect(calls).toEqual([]);
    p.close();
    p.close();
  });

  it('takes a choice off the page when its save is refused, fails, or never answers', async () => {
    const p = picker();
    await p.choose('two-columns', () => Promise.resolve(null));
    const refused = shows()[0];
    expect(calls.at(-1)).toEqual(['clear', refused[1], refused[2]]);
    await p.choose('none', () => Promise.reject(new Error('gone'))).catch(() => undefined);
    await Promise.resolve();
    expect(calls.at(-1)).toEqual(['clear', shows()[1][1], shows()[1][2]]);
    void p.choose('default', () => new Promise(() => undefined));
    vi.advanceTimersByTime(HOLD_MS);
    expect(calls.at(-1)).toEqual(['clear', shows()[2][1], shows()[2][2]]);
    node.variants = { layout: 'default' };
    calls = [];
    replayHolds({ state, revision: 41, workspaceKey: 'w1' });
    expect(calls).toEqual([]);
    // A save that throws as it is sent takes its choice off too, and the error reaches the caller.
    expect(() =>
      p.choose('two-columns', () => {
        throw new Error('refused');
      })
    ).toThrow('refused');
    for (let i = 0; i < 5; i++) await Promise.resolve();
    expect(shows()).toHaveLength(1);
    expect(calls.at(-1)).toEqual(['clear', shows()[0][1], shows()[0][2]]);
    p.close();
  });

  it('saves a choice that cannot show early all the same, and keeps nothing for it', async () => {
    accept = false;
    const p = picker();
    const saved = await p.choose('two-columns', () => Promise.resolve({ ok: true, revision: 3 }));
    expect(saved).toEqual({ ok: true, revision: 3 });
    expect(calls.filter((c) => c[0] === 'handoff')).toHaveLength(0);
    accept = true;
    node.variants = { layout: 'two-columns' };
    calls = [];
    replayHolds({ state, revision: 41, workspaceKey: 'w1' });
    expect(calls).toEqual([]);
    p.close();
  });
});
