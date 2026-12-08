/**
 * Deleting several pages together from Pages (#4654): the review of what the batch changes, the one batch that does
 * it (tried on a copy first), and its single Undo step.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { InstanceNode, LinkValue, ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { pageLinkUses } from '@engine/page-links';
import { bulkReplacementChoices, planBulkPageRemoval } from '../../src/renderer/src/lib/page-removal';
import { ProjectSession } from '../../src/main/project/session';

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
    expect(bulkReplacementChoices(s, [contact.id])).not.toContain(contact.id);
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
    const plan = planBulkPageRemoval(s, [garden, services, garden, 'pg-gone'], s.site.homePageId);
    expect(plan.blocked).toBeNull();
    expect([...plan.pageIds].sort()).toEqual([services, garden].sort());
    expect(plan.subpages).toBe(1);
    expect(plan.kept).toEqual([ponds]);
    const after = applyOperations(s, plan.operations!).state;
    expect(after.pages[ponds].route).toBe('/services/ponds/');
    expect(planBulkPageRemoval(s, ['pg-gone'], s.site.homePageId).operations).toBeNull();
  });

  it('refuses, with the engine’s reason, a batch the engine would refuse', () => {
    const { s: start, contact, about } = site();
    // A locked element on the second page stops the whole batch, before anything is sent.
    const s = structuredClone(start);
    const node = Object.values(s.pages[about.id].nodes)[0];
    node.locked = true;
    const plan = planBulkPageRemoval(s, [contact.id, about.id], s.site.homePageId);
    expect(plan.operations).toBeNull();
    expect(plan.blocked).toMatch(/locked/);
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
    await session.undo();
    expect(keep(session.state)).toEqual(before);
  });
});
