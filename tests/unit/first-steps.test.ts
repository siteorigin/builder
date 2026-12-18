/**
 * Get started (#951): a new Business site's list ticks a step only when the project has it, measured against the site
 * as the starter made it, and its record reads back from the workspace file or not at all.
 */
import { describe, expect, it } from 'vitest';
import { createStarterState, starterBaseTokens } from '@catalogue/starters';
import { findTheme } from '@catalogue/index';
import { applyOperations } from '@pipeline/apply';
import { madeDarkPalette } from '@engine/apply-site';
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
import { sampleContactMatches } from '@shared/find-content';
import { shownFirstSteps } from '../../src/renderer/src/lib/first-steps-shown';
import { featuredPost, listedPosts, postsLead, promisedTitle, splitTitle, writtenTitle } from './helpers/title-sections';

const fresh = () => createStarterState('business', 'Harbour Lane Studio', false);
const colorIds = (s: ProjectState) => (findTheme(s.site.themeId)?.tokens ?? []).filter((t) => t.group === 'color').map((t) => t.id);
const recordOf = (s: ProjectState): FirstStepsRecord => ({
  start: firstStepsStart(s, colorIds(s), madeDarkPalette(s), s.tokens, sampleContactMatches(s).length > 0)
});
/** As New project records it: measured against the starter's tokens, with the dark palette made from them. */
const startOf = (s: ProjectState): FirstStepsRecord => {
  const base = starterBaseTokens(s, 'business');
  return { start: firstStepsStart(s, colorIds(s), madeDarkPalette({ ...s, tokens: base }), base) };
};

/** The state as a client handed the project has it: in Content mode. */
const locked = (s: ProjectState): ProjectState => ({ ...s, manifest: { ...s.manifest, editingMode: 'content' } });

