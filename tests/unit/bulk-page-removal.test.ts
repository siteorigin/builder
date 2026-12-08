/**
 * Deleting several pages together from Pages (#4654): the review of what the batch changes, the one batch that does
 * it (tried on a copy first), and its single Undo step.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { GraphNode, InstanceNode, LinkValue, ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { pageLinkUses } from '@engine/page-links';
import { bulkReplacementChoices, planBulkPageRemoval } from '../../src/renderer/src/lib/page-removal';
import { ProjectSession } from '../../src/main/project/session';
import { makeInstance } from '@engine/install';
import { pageIds } from '@generator/checks';
import { P, prop, tok } from '@catalogue/dsl';
import { FOUNDATION_AUTHOR, projectDesign } from './fixtures/packs';

const pageAt = (s: ProjectState, route: string) => s.site.pageOrder.map((id) => s.pages[id]).find((p) => p.route === route)!;
const headerOf = (s: ProjectState) => s.site.shell.header.nodes[s.site.shell.header.rootIds[0]] as InstanceNode;
const header = { kind: 'shell' as const, id: 'header' };

/** The business starter, with the header's action sent to Contact, and About's own link to Contact kept. */
function site() {
  let s = createStarterState('business', 'Test Studio', false);
  const contact = pageAt(s, '/contact/');
  const about = pageAt(s, '/about/');
  s = applyOperations(s, [
    { type: 'instance.setProp', owner: header, nodeId: headerOf(s).id, prop: 'ctaLink', value: { type: 'page', target: contact.id } }
  ]).state;
  return { s, contact, about };
}

/** A section built in the editor, which renders the ID in-page links jump to, placed at the end of a page. */
function placeSection(s: ProjectState, pageId: string, anchor: string) {
  const def = projectDesign(s, {
    componentId: 'test.hours',
    name: 'Opening hours',
    properties: { heading: P.str('Heading', 'Opening hours') },
    parts: { root: { nodeId: 'root', label: 'Section', styleControls: ['paddingBlock'] } },
    build: (b) =>
      b.el('root', 'section', { name: 'Section', styles: { paddingBlock: tok('space.3xl') } }, [
        b.text('heading', 'h2', prop('heading'), { name: 'Heading' })
      ])
  });
  const node = makeInstance(def);
  const page = s.pages[pageId];
  page.nodes[node.id] = node as GraphNode;
  page.rootIds.push(node.id);
  return applyOperations(s, [
    { type: 'node.setContent', owner: { kind: 'page', id: pageId }, nodeId: node.id, field: 'anchor', value: anchor }
  ]).state;
}

