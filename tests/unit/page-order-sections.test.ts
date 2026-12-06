/**
 * Every edit leaves each page's subpages, at any depth, straight after it in `site.pageOrder`, siblings keeping their
 * order (#2716): a reorder, a page named to follow one in another section, a new Home, a removal or a copy never
 * leaves a section split, and a header menu following the pages takes the order saved.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ListItem, ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { headerMenu } from '@engine/tree';
import { pageRows, parentFirstOrder } from '@shared/page-tree';
import { executeTool, type ToolHost } from '@agent/tools';
import { ProjectSession } from '../../src/main/project/session';

const fresh = () => createStarterState('business', 'Test Studio', false);
const apply = (s: ProjectState, ops: EditOperation[]) => applyOperations(s, ops).state;
const titles = (s: ProjectState) => s.site.pageOrder.map((id) => s.pages[id].title);
const idOf = (s: ProjectState, title: string) => Object.values(s.pages).find((p) => p.title === title)!.id;
/** Whether the order is the outline Pages draws: no page listed apart from the page it is inside. */
const whole = (s: ProjectState) => expect(pageRows(s.pages, s.site.pageOrder).map((r) => r.id)).toEqual(s.site.pageOrder);

/** Home, About with Team (Hannah inside it) and History, Contact, then Work with Case inside it. */
function site(): ProjectState {
  return apply(fresh(), [
    { type: 'page.create', pageId: 'pg_team0001', title: 'Team', route: '/about/team/' },
    { type: 'page.create', pageId: 'pg_hannah01', title: 'Hannah', route: '/about/team/hannah/' },
    { type: 'page.create', pageId: 'pg_history1', title: 'History', route: '/about/history/' },
    { type: 'page.create', pageId: 'pg_work0001', title: 'Work', route: '/work/' },
    { type: 'page.create', pageId: 'pg_case0001', title: 'Case', route: '/work/case/' }
  ]);
}