describe('Get started', () => {
  it('starts with nothing done on a new Business site', () => {
    const s = fresh();
    const record = recordOf(s);
    expect(record.start.heading).toBeDefined();
    expect(record.start.colorIds.length).toBeGreaterThan(0);
    expect(Object.values(firstStepsDone(s, record)).some(Boolean)).toBe(false);
    // Adding a page, or making the site's form work in its place (#5878): five steps either way.
    expect(FIRST_STEPS).toHaveLength(7);
    expect(shownFirstSteps(s, false)).toHaveLength(5);
    expect(shownFirstSteps(s, false, 'offer')).toHaveLength(5);
  });

  it('shows only the steps Content mode allows (#4957)', () => {
    const state = fresh();
    const all = FIRST_STEPS.filter((id) => id !== 'visitors' && id !== 'contact');
    expect(shownFirstSteps(state, false)).toEqual(all);
    expect(shownFirstSteps(locked(state), true)).toEqual(['heading', 'preview', 'publish']);
    // Where a form sends is the site's setup, which Content mode keeps (#5878).
    expect(shownFirstSteps(locked(state), true, 'offer')).toEqual(['heading', 'preview', 'publish']);
    // A home page with no heading takes no new section in Content mode, so there is none to write.
    const blank = createStarterState('blank', 'Harbour Lane Studio', false);
    expect(shownFirstSteps(blank, false)).toEqual(all);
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
    // The hero's is still the page's title (its H1), so the step stays with it (#6420).
    expect(headingTarget(moved)?.nodeId).toBe(h.nodeId);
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

  it('stays with the page’s title when a section with a smaller heading moves above the hero (#6420)', () => {
    const s = fresh();
    const record = recordOf(s);
    const h = record.start.heading!;
    const home = s.pages[s.site.homePageId];
    const owner = { kind: 'page' as const, id: home.id };
    // The services grid, moved to the top: its heading is an H2, and the hero's is still the page's H1.
    const grid = home.rootIds.find(
      (id) => id !== h.nodeId && (home.nodes[id] as { props?: Record<string, unknown> }).props?.headingLevel === 'h2'
    )!;
    const moved = { ...s, pages: { ...s.pages, [home.id]: { ...home, rootIds: [grid, ...home.rootIds.filter((id) => id !== grid)] } } };
    expect(headingTarget(moved)?.nodeId).toBe(h.nodeId);
    const smaller = applyOperations(moved, [{ type: 'instance.setProp', owner, nodeId: grid, prop: 'heading', value: 'What we do' }]).state;
    expect(firstStepsDone(smaller, record).heading).toBe(false);
    // Made an H1 itself, it is the title that leads.
    const raised = applyOperations(smaller, [{ type: 'instance.setProp', owner, nodeId: grid, prop: 'headingLevel', value: 'h1' }]).state;
    expect(headingTarget(raised)).toMatchObject({ nodeId: grid, prop: 'heading', value: 'What we do' });
    expect(firstStepsDone(raised, record).heading).toBe(true);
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

  it('leaves the brand color step open when only the visitors see a dark palette Studio made (#6758)', () => {
    const s = fresh();
    const record = recordOf(s);
    // Light and dark: Studio makes the dark colours from the light ones, and no colour was chosen.
    const dual = applyOperations(s, [{ type: 'token.setColorScheme', mode: 'system' }]).state;
    expect(dual.tokens.colorSchemeMode).toBe('system');
    expect(Object.keys(dual.tokens.darkOverrides ?? {}).length).toBeGreaterThan(0);
    expect(firstStepsDone(dual, record).style).toBe(false);
    // With the switch, and back to one palette, keeping the made colours for next time.
    const toggled = applyOperations(dual, [{ type: 'token.setColorScheme', mode: 'toggle' }]).state;
    expect(firstStepsDone(toggled, record).style).toBe(false);
    const single = applyOperations(toggled, [{ type: 'token.setColorScheme', mode: 'single' }]).state;
    expect(firstStepsDone(single, record).style).toBe(false);
    // Made from a brand colour since put back, the dark colours are a change until they are made afresh.
    const tried = applyOperations(s, [
      { type: 'token.set', tokenId: 'color.brand', value: '#7a2e8f' },
      { type: 'token.setColorScheme', mode: 'system' },
      { type: 'token.set', tokenId: 'color.brand', value: null }
    ]).state;
    expect(firstStepsDone(tried, record).style).toBe(true);
    const remade = applyOperations(tried, [{ type: 'token.setColorScheme', mode: 'system', regenerate: true }]).state;
    expect(firstStepsDone(remade, record).style).toBe(false);
    // A dark colour the author chose is a colour choice.
    const color = record.start.colorIds.find((id) => Object.hasOwn(dual.tokens.darkOverrides ?? {}, id))!;
    const chosen = applyOperations(dual, [{ type: 'token.set', tokenId: color, value: '#7a2e8f', scheme: 'dark' }]).state;
    expect(firstStepsDone(chosen, record).style).toBe(true);
    // A light colour still counts with the dark palette on.
    const recolored = applyOperations(dual, [{ type: 'token.set', tokenId: 'color.brand', value: '#7a2e8f' }]).state;
    expect(firstStepsDone(recolored, record).style).toBe(true);
  });

  it('measures the dark palette Studio made against the theme release the site has (#6758)', () => {
    const s = fresh();
    const dual = applyOperations(s, [{ type: 'token.setColorScheme', mode: 'system' }]).state;
    // As if the starter's release made other dark colours than the release the site has now.
    const record = recordOf(s);
    const older: FirstStepsRecord = {
      start: { ...record.start, madeDark: Object.fromEntries(Object.keys(record.start.madeDark).map((id) => [id, '#101010'])) }
    };
    expect(firstStepsDone(dual, older).style).toBe(true);
    expect(firstStepsDone(dual, older, false, madeDarkPalette(dual)).style).toBe(false);
    // Made by the starter's release and kept through an update to one that makes others, it is still made.
    const newer = Object.fromEntries(Object.keys(record.start.madeDark).map((id) => [id, '#202020']));
    expect(firstStepsDone(dual, record, false, newer).style).toBe(false);
    // A dark colour set to what the other release would make is still set.
    const mixed = applyOperations(dual, [{ type: 'token.set', tokenId: 'color.brand', value: '#202020', scheme: 'dark' }]).state;
    expect(firstStepsDone(mixed, record, false, newer).style).toBe(true);
    // Made afresh from a light colour the author changed is still that change.
    const recolored = applyOperations(dual, [
      { type: 'token.set', tokenId: 'color.brand', value: '#7a2e8f' },
      { type: 'token.setColorScheme', mode: 'system', regenerate: true }
    ]).state;
    expect(firstStepsDone(recolored, older, false, madeDarkPalette(recolored)).style).toBe(true);
  });

  it("ticks the brand color step for a variation's dark colour waiting for the dark palette, not an imported component's (#6758)", () => {
    const s = fresh();
    const record = recordOf(s);
    const staged = (darkOverrides: Record<string, string>): ProjectState => ({
      ...s,
      tokens: { ...s.tokens, darkOverrides, darkPending: true }
    });
    expect(firstStepsDone(staged({ 'color.brand': '#e8b4f0' }), record).style).toBe(true);
    expect(firstStepsDone(staged({ 'color.accent': '#f0d4b4' }), record).style).toBe(true);
    expect(firstStepsDone(staged({ 'color.imported-glow': '#e8b4f0' }), record).style).toBe(false);
    // Turned on, it stays beside the made colours, and still counts.
    const shown = applyOperations(staged({ 'color.brand': '#e8b4f0' }), [{ type: 'token.setColorScheme', mode: 'system' }]).state;
    expect(shown.tokens.darkOverrides?.['color.brand']).toBe('#e8b4f0');
    expect(firstStepsDone(shown, record).style).toBe(true);
  });

  it('ticks the brand color step for a style variation chosen in New project (#4044)', () => {
    const theme = findTheme(fresh().site.themeId);
    const variation = theme?.styleVariations?.find((v) => Object.keys(v.tokens).some((id) => colorIds(fresh()).includes(id)));
    expect(variation).toBeDefined();
    const chosen = createStarterState('business', 'Harbour Lane Studio', false, undefined, variation!.id);
    const record = startOf(chosen);
    expect(firstStepsDone(chosen, record).style).toBe(true);
    const plain = fresh();
    const kept = startOf(plain);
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

  it('lets a one-page site leave out Add a page without ticking anything (#6819)', () => {
    const s = fresh();
    const record = { ...recordOf(s), skipPage: true };
    // Not asked for, and not done: the other steps still need doing.
    expect(shownFirstSteps(s, false, null, true)).toEqual(['heading', 'style', 'preview', 'publish']);
    expect(Object.values(firstStepsDone(s, record)).some(Boolean)).toBe(false);
    // A form's route still shows in its place, and once put away leaves neither, whatever the choice.
    expect(shownFirstSteps(s, false, 'offer', true)).toEqual(['heading', 'style', 'visitors', 'preview', 'publish']);
    expect(shownFirstSteps(s, false, 'dismissed', true)).toEqual(['heading', 'style', 'preview', 'publish']);
    expect(shownFirstSteps(locked(s), true, null, true)).toEqual(['heading', 'preview', 'publish']);
    // Kept when the project opens again; a record without it, or with anything but true, offers the step.
    expect(readFirstSteps(JSON.parse(JSON.stringify(record)))?.skipPage).toBe(true);
    expect(readFirstSteps(JSON.parse(JSON.stringify(recordOf(s))))?.skipPage).toBeUndefined();
    expect(readFirstSteps({ ...recordOf(s), skipPage: 'yes' })?.skipPage).toBeUndefined();
    // The issue's site: a Blank site that stays one page.
    const blank = createStarterState('blank', 'Harbour Lane Studio', false);
    expect(blank.site.pageOrder).toHaveLength(1);
    expect(shownFirstSteps(blank, false, null, true)).toEqual(['heading', 'style', 'preview', 'publish']);
    expect(firstStepsDone(blank, { ...recordOf(blank), skipPage: true }).page).toBe(false);
    // A page added anyway still counts for a site that kept the step.
    const added = applyOperations(s, [{ type: 'page.create', title: 'Services', route: '/services/' }]).state;
    expect(firstStepsDone(added, record).page).toBe(true);
    expect(shownFirstSteps(added, false)).toContain('page');
  });

  it('asks a site whose starter came with sample contact details for its own, in place of a page (#6855)', () => {
    const s = fresh();
    const record = recordOf(s);
    expect(record.start.sampleContacts).toBe(true);
    expect(shownFirstSteps(s, false, null, false, 'offer')).toEqual(['heading', 'style', 'contact', 'preview', 'publish']);
    // A form that works is no working phone number: each is asked for.
    expect(shownFirstSteps(s, false, 'offer', false, 'offer')).toEqual(['heading', 'style', 'contact', 'visitors', 'preview', 'publish']);
    // Skipped, it leaves no page to add in its place, and the form's step as it was.
    expect(shownFirstSteps(s, false, null, false, 'dismissed')).toEqual(['heading', 'style', 'preview', 'publish']);
    expect(shownFirstSteps(s, false, 'offer', false, 'dismissed')).toEqual(['heading', 'style', 'visitors', 'preview', 'publish']);
    // Content mode keeps the publisher's details, which are the site's setup.
    expect(shownFirstSteps(locked(s), true, null, false, 'offer')).toEqual(['heading', 'preview', 'publish']);
    // Ticked by the review of the starter's details alone.
    expect(firstStepsDone(s, record).contact).toBe(false);
    expect(firstStepsDone(s, record, false, undefined, true).contact).toBe(true);
    // Both are kept when the project opens again, and nothing but true is either.
    const back = readFirstSteps(JSON.parse(JSON.stringify({ ...record, skipContact: true })));
    expect(back?.skipContact).toBe(true);
    expect(back?.start.sampleContacts).toBe(true);
    const odd = readFirstSteps({ ...record, skipContact: 'yes', start: { ...record.start, sampleContacts: 'yes' } });
    expect(odd?.skipContact).toBeUndefined();
    expect(odd?.start.sampleContacts).toBeUndefined();
    // A Blank site came with none.
    expect(recordOf(createStarterState('blank', 'Harbour Lane Studio', false)).start.sampleContacts).toBeUndefined();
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
    // Without the dark palette Studio would make, made dark colours can't be told from chosen ones.
    expect(readFirstSteps({ ...record, start: { ...record.start, madeDark: undefined } })).toBeNull();
    expect(readFirstSteps({ ...record, start: { ...record.start, madeDark: ['#101010'] } })).toBeNull();
    expect(readFirstSteps('hidden')).toBeNull();
  });
});

/**
 * A theme's home page written as its own markup (#6420): the page's title is an H1 inside groups, or inside a layout's
 * slot, above sections whose headings are H2s. The step goes to that H1 and ticks only once it reads differently.
 */
describe('Get started on a home page that holds its title in groups (#6420)', () => {
  type Nodes = ProjectState['pages'][string]['nodes'];
  /** The Business kit's home page with its hero replaced by `top`, written into its tree. */
  const homeWith = (s: ProjectState, top: Nodes, rootIds: string[]): ProjectState => {
    const home = s.pages[s.site.homePageId];
    const hero = homeHeadingOf(s);
    const rest = home.rootIds.filter((id) => id !== hero);
    return { ...s, pages: { ...s.pages, [home.id]: { ...home, nodes: { ...home.nodes, ...top }, rootIds: [...rootIds, ...rest] } } };
  };
  const homeHeadingOf = (s: ProjectState) => recordOf(s).start.heading!.nodeId;
  const el = (id: string, tag: string, children: string[]) => ({ [id]: { id, kind: 'element', tag, children } }) as Nodes;
  const text = (id: string, tag: string, words: string) => ({ [id]: { id, kind: 'text', tag, text: words } }) as Nodes;
  const TITLE = 'Operations advice for growing businesses';

  it('goes to an H1 written inside groups, past the sections below it, and ticks only for that H1', () => {
    const s = homeWith(
      fresh(),
      {
        ...el('n_top', 'section', ['n_head', 'n_wall']),
        ...el('n_head', 'div', ['n_cols']),
        ...el('n_cols', 'div', ['n_title', 'n_lead']),
        ...text('n_title', 'h1', TITLE),
        ...text('n_lead', 'p', 'In a growing firm, every quote waits for one person.'),
        ...el('n_wall', 'div', ['n_plate']),
        ...text('n_plate', 'p', 'Owner')
      },
      ['n_top']
    );
    const record = recordOf(s);
    const pageId = s.site.homePageId;
    const owner = { kind: 'page' as const, id: pageId };
    expect(record.start.heading).toEqual({ pageId, nodeId: 'n_title', prop: 'text', value: TITLE });
    expect(headingTarget(s)).toMatchObject({ pageId, nodeId: 'n_title', prop: 'text', value: TITLE });
    // The services grid below it is an H2: writing it is not rewriting the main heading.
    const grid = s.pages[pageId].rootIds.find(
      (id) => (s.pages[pageId].nodes[id] as { props?: Record<string, unknown> }).props?.headingLevel === 'h2'
    )!;
    const h2 = applyOperations(s, [
      { type: 'instance.setProp', owner, nodeId: grid, prop: 'heading', value: 'Stories from the harbour' }
    ]).state;
    expect(firstStepsDone(h2, record).heading).toBe(false);
    // Nor is the small label beside it.
    const label = applyOperations(s, [{ type: 'node.setContent', owner, nodeId: 'n_plate', field: 'text', value: 'Stories' }]).state;
    expect(firstStepsDone(label, record).heading).toBe(false);
    const written = applyOperations(s, [
      { type: 'node.setContent', owner, nodeId: 'n_title', field: 'text', value: 'Stories from the harbour' }
    ]).state;
    expect(firstStepsDone(written, record).heading).toBe(true);
  });

  it('goes to an H1 a layout’s slot holds, inside groups or as a section’s own heading, rather than offering Insert', () => {
    const nested = homeWith(
      fresh(),
      {
        n_layout: { id: 'n_layout', kind: 'instance', definitionId: 'foundation.layout.section', props: {}, slots: { content: ['n_box'] } },
        ...el('n_box', 'div', ['n_title']),
        ...text('n_title', 'h1', 'What it costs to live in Harbor City')
      } as Nodes,
      ['n_layout']
    );
    expect(headingTarget(nested)).toMatchObject({ nodeId: 'n_title', prop: 'text', value: 'What it costs to live in Harbor City' });
    expect(recordOf(nested).start.heading?.nodeId).toBe('n_title');
    // The Journal kit brings the Sign up section's definition.
    const kit = fresh();
    const signup = homeWith(
      { ...kit, components: { ...createStarterState('journal', 'Harbour Lane Studio', false).components, ...kit.components } },
      {
        n_layout: {
          id: 'n_layout',
          kind: 'instance',
          definitionId: 'foundation.layout.section',
          props: {},
          slots: { content: ['n_signup'] }
        },
        n_signup: {
          id: 'n_signup',
          kind: 'instance',
          definitionId: 'foundation.block.signup',
          props: { heading: 'Dear gardener, here is your job for the weekend', headingLevel: 'h1' }
        }
      } as Nodes,
      ['n_layout']
    );
    expect(headingTarget(signup)).toMatchObject({
      nodeId: 'n_signup',
      prop: 'heading',
      value: 'Dear gardener, here is your job for the weekend'
    });
  });

  const setProp = (s: ProjectState, prop: string, value: string) =>
    applyOperations(s, [{ type: 'instance.setProp', owner: { kind: 'page', id: s.site.homePageId }, nodeId: 'n_lead', prop, value }]).state;

  it('takes a title written in several fields as all of them, and a line under it as none of it', () => {
    const s = splitTitle();
    const record = recordOf(s);
    expect(headingTarget(s)).toMatchObject({
      nodeId: 'n_lead',
      prop: 'before',
      value: 'Raise a hand, and we stop.',
      parts: ['before', 'after']
    });
    expect(firstStepsDone(setProp(s, 'title', 'Stories from the harbour'), record).heading).toBe(false);
    expect(firstStepsDone(setProp(s, 'before', 'Stories from the harbour'), record).heading).toBe(true);
    // Left with words in one field, that field is the whole title.
    const one = headingTarget(setProp(s, 'before', ''))!;
    expect(one).toMatchObject({ prop: 'after', value: 'and we stop.' });
    expect(one.parts).toBeUndefined();
    // Emptied, it is still the title to write: the smaller heading below it neither leads nor ticks.
    const emptied = setProp(setProp(s, 'before', ''), 'after', '');
    expect(headingTarget(emptied)).toMatchObject({ nodeId: 'n_lead', prop: 'before', value: '' });
    expect(firstStepsDone(emptied, record).heading).toBe(false);
  });

  it('reads which of a section’s headings is the page’s title from the level each is shown at', () => {
    const s = promisedTitle();
    const record = recordOf(s);
    expect(headingTarget(s)).toMatchObject({ nodeId: 'n_lead', prop: 'promise', value: 'Useful things, sent on Fridays' });
    expect(firstStepsDone(setProp(s, 'heading', 'Stories from the harbour'), record).heading).toBe(false);
    expect(firstStepsDone(setProp(s, 'promise', 'Stories from the harbour'), record).heading).toBe(true);
    const swapped = promisedTitle({ headingLevel: 'h1', promiseLevel: 'h2' });
    expect(headingTarget(swapped)).toMatchObject({ prop: 'heading', value: 'Which key opens the blue door?' });
  });

  it('never lets a smaller heading stand in for a title no field holds, and reads one only from what it shows', () => {
    const fixed = writtenTitle('{settings.title}');
    const record = recordOf(fixed);
    // No field to write: the step goes to the section, and the line named `heading` under it ticks nothing.
    expect(record.start.heading).toBeUndefined();
    expect(headingTarget(fixed)).toMatchObject({ nodeId: 'n_lead', prop: '', value: '' });
    expect(firstStepsDone(setProp(fixed, 'heading', 'Stories from the harbour'), record).heading).toBe(false);
    // Handed to something else to show, the heading is still the property its level is named after.
    expect(headingTarget(writtenTitle('{@render words(heading)}'))).toMatchObject({ prop: 'heading', value: 'Where we can help' });
    const inField = headingTarget(writtenTitle('{heading}'))!;
    expect(inField).toMatchObject({ prop: 'heading', value: 'Where we can help' });
    expect(inField.parts).toBeUndefined();
    // Words the section's own code writes are read as they are.
    expect(headingTarget(writtenTitle('Harbour stories'))).toMatchObject({ nodeId: 'n_lead', prop: '', value: 'Harbour stories' });
    // Shown at another level, or with its heading hidden, the section holds no title.
    expect(headingTarget(writtenTitle('Harbour stories', { headingLevel: 'h2' }))?.value).not.toBe('Harbour stories');
    const hiding = writtenTitle('Harbour stories');
    const page = hiding.pages[hiding.site.homePageId];
    const node = { ...page.nodes.n_lead, overrides: { heading: { base: { hidden: true } } } };
    const hidden = {
      ...hiding,
      pages: { ...hiding.pages, [page.id]: { ...page, nodes: { ...page.nodes, n_lead: node } } }
    } as ProjectState;
    expect(headingTarget(hidden)?.value).not.toBe('Harbour stories');
    // A section with two lists of posts does not say whose title it shows.
    expect(headingTarget(featuredPost(true))).toMatchObject({ nodeId: 'n_lead', prop: '', value: '' });
  });

  it.each([
    ['a featured post under the section’s label', featuredPost],
    ['the first of a list of posts with no heading of its own', postsLead]
  ])('goes to the post whose title leads the page: %s', (_, make) => {
    const s = make();
    const record = recordOf(s);
    const [{ collectionId, entryId, title }, next] = listedPosts(s);
    expect(headingTarget(s)).toMatchObject({ value: title, entry: { collectionId, entryId } });
    expect(firstStepsDone(s, record).heading).toBe(false);
    const rename = (title: string, id = entryId) => applyOperations(s, [{ type: 'entry.update', collectionId, entryId: id, title }]).state;
    expect(firstStepsDone(rename('Stories from the harbour'), record).heading).toBe(true);
    // Another post renamed, or a sample post left to lead once this one is gone, is no title written.
    expect(firstStepsDone(rename('Stories from the harbour', next.entryId), record).heading).toBe(false);
    const gone = applyOperations(s, [{ type: 'entry.remove', collectionId, entryId }]).state;
    expect(headingTarget(gone)).toMatchObject({ value: next.title, entry: { entryId: next.entryId } });
    expect(firstStepsDone(gone, record).heading).toBe(false);
    // Content mode writes posts, so the step stays, but for one a sync writes.
    expect(shownFirstSteps(locked(s), true)).toContain('heading');
    const posts = s.collections[collectionId];
    const synced = {
      ...s,
      collections: { ...s.collections, [collectionId]: { ...posts, settings: { ...posts.settings, sourceId: 'src' } } }
    };
    expect(shownFirstSteps(locked(synced as ProjectState), true)).not.toContain('heading');
  });

  it('does not tick for the label over a featured post, nor take a post for the title under a section’s own', () => {
    const s = featuredPost();
    expect(firstStepsDone(setProp(s, 'heading', 'Stories from the harbour'), recordOf(s)).heading).toBe(false);
    expect(headingTarget(postsLead('From the journal'))).toMatchObject({ nodeId: 'n_lead', prop: 'heading', value: 'From the journal' });
    expect(headingTarget(postsLead('From the journal'))?.entry).toBeUndefined();
  });
});