describe('planBulkPageRemoval', () => {
  it('deletes pages that link to each other in one batch, sending only the rest of the site’s links to the replacement', () => {
    const { s, contact, about } = site();
    // About links to Contact: a link that goes with About, so it needs no place of its own.
    expect(pageLinkUses(s, contact.id).some((u) => u.owner.kind === 'page' && u.owner.id === about.id)).toBe(true);
    const home = s.site.homePageId;
    const plan = planBulkPageRemoval(s, [contact.id, about.id], home);
    expect(plan.blocked).toBeNull();
    expect(plan.operations).toHaveLength(2);
    expect(plan.operations!.every((op) => op.type === 'page.remove' && op.replacementPageId === home)).toBe(true);
    // Every link listed is the rest of the site's: none is held on a page that goes.
    expect(plan.uses.length).toBeGreaterThan(0);
    expect(plan.uses.some((u) => u.owner.kind === 'page' && (u.owner.id === about.id || u.owner.id === contact.id))).toBe(false);
    expect(plan.uses.some((u) => u.owner.kind === 'shell' && u.owner.id === 'header')).toBe(true);
    // Their own header and footer menu items go with them: two pages, each in both menus.
    expect([...plan.menu].sort()).toEqual(['About', 'About', 'Contact', 'Contact']);
    const after = applyOperations(s, plan.operations!).state;
    expect(after.pages[contact.id]).toBeUndefined();
    expect(after.pages[about.id]).toBeUndefined();
    expect(headerOf(after).props.ctaLink as LinkValue).toEqual({ type: 'page', target: home });
    expect(JSON.stringify(after)).not.toContain(contact.id);
    expect(JSON.stringify(after)).not.toContain(about.id);
    // The project itself is untouched by the dry run.
    expect(s.pages[contact.id]).toBeDefined();
  });

  it('never deletes the home page or every page with others', () => {
    const { s, contact } = site();
    const home = s.site.homePageId;
    const withHome = planBulkPageRemoval(
      s,
      [home, contact.id],
      s.site.pageOrder.find((id) => id !== home && id !== contact.id)
    );
    expect(withHome.operations).toBeNull();
    expect(withHome.blocked).toMatch(/home page/);
    const all = planBulkPageRemoval(s, s.site.pageOrder, undefined);
    expect(all.operations).toBeNull();
  });

  it('asks for a published page that stays to take the links', () => {
    const { s, contact, about } = site();
    expect(planBulkPageRemoval(s, [contact.id], about.id).blocked).toBeNull();
    // One that goes too, or none, is refused.
    expect(planBulkPageRemoval(s, [contact.id, about.id], about.id).operations).toBeNull();
    expect(planBulkPageRemoval(s, [contact.id], undefined).operations).toBeNull();
    expect(planBulkPageRemoval(s, [contact.id], 'pg-gone').operations).toBeNull();
    // A draft is never offered.
    const drafted = applyOperations(s, [{ type: 'page.update', pageId: about.id, draft: true }]).state;
    expect(planBulkPageRemoval(drafted, [contact.id], about.id).operations).toBeNull();
    expect(bulkReplacementChoices(drafted, [contact.id])).not.toContain(about.id);
    expect(bulkReplacementChoices(drafted, [contact.id])[0]).toBe(s.site.homePageId);
    expect(bulkReplacementChoices(s, [contact.id])).toEqual([s.site.homePageId, about.id]);
  });

  it('counts subpages, keeps the pages left under them, and drops pages already gone', () => {
    const { s: start } = site();
    let s = start;
    const made = (title: string, route: string) => {
      const r = applyOperations(s, [{ type: 'page.create', title, route }]);
      s = r.state;
      return r.results[0].pageId as string;
    };
    const services = made('Services', '/services/');
    const garden = made('Garden design', '/services/garden-design/');
    const ponds = made('Ponds', '/services/ponds/');
    const lawns = made('Lawns', '/services/garden-design/lawns/');
    const plan = planBulkPageRemoval(s, [lawns, garden, services, garden, 'pg-gone'], s.site.homePageId);
    expect(plan.blocked).toBeNull();
    // In site order, each once.
    expect(plan.pageIds).toEqual(s.site.pageOrder.filter((id) => id === services || id === garden || id === lawns));
    // Garden design and Lawns (two levels down) are both inside Services.
    expect(plan.subpages).toBe(2);
    expect(plan.kept).toEqual([ponds]);
    expect(planBulkPageRemoval(s, [garden], s.site.homePageId).kept).toEqual([lawns]);
    const after = applyOperations(s, plan.operations!).state;
    expect(after.pages[ponds].route).toBe('/services/ponds/');
    expect(planBulkPageRemoval(s, ['pg-gone'], s.site.homePageId).operations).toBeNull();
  });

  it('sends links to a section of a page going to the top of the replacement, even where it has that section', () => {
    const { s: start, contact, about } = site();
    const home = start.site.homePageId;
    let s = placeSection(placeSection(start, contact.id, 'studio-hours'), home, 'studio-hours');
    s = applyOperations(s, [
      {
        type: 'instance.setProp',
        owner: header,
        nodeId: headerOf(s).id,
        prop: 'ctaLink',
        value: { type: 'page', target: contact.id, anchor: 'studio-hours' }
      }
    ]).state;
    expect(pageIds(s, home).has('studio-hours')).toBe(true);
    // One page on its own keeps the section Home has: the engine's own rule, unchanged.
    expect(
      headerOf(applyOperations(s, [{ type: 'page.remove', pageId: contact.id, replacementPageId: home }]).state).props.ctaLink
    ).toEqual({
      type: 'page',
      target: home,
      anchor: 'studio-hours'
    });
    const plan = planBulkPageRemoval(s, [contact.id, about.id], home);
    expect(plan.blocked).toBeNull();
    expect(plan.uses.some((u) => u.link.anchor === 'studio-hours')).toBe(true);
    expect(headerOf(applyOperations(s, plan.operations!).state).props.ctaLink).toEqual({ type: 'page', target: home });
  });

  it('refuses a batch whose cards take away a section the rest of the site still links to', () => {
    const s = createStarterState('business', 'Test Studio', false);
    // Cards that show only while they have a page to link to, the list's section going with its last card.
    const def = FOUNDATION_AUTHOR.managed({
      componentId: 'test.bare-cards',
      name: 'Bare cards',
      description: '',
      category: 'custom',
      tags: [],
      icon: 'square',
      properties: {
        items: P.list('Cards', 'Card', { pageLink: P.link('Page'), title: P.str('Title', '') }, [], {
          titleField: 'title',
          pageTeaser: { link: 'pageLink', title: 'title' }
        })
      },
      parts: { root: { nodeId: 'root', label: 'Section' } },
      build: (b) =>
        b.el('root', 'ul', { collapseEmpty: true }, [
          b.repeat('cards', 'items', [
            b.el('card', 'li', { when: { $item: 'pageLink' } }, [b.link('link', { $item: 'pageLink' }, { $item: 'title' }, 'plain')])
          ])
        ])
    });
    def.id = 'proj.bare-cards';
    def.owner = 'project';
    s.components[def.id] = def;
    const r = applyOperations(s, [
      { type: 'page.create', pageId: 'pg_a', title: 'A', route: '/a/' },
      { type: 'page.create', pageId: 'pg_b', title: 'B', route: '/b/' }
    ]).state;
    const home = r.pages[r.site.homePageId];
    home.nodes.n_cards = {
      id: 'n_cards',
      kind: 'instance',
      definitionId: def.id,
      anchor: 'cards',
      props: { items: [{ id: 'i_1', pageLink: { type: 'page', target: 'pg_a' }, title: '' }] }
    };
    home.rootIds.push('n_cards');
    // The header's action already jumps to Home's #cards, which shows only while A's card is there.
    const linked = applyOperations(r, [
      {
        type: 'instance.setProp',
        owner: header,
        nodeId: headerOf(r).id,
        prop: 'ctaLink',
        value: { type: 'page', target: r.site.homePageId, anchor: 'cards' }
      }
    ]).state;
    const plan = planBulkPageRemoval(linked, ['pg_a', 'pg_b'], linked.site.homePageId);
    expect(plan.operations).toBeNull();
    expect(plan.blocked).toMatch(/section that is no longer there/);
    expect(planBulkPageRemoval(linked, ['pg_b'], linked.site.homePageId).operations).not.toBeNull();
  });

  it('refuses, with the engine’s reason, a batch the engine would refuse', () => {
    const { s: start, contact, about } = site();
    // A locked element on the page removed second stops the whole batch, before anything is sent, and says which page.
    const s = structuredClone(start);
    const order = s.site.pageOrder.filter((id) => id === contact.id || id === about.id);
    const last = s.pages[order[1]];
    Object.values(last.nodes)[0].locked = true;
    const plan = planBulkPageRemoval(s, [contact.id, about.id], s.site.homePageId);
    expect(plan.operations).toBeNull();
    expect(plan.blocked).toMatch(new RegExp(`^“${last.title}” can’t be deleted: .*locked`));
    expect(plan.blocked).not.toMatch(/^Operation/);
  });
});

describe('deleting several pages in a session', () => {
  const dirs: string[] = [];
  afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

  it('undoes every page and moved link in one step', async () => {
    const { s: start, contact, about } = site();
    const dir = mkdtempSync(join(tmpdir(), 'so-bulk-remove-'));
    dirs.push(dir);
    const session = await ProjectSession.create(dir, start);
    const keep = (st: ProjectState) => JSON.parse(JSON.stringify({ site: st.site, pages: st.pages, components: st.components }));
    const before = keep(session.state);
    const plan = planBulkPageRemoval(session.state, [contact.id, about.id], session.state.site.homePageId);
    expect(
      (await session.apply({ operations: plan.operations!, expectedRevision: session.revision }, { label: 'Delete 2 pages' })).ok
    ).toBe(true);
    expect(session.state.pages[contact.id]).toBeUndefined();
    expect(session.state.pages[about.id]).toBeUndefined();
    expect(headerOf(session.state).props.ctaLink).toEqual({ type: 'page', target: session.state.site.homePageId });
    await session.undo();
    expect(keep(session.state)).toEqual(before);
  });
});