describe('the order every edit leaves (#2716)', () => {
  it('starts with each section whole', () => {
    const s = site();
    expect(titles(s)).toEqual(['Home', 'About', 'Team', 'Hannah', 'History', 'Contact', 'Work', 'Case']);
    whole(s);
  });

  it('saves a reorder that lists subpages apart with each after its page, siblings in the order given', () => {
    const s = site();
    const asked = ['Hannah', 'Case', 'History', 'Contact', 'Home', 'Team', 'Work', 'About'].map((t) => idOf(s, t));
    const r = apply(s, [{ type: 'page.reorder', pageIds: asked }]);
    // Top level: Contact, Home, Work, About as asked; History before Team inside About; Hannah inside Team.
    expect(titles(r)).toEqual(['Contact', 'Home', 'Work', 'Case', 'About', 'History', 'Team', 'Hannah']);
    whole(r);
    // A reorder that keeps sections whole is saved as given.
    const kept = ['Work', 'Case', 'Home', 'About', 'History', 'Team', 'Hannah', 'Contact'].map((t) => idOf(s, t));
    expect(apply(s, [{ type: 'page.reorder', pageIds: kept }]).site.pageOrder).toEqual(kept);
  });

  it('lists a page named to follow one in another section inside its own section', () => {
    const s = site();
    // Inside About, named to follow Work: the end of About's section, ahead of Contact.
    const inside = apply(s, [
      { type: 'page.create', pageId: 'pg_marcus01', title: 'Marcus', route: '/about/marcus/', afterPageId: 'pg_work0001' }
    ]);
    expect(titles(inside)).toEqual(['Home', 'About', 'Team', 'Hannah', 'History', 'Marcus', 'Contact', 'Work', 'Case']);
    whole(inside);
    // At the top level, named to follow About: after About's whole section, not between About and Team.
    const top = apply(s, [{ type: 'page.create', pageId: 'pg_blog0001', title: 'Blog', route: '/blog/', afterPageId: idOf(s, 'About') }]);
    expect(titles(top)).toEqual(['Home', 'About', 'Team', 'Hannah', 'History', 'Blog', 'Contact', 'Work', 'Case']);
    // Inside Team, named to follow History in About's section: inside Team, after Hannah.
    const deep = apply(s, [
      { type: 'page.create', pageId: 'pg_lee00001', title: 'Lee', route: '/about/team/lee/', afterPageId: 'pg_history1' }
    ]);
    expect(titles(deep)).toEqual(['Home', 'About', 'Team', 'Hannah', 'Lee', 'History', 'Contact', 'Work', 'Case']);
  });

  it('keeps sections whole when a subpage is made Home', () => {
    const s = apply(site(), [{ type: 'page.setHome', pageId: 'pg_team0001' }]);
    // Team leaves About for "/", listed after About's section: Hannah, inside About now its folder has no page, joins it.
    expect(s.pages.pg_team0001.route).toBe('/');
    whole(s);
    expect(titles(s).slice(0, 5)).toEqual(['Home', 'About', 'Hannah', 'History', 'Team']);
  });

  it('keeps sections whole when Home is removed for a subpage that takes its place', () => {
    const s = site();
    const r = apply(s, [{ type: 'page.remove', pageId: s.site.homePageId, replacementPageId: 'pg_team0001' }]);
    expect(r.site.homePageId).toBe('pg_team0001');
    whole(r);
    expect(titles(r)).toEqual(['About', 'Hannah', 'History', 'Team', 'Contact', 'Work', 'Case']);
  });

  it('keeps sections whole when a middle page is removed', () => {
    const s = apply(site(), [
      { type: 'page.create', pageId: 'pg_award001', title: 'Award', route: '/about/team/award/', afterPageId: 'pg_case0001' }
    ]);
    whole(s);
    // Team goes: Hannah and Award are inside About now, where Team was.
    const r = apply(s, [{ type: 'page.remove', pageId: 'pg_team0001' }]);
    expect(titles(r)).toEqual(['Home', 'About', 'Hannah', 'Award', 'History', 'Contact', 'Work', 'Case']);
    whole(r);
  });

  it('lists a parent’s copy after the original’s whole section', () => {
    const s = apply(site(), [{ type: 'page.duplicate', pageId: 'pg_team0001' }]);
    expect(titles(s)).toEqual(['Home', 'About', 'Team', 'Hannah', 'Team copy', 'History', 'Contact', 'Work', 'Case']);
    whole(s);
  });

  it('brings pages a copy’s new address puts inside it to follow the copy', () => {
    // A page in a folder of no page yet, listed after Home: the copy of Work takes that folder's address.
    const base = site();
    const s = apply(base, [
      { type: 'page.create', pageId: 'pg_brief001', title: 'Brief', route: '/work-copy/brief/', afterPageId: base.site.homePageId }
    ]);
    expect(titles(s)).toEqual(['Home', 'Brief', 'About', 'Team', 'Hannah', 'History', 'Contact', 'Work', 'Case']);
    const r = applyOperations(s, [{ type: 'page.duplicate', pageId: 'pg_work0001' }]);
    expect(r.state.pages[(r.results[0] as { pageId: string }).pageId].route).toBe('/work-copy/');
    expect(titles(r.state)).toEqual(['Home', 'About', 'Team', 'Hannah', 'History', 'Contact', 'Work', 'Case', 'Work copy', 'Brief']);
    whole(r.state);
  });

  it('keeps sections whole after each operation of a batch, so a later one names a page where it is listed then', () => {
    const s = site();
    // Marcus, named to follow Work, is listed in About's section before Blog is named to follow him.
    const r = apply(s, [
      { type: 'page.create', pageId: 'pg_marcus01', title: 'Marcus', route: '/about/marcus/', afterPageId: 'pg_work0001' },
      { type: 'page.create', pageId: 'pg_blog0001', title: 'Blog', route: '/blog/', afterPageId: 'pg_marcus01' }
    ]);
    expect(titles(r)).toEqual(['Home', 'About', 'Team', 'Hannah', 'History', 'Marcus', 'Blog', 'Contact', 'Work', 'Case']);
  });

  it('brings a section a hand edit split back together on the next edit that moves a page, and only then', () => {
    const s = site();
    s.site.pageOrder = ['pg_hannah01', ...s.site.pageOrder.filter((id) => id !== 'pg_hannah01')];
    const r = apply(s, [{ type: 'page.update', pageId: 'pg_work0001', route: '/projects/' }]);
    expect(titles(r)).toEqual(['Home', 'About', 'Team', 'Hannah', 'History', 'Contact', 'Work', 'Case']);
    // A page's title or SEO, or an edit that is not to a page, leaves the order alone.
    for (const op of [
      { type: 'page.update', pageId: 'pg_work0001', title: 'Projects', seoTitle: 'Our projects' },
      { type: 'site.update', headerMenuOrder: 'follow' }
    ] as EditOperation[])
      expect(apply(s, [op]).site.pageOrder).toEqual(s.site.pageOrder);
  });

  it('places a new page among whole sections in a project saved with one split', () => {
    const s = site();
    // History listed apart from About, after Work's section (a hand edit).
    s.site.pageOrder = [...s.site.pageOrder.filter((id) => id !== 'pg_history1'), 'pg_history1'];
    // Made inside About with no page named to follow: after History, About's last page, not ahead of it.
    const r = apply(s, [{ type: 'page.create', pageId: 'pg_marcus01', title: 'Marcus', route: '/about/marcus/' }]);
    expect(titles(r)).toEqual(['Home', 'About', 'Team', 'Hannah', 'History', 'Marcus', 'Contact', 'Work', 'Case']);
  });

  it('keeps a header menu that follows the pages in the order saved', () => {
    let s = apply(fresh(), [
      { type: 'page.create', pageId: 'pg_work0001', title: 'Work', addToNavigation: true },
      { type: 'page.create', pageId: 'pg_case0001', title: 'Case', route: '/work/case/', addToNavigation: true },
      { type: 'site.update', headerMenuOrder: 'follow' }
    ]);
    const labels = (x: ProjectState) =>
      ((headerMenu(x)!.node.props.links ?? []) as ListItem[]).map((l) => `${l.sub ? '  ' : ''}${l.label}`);
    expect(labels(s)).toEqual(['Home', 'About', 'Contact', 'Work', '  Case']);
    // Case named first, apart from Work: saved after Work, and the menu follows what is saved.
    s = apply(s, [{ type: 'page.reorder', pageIds: ['Case', 'Work', 'Home', 'Contact', 'About'].map((t) => idOf(s, t)) }]);
    expect(titles(s)).toEqual(['Work', 'Case', 'Home', 'Contact', 'About']);
    expect(labels(s)).toEqual(['Work', '  Case', 'Home', 'Contact', 'About']);
  });
});

