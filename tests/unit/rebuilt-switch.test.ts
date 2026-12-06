/**
 * Switching placements from a theme component to the design rebuilt from it (#3479): every placement the author can
 * change is listed with what carries over and what can't, one or all of them switch in one batch, and one Undo puts
 * every one back with the theme's original still installed.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { InstanceNode, OwnerRef, ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@engine/apply';
import { placementKey, switchBatch, switchProblem, switchRows } from '@engine/rebuilt-switch';
import { ProjectSession } from '../../src/main/project/session';

const byComponent = (s: ProjectState, componentId: string) => Object.values(s.components).find((d) => d.componentId === componentId)!.id;
const page = (s: ProjectState, title: string): OwnerRef => ({ kind: 'page', id: Object.values(s.pages).find((p) => p.title === title)!.id });
const placed = (s: ProjectState, owner: OwnerRef, definitionId: string) => {
  const tree = owner.kind === 'page' ? s.pages[owner.id] : s.components[owner.id].tree!;
  return Object.values(tree.nodes).find((n): n is InstanceNode => n.kind === 'instance' && n.definitionId === definitionId)!;
};

/**
 * The business starter, whose call to action is placed on Home and About, with a design rebuilt from it as Make it my
 * own records one: it has the heading, lead and first button's words, and no eyebrow or second button.
 */
function project() {
  const s = createStarterState('business', 'Acme', false);
  const cta = byComponent(s, 'cta.banner');
  const r = applyOperations(s, [
    {
      type: 'component.upsert',
      name: 'My call to action',
      insertAs: 'section',
      rebuiltFrom: cta,
      properties: {
        heading: { type: 'string', label: 'Heading', default: 'Hello' },
        lead: { type: 'string', label: 'Lead', default: '' },
        primaryLabel: { type: 'string', label: 'Button', default: 'Go' }
      },
      nodes: [
        { kind: 'element', id: 'root', tag: 'section', children: ['heading', 'lead', 'button'] },
        { kind: 'text', id: 'heading', tag: 'h2', text: { $prop: 'heading' } },
        { kind: 'text', id: 'lead', tag: 'p', text: { $prop: 'lead' } },
        { kind: 'text', id: 'button', tag: 'p', text: { $prop: 'primaryLabel' } }
      ]
    } as unknown as EditOperation
  ]);
  const mine = r.results[0].definitionId as string;
  const state = r.state;
  // Something of its own to lose on Home: an eyebrow the rebuilt design has no place for. About holds only what the
  // rebuilt design has a place for.
  placed(state, page(state, 'Home'), cta).props.eyebrow = 'Ready?';
  const about = placed(state, page(state, 'About'), cta).props;
  for (const prop of ['eyebrow', 'primaryLink', 'secondaryLabel', 'secondaryLink']) about[prop] = '';
  return { state, cta, mine };
}

