/**
 * Making a page a draft with its links pointed at a published page (#6928): one page.update that leaves nothing for
 * Project health to report about the page, keeps the links drafts hold, and keeps a section only where the chosen
 * page has it.
 */
import { describe, expect, it } from 'vitest';
import type { EditOperation } from '@shared/ops';
import type { LinkValue, ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { pageIds, publicationPlan } from '@generator/checks';
import { pageLinkUses } from '@engine/page-links';
import { shellMenus } from '@engine/tree';
import { menuItems } from '@engine/header-order';
import { parentMap } from '@engine/locks';
import { draftBlockers, planDraftLinks } from '../../src/renderer/src/lib/draft-page';

const apply = (s: ProjectState, ops: EditOperation[]) => applyOperations(s, ops).state;

/** The business starter, About, which its menus and pages link to, and a page that holds a button to About. */
function site() {
  let s = createStarterState('business', 'Harbour Lane Studio', false);
  const about = s.site.pageOrder.find((id) => s.pages[id].title === 'About')!;
  s = apply(s, [
    { type: 'page.create', pageId: 'pg_linker01', title: 'Linker' },
    { type: 'node.insert', owner: { kind: 'page', id: 'pg_linker01' }, newNodeId: 'n_link0001', primitive: 'button', text: 'Our team' }
  ]);
  return { s, about, home: s.site.homePageId };
}

const setLink = (pageId: string, nodeId: string, value: LinkValue): EditOperation => ({
  type: 'node.setContent',
  owner: { kind: 'page', id: pageId },
  nodeId,
  field: 'link',
  value
});

const linkOf = (s: ProjectState, pageId: string, nodeId: string) => (s.pages[pageId].nodes[nodeId] as { link?: LinkValue }).link;
const toPage = (s: ProjectState, pageId: string) => publicationPlan(s).draftLinks.filter((l) => l.pageId === pageId);
const menuTargets = (s: ProjectState) =>
  (['header', 'footer'] as const).flatMap((part) =>
    shellMenus(s, part).flatMap((m) => (menuItems(m) ?? []).map((it) => (it?.link as LinkValue | undefined)?.target))
  );

describe('making a page a draft with its links pointed elsewhere (#6928)', () => {
  it('leaves no link that stops the export, and keeps the links drafts hold', () => {
    const { s: base, about, home } = site();
    // The button on Linker is a published page's; a draft holds the same link too.
    const s = apply(base, [
      setLink('pg_linker01', 'n_link0001', { type: 'page', target: about }),
      { type: 'page.create', pageId: 'pg_draft001', title: 'Held back' },
      { type: 'node.insert', owner: { kind: 'page', id: 'pg_draft001' }, newNodeId: 'n_link0002', primitive: 'button', text: 'About' },
      setLink('pg_draft001', 'n_link0002', { type: 'page', target: about }),
      { type: 'page.update', pageId: 'pg_draft001', draft: true }
    ]);
    expect(draftBlockers(s, about).length).toBeGreaterThan(1);
    const before = structuredClone(s);
    const after = apply(s, [{ type: 'page.update', pageId: about, draft: true, linksTo: home }]);
    expect(after.pages[about].draft).toBe(true);
    expect(toPage(after, about)).toEqual([]);
    expect(linkOf(after, 'pg_linker01', 'n_link0001')).toEqual({ type: 'page', target: home });
    // The draft's own link never stopped anything: it is left as it was.
    expect(linkOf(after, 'pg_draft001', 'n_link0002')).toEqual({ type: 'page', target: about });
    // The menus' items follow too, while they are not taken out.
    expect(menuTargets(after)).not.toContain(about);
    expect(menuTargets(after).filter((t) => t === home).length).toBeGreaterThan(menuTargets(s).filter((t) => t === home).length);
    expect(s).toEqual(before);
  });

  it('keeps a section only where the chosen page has it', () => {
    const { s: base, about, home } = site();
    const kept = [...pageIds(base, home)][0];
    expect(kept).toBeTruthy();
    const s = apply(base, [
      { type: 'node.insert', owner: { kind: 'page', id: 'pg_linker01' }, newNodeId: 'n_link0003', primitive: 'button', text: 'Team' },
      setLink('pg_linker01', 'n_link0001', { type: 'page', target: about, anchor: kept }),
      setLink('pg_linker01', 'n_link0003', { type: 'page', target: about, anchor: 'nowhere-on-home' })
    ]);
    const after = apply(s, [{ type: 'page.update', pageId: about, draft: true, linksTo: home }]);
    expect(linkOf(after, 'pg_linker01', 'n_link0001')).toEqual({ type: 'page', target: home, anchor: kept });
    expect(linkOf(after, 'pg_linker01', 'n_link0003')).toEqual({ type: 'page', target: home });
  });

  it('keeps a locked menu’s items, and still takes the rest out', () => {
    const { s: base, about, home } = site();
    const footer = shellMenus(base, 'footer')[0].node.id;
    const s = apply(base, [{ type: 'node.setLocked', owner: { kind: 'shell', id: 'footer' }, nodeId: footer, locked: true }]);
    const after = apply(s, [{ type: 'page.update', pageId: about, draft: true, linksTo: home, dropMenuItems: true }]);
    const targets = (part: 'header' | 'footer') =>
      shellMenus(after, part).flatMap((m) => (menuItems(m) ?? []).map((it) => (it?.link as LinkValue | undefined)?.target));
    expect(targets('header')).not.toContain(about);
    expect(targets('header')).toHaveLength(shellMenus(s, 'header').flatMap((m) => menuItems(m) ?? []).length - 1);
    expect(targets('footer')).toContain(about);
    expect(toPage(after, about).every((l) => l.owner.kind === 'shell')).toBe(true);
  });

  it('takes the page’s menu items out instead of pointing them elsewhere', () => {
    const { s, about, home } = site();
    expect(menuTargets(s)).toContain(about);
    const homes = menuTargets(s).filter((t) => t === home).length;
    const after = apply(s, [{ type: 'page.update', pageId: about, draft: true, linksTo: home, dropMenuItems: true }]);
    expect(menuTargets(after)).not.toContain(about);
    expect(menuTargets(after).filter((t) => t === home).length).toBe(homes);
    expect(toPage(after, about)).toEqual([]);
  });

  it('leaves a link inside a locked section for the author, and still makes the draft', () => {
    const { s: base, about, home } = site();
    // The section that holds the button is locked, not the button itself.
    const owner = { kind: 'page' as const, id: 'pg_linker01' };
    const s = apply(base, [
      { type: 'node.insert', owner, newNodeId: 'n_stack001', primitive: 'stack' },
      { type: 'node.insert', owner, parentId: 'n_stack001', newNodeId: 'n_link0005', primitive: 'button', text: 'Our story' },
      setLink('pg_linker01', 'n_link0005', { type: 'page', target: about }),
      { type: 'node.setLocked', owner, nodeId: 'n_stack001', locked: true }
    ]);
    expect(parentMap(s.pages.pg_linker01).get('n_link0005')).toBe('n_stack001');
    const after = apply(s, [{ type: 'page.update', pageId: about, draft: true, linksTo: home }]);
    expect(after.pages[about].draft).toBe(true);
    expect(linkOf(after, 'pg_linker01', 'n_link0005')).toEqual({ type: 'page', target: about });
    expect(toPage(after, about).map((l) => l.nodeId)).toEqual(['n_link0005']);
  });

  it('points a page list’s card at the chosen page, with every link to the page inside it', () => {
    const s = createStarterState('showcase', 'Harbour Lane Studio', false);
    const id = s.site.pageOrder.find((p) => pageLinkUses(s, p).some((u) => u.card))!;
    expect(draftBlockers(s, id).some((l) => l.owner.kind === 'page')).toBe(true);
    const after = apply(s, [{ type: 'page.update', pageId: id, draft: true, linksTo: s.site.homePageId }]);
    expect(toPage(after, id)).toEqual([]);
    // The card stays in its list, opening Home.
    const cards = (st: ProjectState, to: string) => pageLinkUses(st, to).filter((u) => u.card).length;
    expect(cards(after, s.site.homePageId)).toBe(cards(s, s.site.homePageId) + cards(s, id));
  });

  it('points a typed address of the page on the site’s own public URL at the chosen page’s', () => {
    const { s: base, about, home } = site();
    const s = apply(base, [
      { type: 'site.update', baseUrl: 'https://example.com/studio' },
      setLink('pg_linker01', 'n_link0001', { type: 'url', target: `https://example.com/studio${base.pages[about].route}?ref=1#nowhere` })
    ]);
    expect(draftBlockers(s, about).some((l) => l.nodeId === 'n_link0001')).toBe(true);
    const after = apply(s, [{ type: 'page.update', pageId: about, draft: true, linksTo: home }]);
    expect(linkOf(after, 'pg_linker01', 'n_link0001')).toEqual({ type: 'url', target: 'https://example.com/studio/?ref=1' });
    expect(toPage(after, about)).toEqual([]);
  });

  it('tells a typed address apart from a page at the address a probe would take, and survives a malformed section', () => {
    const { s: base, about, home } = site();
    const s = apply(base, [
      { type: 'site.update', baseUrl: 'https://example.com' },
      // Every address the probes would take in turn, were they given out in order.
      ...[0, 1, 2, 3, 4, 5, 6, 7].map((n): EditOperation => ({
        type: 'page.create',
        pageId: `pg_taken00${n}`,
        title: `Taken ${n}`,
        route: `/so-draft-probe-${n}/`
      })),
      setLink('pg_linker01', 'n_link0001', { type: 'url', target: `https://example.com${base.pages[about].route}#%` })
    ]);
    const after = apply(s, [{ type: 'page.update', pageId: about, draft: true, linksTo: home }]);
    expect(linkOf(after, 'pg_linker01', 'n_link0001')).toEqual({ type: 'url', target: 'https://example.com/' });
    expect(toPage(after, about)).toEqual([]);
  });

  it('is refused without making the page a draft, or with no published page to take the links', () => {
    const { s, about, home } = site();
    const refused = (op: Record<string, unknown>) => () => apply(s, [{ type: 'page.update', pageId: about, ...op } as EditOperation]);
    expect(refused({ linksTo: home })).toThrow(/only when the page is made a draft/);
    expect(refused({ draft: false, dropMenuItems: true })).toThrow(/only when the page is made a draft/);
    expect(refused({ draft: true, linksTo: about })).toThrow(/another page/);
    expect(refused({ draft: true, linksTo: 'pg_missing' })).toThrow(/does not exist/);
    const drafted = apply(s, [{ type: 'page.update', pageId: 'pg_linker01', draft: true }]);
    expect(() => apply(drafted, [{ type: 'page.update', pageId: about, draft: true, linksTo: 'pg_linker01' }])).toThrow(/is a draft too/);
  });
});

describe('what Make draft lists before pointing the links elsewhere (#6928)', () => {
  it('is what the change does: links that move, menu items taken out, and none left', () => {
    const { s, about, home } = site();
    const blockers = draftBlockers(s, about);
    const plan = planDraftLinks(s, about, home, true)!;
    expect(plan.operation).toEqual({ type: 'page.update', pageId: about, draft: true, linksTo: home, dropMenuItems: true });
    expect(plan.hasMenuItems).toBe(true);
    expect(plan.removed.length).toBeGreaterThan(0);
    expect(plan.removed.every((l) => l.owner.kind === 'shell')).toBe(true);
    expect(plan.moved.length + plan.removed.length).toBe(blockers.length);
    expect(plan.remaining).toEqual([]);
    expect(plan.exposed).toEqual([]);
    // Kept in the menus, they move with the rest.
    const kept = planDraftLinks(s, about, home, false)!;
    expect(kept.operation).toEqual({ type: 'page.update', pageId: about, draft: true, linksTo: home });
    expect(kept.removed).toEqual([]);
    expect(kept.moved).toHaveLength(blockers.length);
  });

  it('lists a link the change can’t reach as still stopping the export', () => {
    const { s: base, about, home } = site();
    const s = apply(base, [
      setLink('pg_linker01', 'n_link0001', { type: 'page', target: about }),
      { type: 'node.setLocked', owner: { kind: 'page', id: 'pg_linker01' }, nodeId: 'n_link0001', locked: true }
    ]);
    const plan = planDraftLinks(s, about, home, true)!;
    expect(plan.remaining.map((l) => l.nodeId)).toEqual(['n_link0001']);
    expect(plan.moved.some((l) => l.nodeId === 'n_link0001')).toBe(false);
    expect(plan.removed.some((l) => l.nodeId === 'n_link0001')).toBe(false);
  });

  it('is nothing for a page no link stops, or a choice the project refuses', () => {
    const { s, about } = site();
    expect(planDraftLinks(s, 'pg_linker01', s.site.homePageId, true)).toBeNull();
    expect(planDraftLinks(s, about, about, true)).toBeNull();
  });
});
