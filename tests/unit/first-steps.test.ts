/**
 * Get started (#951): a new Business site's list ticks a step only when the project has it, measured against the site
 * as the starter made it, and its record reads back from the workspace file or not at all.
 */
import { describe, expect, it } from 'vitest';
import { createStarterState, starterBaseTokens } from '@catalogue/starters';
import { findTheme } from '@catalogue/index';
import { applyOperations } from '@pipeline/apply';
import type { ProjectState } from '@shared/types';
import {
  FIRST_STEPS,
  FIRST_STEPS_GROWN_BY,
  firstStepsDone,
  firstStepsFolded,
  firstStepsStart,
  furtherOutcome,
  headingTarget,
  readFirstSteps,
  type FirstStepsRecord
} from '@shared/first-steps';
import { shownFirstSteps } from '../../src/renderer/src/lib/first-steps-shown';

const fresh = () => createStarterState('business', 'Harbour Lane Studio', false);
const colorIds = (s: ProjectState) => (findTheme(s.site.themeId)?.tokens ?? []).filter((t) => t.group === 'color').map((t) => t.id);
const recordOf = (s: ProjectState): FirstStepsRecord => ({ start: firstStepsStart(s, colorIds(s)) });

/** The state as a client handed the project has it: in Content mode. */
const locked = (s: ProjectState): ProjectState => ({ ...s, manifest: { ...s.manifest, editingMode: 'content' } });