describe('parentFirstOrder', () => {
  const routes: Record<string, string> = { home: '/', a: '/a/', ab: '/a/b/', abc: '/a/b/c/', ad: '/A/d/', x: '/x/' };
  const routeOf = (id: string) => routes[id];

  it('is null for an order already whole, or one listing a page twice', () => {
    expect(parentFirstOrder(['home', 'a', 'ab', 'abc', 'ad', 'x'], routeOf)).toBeNull();
    expect(parentFirstOrder(['abc', 'a', 'abc'], routeOf)).toBeNull();
  });

  it('moves each page after its parent at any depth, comparing addresses as case-insensitive file systems do', () => {
    expect(parentFirstOrder(['abc', 'ad', 'x', 'ab', 'home', 'a'], routeOf)).toEqual(['x', 'home', 'a', 'ad', 'ab', 'abc']);
  });

  it('leaves an ID with no page in its slot', () => {
    expect(parentFirstOrder(['ab', 'gone', 'a'], routeOf)).toEqual(['a', 'gone', 'ab']);
  });
});

describe('the AI’s reorder (#2716)', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  it('is told the order saved when it names subpages apart from their page', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'so-page-order-'));
    dirs.push(dir);
    const session = await ProjectSession.create(dir, structuredClone(site()));
    const h: ToolHost = {
      state: () => session.state,
      revision: () => session.revision,
      diagnostics: () => session.diagnostics(),
      apply: async (operations, expectedRevision, label, key) =>
        session.apply({ operations, expectedRevision }, { label, source: 'ai', idempotencyKey: key }),
      compileAll: async () => [],
      inspectLayout: async () => ({}),
      ask: async () => ''
    };
    const asked = ['/about/team/hannah/', '/contact/', '/', '/about/', '/about/team/', '/about/history/', '/work/case/', '/work/'];
    const out = await executeTool('manage_pages', JSON.stringify({ action: 'reorder', pageIds: asked }), h, 'call_reorder_1');
    const saved = ['/contact/', '/', '/about/', '/about/team/', '/about/team/hannah/', '/about/history/', '/work/', '/work/case/'];
    expect(out.content, JSON.stringify(out.content)).toMatchObject({
      ok: true,
      pages: saved,
      note: expect.stringMatching(/subpages named apart from their page were moved to follow it/)
    });
    expect(session.state.site.pageOrder.map((id) => session.state.pages[id].route)).toEqual(saved);
    // Asked again, it changes nothing and says the order it has.
    const revision = session.revision;
    const again = await executeTool('manage_pages', JSON.stringify({ action: 'reorder', pageIds: asked }), h, 'call_reorder_2');
    expect(again.content).toMatchObject({
      ok: true,
      note: expect.stringMatching(/already in that order: \/contact\/, \/, \/about\/, \/about\/team\//)
    });
    expect(session.revision).toBe(revision);
  });
});