describe('switching placements to a rebuilt design (#3479)', () => {
  it('lists every placement of the original with what carries over and what can’t', () => {
    const { state, cta, mine } = project();
    const rows = switchRows(state, cta, mine);
    expect(rows.map((r) => r.where)).toEqual(['Home', 'About']);
    expect(rows.every((r) => r.refusal === null)).toBe(true);
    const [home, about] = rows;
    expect(home.key).toBe(placementKey(page(state, 'Home'), home.nodeId));
    expect(home.plan.kept.map((k) => k.to)).toEqual(expect.arrayContaining(['Heading', 'Lead', 'Button']));
    expect(home.plan.dropped.map((d) => d.label)).toContain('Eyebrow');
    expect(about.plan.dropped.map((d) => d.label)).not.toContain('Eyebrow');
  });

  it('switches only the placement chosen, keeping its content where the properties match', () => {
    const { state, cta, mine } = project();
    const home = switchRows(state, cta, mine)[0];
    const before = placed(state, home.owner, cta);
    const { operations, refusal } = switchBatch(state, [home], mine);
    expect(refusal).toBeNull();
    expect(operations).toEqual([{ type: 'instance.swapComponent', owner: home.owner, nodeId: home.nodeId, definitionId: mine, allowDrops: true }]);
    const after = applyOperations(state, operations).state;
    const switched = after.pages[home.owner.id].nodes[home.nodeId] as InstanceNode;
    expect(switched.definitionId).toBe(mine);
    expect(switched.props).toMatchObject({ heading: before.props.heading, lead: before.props.lead, primaryLabel: before.props.primaryLabel });
    expect(switched.props.eyebrow).toBeUndefined();
    // About still shows the theme's, which stays installed.
    expect(placed(after, page(after, 'About'), cta)).toBeTruthy();
    expect(after.components[cta]).toEqual(state.components[cta]);
  });

  it('switches every placement in one batch, and the original stays installed with nothing placing it', () => {
    const { state, cta, mine } = project();
    const { operations, refusal } = switchBatch(state, switchRows(state, cta, mine), mine);
    expect(refusal).toBeNull();
    expect(operations).toHaveLength(2);
    // Only the one that loses something lets go of it.
    expect(operations.map((o) => (o as { allowDrops?: boolean }).allowDrops)).toEqual([true, undefined]);
    const after = applyOperations(state, operations).state;
    expect(switchRows(after, cta, mine)).toEqual([]);
    expect(after.components[cta]).toEqual(state.components[cta]);
  });

  it('lists a placement inside a design of the author’s own, and leaves the theme’s own designs alone', () => {
    const { state, cta, mine } = project();
    const shelf = applyOperations(state, [{ type: 'component.upsert', name: 'Shelf', properties: {}, nodes: [{ kind: 'element', id: 'root', tag: 'section', children: ['cta'] }, { kind: 'instance', id: 'cta', definitionId: cta }] } as unknown as EditOperation]);
    const shelfId = shelf.results[0].definitionId as string;
    const rows = switchRows(shelf.state, cta, mine);
    expect(rows.map((r) => r.where)).toEqual(['Home', 'About', 'Inside Shelf']);
    const inside = rows[2];
    expect(inside.owner).toEqual({ kind: 'component', id: shelfId });
    expect(inside.refusal).toBeNull();
    const after = applyOperations(shelf.state, switchBatch(shelf.state, [inside], mine).operations).state;
    expect(placed(after, inside.owner, mine).id).toBe(inside.nodeId);
  });

  it('says why a placement can’t switch, and switches none of a batch the project refuses', () => {
    const { state, cta, mine } = project();
    const about = page(state, 'About');
    placed(state, about, cta).locked = true;
    const rows = switchRows(state, cta, mine);
    const locked = rows.find((r) => r.where === 'About')!;
    expect(locked.refusal).toMatch(/lock/i);
    // A refused row is left out of the batch; the rest still switches.
    const { operations } = switchBatch(state, rows, mine);
    expect(operations).toHaveLength(1);
    expect((operations[0] as { owner: OwnerRef }).owner).toEqual(page(state, 'Home'));
  });

  it('refuses a design that isn’t a version of the original', () => {
    const { state, cta, mine } = project();
    const other = byComponent(state, 'hero.split');
    expect(switchProblem(state, other, mine)).toMatch(/no longer recorded as made from/);
    expect(switchRows(state, other, mine)).toEqual([]);
    expect(switchProblem(state, mine, cta)).toBe('The theme component is no longer in this site.');
    expect(switchProblem(state, cta, 'pc_gone')).toBe('Your design is no longer in this site.');
  });

  it('is one undo step that puts every placement and its content back, with both designs still installed', async () => {
    const { state, cta, mine } = project();
    const dir = mkdtempSync(join(tmpdir(), 'so-switch-'));
    dirs.push(dir);
    const session = await ProjectSession.create(dir, state);
    const before = structuredClone(session.state);
    const { operations } = switchBatch(session.state, switchRows(session.state, cta, mine), mine);
    const r = await session.apply({ operations }, { label: 'Switch to My call to action' });
    expect(r.ok).toBe(true);
    expect(switchRows(session.state, cta, mine)).toEqual([]);
    expect(session.historyInfo().undoLabel).toBe('Switch to My call to action');
    await session.undo();
    for (const title of ['Home', 'About']) expect(session.state.pages[page(before, title).id]).toEqual(before.pages[page(before, title).id]);
    expect(Object.keys(session.state.components)).toEqual(expect.arrayContaining([cta, mine]));
    expect(switchRows(session.state, cta, mine).map((x) => x.where)).toEqual(['Home', 'About']);
    expect(session.historyInfo().undoLabel).not.toBe('Switch to My call to action');
  });
});

const dirs: string[] = [];
afterEach(() => {
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});