describe('Get started', () => {
  it('starts with nothing done on a new Business site', () => {
    const s = fresh();
    const record = recordOf(s);
    expect(record.start.heading).toBeDefined();
    expect(record.start.colorIds.length).toBeGreaterThan(0);
    expect(Object.values(firstStepsDone(s, record)).some(Boolean)).toBe(false);
    expect(FIRST_STEPS).toHaveLength(5);
  });

  it('shows only the steps Content mode allows (#4957)', () => {
    const state = fresh();
    expect(shownFirstSteps(state, false)).toEqual(FIRST_STEPS);
    expect(shownFirstSteps(locked(state), true)).toEqual(['heading', 'preview', 'publish']);
    // A home page with no heading takes no new section in Content mode, so there is none to write.
    const blank = createStarterState('blank', 'Harbour Lane Studio', false);
    expect(shownFirstSteps(blank, false)).toEqual(FIRST_STEPS);
    expect(shownFirstSteps(locked(blank), true)).toEqual(['preview', 'publish']);
  });

  it('leaves out a heading Content mode would not save (#4957)', () => {
    const state = locked(fresh());
    const target = headingTarget(state)!;
    const changed = (change: (node: ProjectState['pages'][string]['nodes'][string]) => void): ProjectState => {
      const s = structuredClone(state);
      change(s.pages[target.pageId].nodes[target.nodeId]);
      return s;
    };
    const withHeading = (value: unknown) =>
      changed((node) => {
        if (node.kind !== 'instance') throw new Error('the starter leads with a section');
        node.props[target.prop] = value as (typeof node.props)[string];
      });
    // A picture a component calls its heading is no words to write, though Content mode would take one.
    const pictured = structuredClone(state);
    const node = pictured.pages[target.pageId].nodes[target.nodeId];
    if (node.kind !== 'instance') throw new Error('the starter leads with a section');
    delete node.props[target.prop];
    pictured.components[node.definitionId].properties[target.prop] = {
      type: 'image',
      label: 'Heading',
      default: { assetId: null, alt: '' }
    };
    expect(shownFirstSteps(pictured, true)).not.toContain('heading');
    // An emptied heading can be written again; one filled from elsewhere, or under a lock, cannot be.
    expect(shownFirstSteps(withHeading(''), true)).toContain('heading');
    expect(shownFirstSteps(withHeading({ $entry: 'title' }), true)).not.toContain('heading');
    expect(
      shownFirstSteps(
        changed((node) => void (node.locked = true)),
        true
      )
    ).not.toContain('heading');
  });

  it('starts a Blank site with a heading to add, ticked once a section with one leads its home page (#3768)', () => {
    const blank = createStarterState('blank', 'Harbour Lane Studio', false);
    const record = recordOf(blank);
    expect(record.start.heading).toBeUndefined();
    expect(record.start.headings).toEqual([]);
    expect(headingTarget(blank)).toBeUndefined();
    expect(Object.values(firstStepsDone(blank, record)).some(Boolean)).toBe(false);
    // A hero placed on the empty home page, with the heading its design starts with: the page has a main heading now.
    const business = fresh();
    const h = recordOf(business).start.heading!;
    const node = business.pages[h.pageId].nodes[h.nodeId];
    const home = blank.pages[blank.site.homePageId];
    const placed = {
      ...blank,
      components: { ...business.components, ...blank.components },
      pages: { ...blank.pages, [home.id]: { ...home, rootIds: [h.nodeId], nodes: { ...home.nodes, [h.nodeId]: node } } }
    };
    expect(firstStepsDone(placed, record).heading).toBe(true);
  });

  it('ticks a Blank site’s heading for a Heading placed from Insert, which arrives in a Section of its own (#3768)', () => {
    const blank = createStarterState('blank', 'Harbour Lane Studio', false);
    const record = recordOf(blank);
    const owner = { kind: 'page' as const, id: blank.site.homePageId };
    const empty = applyOperations(blank, [
      { type: 'node.insert', newNodeId: 'n_sec', owner, parentId: null, index: 0, componentId: 'layout.section' },
      { type: 'node.insert', newNodeId: 'n_h', owner, parentId: 'n_sec', slot: 'content', primitive: 'heading', text: '' }
    ]);
    expect(empty.state.pages[owner.id].rootIds).toEqual(['n_sec']);
    // An empty heading is where the step goes, not a heading written.
    expect(headingTarget(empty.state)).toEqual({ pageId: owner.id, nodeId: 'n_h', prop: 'text', value: '' });
    expect(firstStepsDone(empty.state, record).heading).toBe(false);
    const written = applyOperations(empty.state, [
      { type: 'node.setContent', owner, nodeId: 'n_h', field: 'text', value: 'Rooms that work' }
    ]);
    expect(firstStepsDone(written.state, record).heading).toBe(true);
    // A second heading with words, after an empty one in the same section, is the one that leads.
    const second = applyOperations(empty.state, [
      { type: 'node.insert', newNodeId: 'n_h2', owner, parentId: 'n_sec', slot: 'content', primitive: 'heading', text: 'Rooms that work' }
    ]).state;
    expect(firstStepsDone(second, record).heading).toBe(true);
    expect(headingTarget(second)).toMatchObject({ nodeId: 'n_h2', prop: 'text' });
  });

  it('ticks the heading once it reads differently, and not for an edit elsewhere or a heading cleared', () => {
    const s = fresh();
    const record = recordOf(s);
    const h = record.start.heading!;
    const owner = { kind: 'page' as const, id: h.pageId };
    const elsewhere = applyOperations(s, [{ type: 'instance.setProp', owner, nodeId: h.nodeId, prop: 'eyebrow', value: 'Studio' }]).state;
    expect(firstStepsDone(elsewhere, record).heading).toBe(false);
    const cleared = applyOperations(s, [{ type: 'instance.setProp', owner, nodeId: h.nodeId, prop: 'heading', value: '' }]).state;
    expect(firstStepsDone(cleared, record).heading).toBe(false);
    const written = applyOperations(s, [
      { type: 'instance.setProp', owner, nodeId: h.nodeId, prop: 'heading', value: 'Rooms that work' }
    ]).state;
    expect(firstStepsDone(written, record).heading).toBe(true);
  });

  it('does not tick the heading for a change a visitor cannot see', () => {
    const s = fresh();
    const record = recordOf(s);
    const h = record.start.heading!;
    const owner = { kind: 'page' as const, id: h.pageId };
    const spaced = applyOperations(s, [
      { type: 'instance.setProp', owner, nodeId: h.nodeId, prop: 'heading', value: `${h.value}  ` }
    ]).state;
    expect(firstStepsDone(spaced, record).heading).toBe(false);
  });

  it('keeps the heading ticked when a section with an empty heading goes above the written one', () => {
    const s = fresh();
    const record = recordOf(s);
    const h = record.start.heading!;
    const home = s.pages[h.pageId];
    const owner = { kind: 'page' as const, id: h.pageId };
    const grid = home.rootIds.find((id) => id !== h.nodeId && (home.nodes[id] as { props?: Record<string, unknown> }).props?.heading)!;
    const written = applyOperations(s, [
      { type: 'instance.setProp', owner, nodeId: h.nodeId, prop: 'heading', value: 'Rooms that work' },
      { type: 'instance.setProp', owner, nodeId: grid, prop: 'heading', value: '' }
    ]).state;
    const page = written.pages[h.pageId];
    const moved = {
      ...written,
      pages: { ...written.pages, [h.pageId]: { ...page, rootIds: [grid, ...page.rootIds.filter((id) => id !== grid)] } }
    };
    expect(firstStepsDone(moved, record).heading).toBe(true);
    // The step still goes to the emptied heading that leads, so it can be written.
    expect(headingTarget(moved)?.nodeId).toBe(grid);
  });

  it('does not tick the heading when the hero is deleted and a sample heading moves up', () => {
    const s = fresh();
    const record = recordOf(s);
    const h = record.start.heading!;
    const owner = { kind: 'page' as const, id: h.pageId };
    const removed = applyOperations(s, [{ type: 'node.remove', owner, nodeId: h.nodeId }]).state;
    expect(firstStepsDone(removed, record).heading).toBe(false);
    // The step now goes to the heading that leads the home page, and ticks once that one is the author's.
    const lead = headingTarget(removed)!;
    expect(lead.nodeId).not.toBe(h.nodeId);
    const rewritten = applyOperations(removed, [
      { type: 'instance.setProp', owner, nodeId: lead.nodeId, prop: 'heading', value: 'Our clients' }
    ]).state;
    expect(firstStepsDone(rewritten, record).heading).toBe(true);
  });

  it('follows the heading that leads the home page when a section moves above the hero', () => {
    const s = fresh();
    const record = recordOf(s);
    const home = s.pages[s.site.homePageId];
    const owner = { kind: 'page' as const, id: home.id };
    // The services grid, moved to the top: its sample heading leads, and is not the author's.
    const grid = home.rootIds.find(
      (id) => id !== record.start.heading!.nodeId && (home.nodes[id] as { props?: Record<string, unknown> }).props?.heading
    )!;
    const moved = { ...s, pages: { ...s.pages, [home.id]: { ...home, rootIds: [grid, ...home.rootIds.filter((id) => id !== grid)] } } };
    expect(headingTarget(moved)?.nodeId).toBe(grid);
    expect(firstStepsDone(moved, record).heading).toBe(false);
    const written = applyOperations(moved, [{ type: 'instance.setProp', owner, nodeId: grid, prop: 'heading', value: 'What we do' }]).state;
    expect(firstStepsDone(written, record).heading).toBe(true);
  });

  it('follows the home page when another page is made home', () => {
    const s = fresh();
    const record = recordOf(s);
    const about = s.site.pageOrder.find((id) => s.pages[id].route === '/about/')!;
    const moved = applyOperations(s, [{ type: 'page.setHome', pageId: about }]).state;
    const lead = headingTarget(moved);
    expect(lead?.pageId).toBe(moved.site.homePageId);
    expect(firstStepsDone(moved, record).heading).toBe(false);
    const written = applyOperations(moved, [
      {
        type: 'instance.setProp',
        owner: { kind: 'page', id: lead!.pageId },
        nodeId: lead!.nodeId,
        prop: 'heading',
        value: 'About the studio, in our words'
      }
    ]).state;
    expect(firstStepsDone(written, record).heading).toBe(true);
  });

  it('ticks the brand color step for a colour, and not for the site name or spacing, which its own link does not reach', () => {
    const s = fresh();
    const record = recordOf(s);
    const renamed = applyOperations(s, [{ type: 'site.update', name: 'Harbour Lane Interiors' }]).state;
    expect(firstStepsDone(renamed, record).style).toBe(false);
    const color = record.start.colorIds[0];
    const recolored = { ...s, tokens: { ...s.tokens, overrides: { ...s.tokens.overrides, [color]: '#7a2e8f' } } };
    expect(firstStepsDone(recolored, record).style).toBe(true);
    const spaced = { ...s, tokens: { ...s.tokens, overrides: { ...s.tokens.overrides, 'space.lg': '120px' } } };
    expect(firstStepsDone(spaced, record).style).toBe(false);
  });

  it('ticks the brand color step for a style variation chosen in New project (#4044)', () => {
    const theme = findTheme(fresh().site.themeId);
    const variation = theme?.styleVariations?.find((v) => Object.keys(v.tokens).some((id) => colorIds(fresh()).includes(id)));
    expect(variation).toBeDefined();
    const chosen = createStarterState('business', 'Harbour Lane Studio', false, undefined, variation!.id);
    const record: FirstStepsRecord = { start: firstStepsStart(chosen, colorIds(chosen), starterBaseTokens(chosen, 'business')) };
    expect(firstStepsDone(chosen, record).style).toBe(true);
    const plain = fresh();
    const kept: FirstStepsRecord = { start: firstStepsStart(plain, colorIds(plain), starterBaseTokens(plain, 'business')) };
    expect(firstStepsDone(plain, kept).style).toBe(false);
  });

  it('ticks a page only for a new one, not for the starter pages reordered', () => {
    const s = fresh();
    const record = recordOf(s);
    const reordered = { ...s, site: { ...s.site, pageOrder: [...s.site.pageOrder].reverse() } };
    expect(firstStepsDone(reordered, record).page).toBe(false);
    const added = applyOperations(s, [{ type: 'page.create', title: 'Services', route: '/services/' }]).state;
    expect(firstStepsDone(added, record).page).toBe(true);
  });

  it('takes Preview and going online from the record, since the site cannot show them', () => {
    const s = fresh();
    const done = firstStepsDone(s, { ...recordOf(s), previewed: true, online: true });
    expect(done.preview && done.publish).toBe(true);
    expect(firstStepsDone(s, { ...recordOf(s), previewed: true }).publish).toBe(false);
    expect(firstStepsDone(s, { ...recordOf(s), online: true }).publish).toBe(true);
    expect(readFirstSteps(JSON.parse(JSON.stringify({ ...recordOf(s), online: true })))?.online).toBe(true);
  });

  it('keeps the furthest outcome, so a push or an export is never taken for a site that went live', () => {
    // A push still waits for a host to build it: only a host that went live is live.
    expect(furtherOutcome(undefined, 'pushed')).toBe('pushed');
    expect(furtherOutcome('exported', 'pushed')).toBe('pushed');
    expect(furtherOutcome('pushed', 'live')).toBe('live');
    // A later export or push never takes back what went further.
    expect(furtherOutcome('live', 'exported')).toBe('live');
    expect(furtherOutcome('live', 'pushed')).toBe('live');
    expect(furtherOutcome('pushed', 'exported')).toBe('pushed');
    const s = fresh();
    expect(readFirstSteps(JSON.parse(JSON.stringify({ ...recordOf(s), online: true, outcome: 'pushed' })))?.outcome).toBe('pushed');
    expect(readFirstSteps({ ...recordOf(s), outcome: 'online' })?.outcome).toBeUndefined();
  });

  it('folds itself once the site grows past its start, until the author chooses (#5315)', () => {
    const s = fresh();
    const record = recordOf(s);
    const withPages = (n: number) =>
      applyOperations(
        s,
        Array.from({ length: n }, (_, i) => ({
          type: 'page.create' as const,
          title: `Detail ${i + 1}`,
          route: `/services/detail-${i + 1}/`
        }))
      ).state;
    expect(firstStepsFolded(s, record)).toBe(false);
    // The page step's one page leaves it open; several past the starter's fold it.
    expect(firstStepsFolded(withPages(1), record)).toBe(false);
    expect(firstStepsFolded(withPages(FIRST_STEPS_GROWN_BY - 1), record)).toBe(false);
    expect(firstStepsFolded(withPages(FIRST_STEPS_GROWN_BY), record)).toBe(true);
    expect(firstStepsFolded(withPages(15), record)).toBe(true);
    // Going online folds it however few pages there are.
    expect(firstStepsFolded(s, { ...record, online: true })).toBe(true);
    // The author's own choice stands either way.
    expect(firstStepsFolded(withPages(15), { ...record, online: true, folded: false })).toBe(false);
    expect(firstStepsFolded(s, { ...record, folded: true })).toBe(true);
  });

  it('keeps a fold the author never chose unset in the workspace file (#5315)', () => {
    const s = fresh();
    expect(readFirstSteps(JSON.parse(JSON.stringify(recordOf(s))))?.folded).toBeUndefined();
    expect(readFirstSteps(JSON.parse(JSON.stringify({ ...recordOf(s), folded: false })))?.folded).toBe(false);
    expect(readFirstSteps(JSON.parse(JSON.stringify({ ...recordOf(s), folded: true })))?.folded).toBe(true);
    expect(readFirstSteps({ ...recordOf(s), folded: 'yes' })?.folded).toBeUndefined();
  });

  it('reads a record back from the workspace file, and nothing that is not one', () => {
    const s = fresh();
    const record = { ...recordOf(s), previewed: true, hidden: true };
    const back = readFirstSteps(JSON.parse(JSON.stringify(record)));
    expect(back?.start).toEqual(record.start);
    expect(back?.previewed).toBe(true);
    expect(back?.hidden).toBe(true);
    expect(back?.online).toBe(false);
    expect(readFirstSteps(undefined)).toBeNull();
    expect(readFirstSteps({ start: { themeId: 1 } })).toBeNull();
    expect(readFirstSteps('hidden')).toBeNull();
  });
});
