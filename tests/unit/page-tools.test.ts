/**
 * A small model's whole-site run deletes a page and manages old addresses with its own tools (#1909), which it has in
 * place of the raw operations a large model sends: each compiles to one page.remove or redirect.* operation through the
 * session, which validates it and keeps it in History, and the engine's refusals reach the model as they are.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { executeTool, toolsForRun, type ToolHost } from '@agent/tools';
import { checkAuthority, type Authority } from '@agent/scope';
import { findForbiddenShapes, toStrictSchema } from '@agent/strict-schema';
import { envelopeSchema } from '@agent/constrained';
import { redirectRecords } from '@shared/redirects';
import { redirectsRead } from '@agent/context';
import { describeOps } from '@agent/report';
import type { EditOperation } from '@shared/ops';
import { ProjectSession } from '../../src/main/project/session';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

async function sessionFor(): Promise<ProjectSession> {
  const dir = mkdtempSync(join(tmpdir(), 'so-page-tools-'));
  dirs.push(dir);
  return ProjectSession.create(dir, structuredClone(createStarterState('business', 'Riverside Studio', false)));
}

/** A host like the orchestrator's: the run's authority is checked first, then the session applies. */
function hostFor(session: ProjectSession, authority: Authority = { kind: 'site' }): ToolHost {
  return {
    state: () => session.state,
    revision: () => session.revision,
    diagnostics: () => session.diagnostics(),
    apply: async (operations, expectedRevision, label, key) => {
      const denied = checkAuthority(session.state, operations, authority);
      if (denied) return { ok: false, revision: session.revision, error: { code: 'SCOPE_MISMATCH', message: denied, recoverable: true } };
      return session.apply({ operations, expectedRevision }, { label, source: 'ai', idempotencyKey: key });
    },
    compileAll: async () => [],
    inspectLayout: async () => ({}),
    ask: async () => ''
  };
}

let calls = 0;
const tool = (h: ToolHost, name: string, args: unknown) => executeTool(name, JSON.stringify(args), h, `call_${name}_${++calls}`);
const byRoute = (s: ProjectState, route: string) => Object.values(s.pages).find((p) => p.route === route)?.id;
const constrained = { toolCalling: 'constrained-json' as const, contextWindowTokens: 8000 };
const native = { toolCalling: 'native' as const, contextWindowTokens: 200000 };

describe('the page and redirect tools a small model is offered', () => {
  it('are offered to a small model’s whole-site run alone, closed and plain for its grammar', () => {
    const state = createStarterState('business', 'Riverside Studio', false);
    const names = (r: ReturnType<typeof toolsForRun>) => r.tools.map((t) => t.name);
    // Each only once the run opens its group (#5496): page_manage for the pages, seo for the redirects.
    const closed = toolsForRun({ state, selection: null, capabilities: constrained, codeEnabled: false, definitionOps: false });
    for (const n of ['delete_page', 'manage_pages', 'manage_redirects']) expect(names(closed), n).not.toContain(n);
    const pagesOnly = names(
      toolsForRun({ state, selection: null, capabilities: constrained, codeEnabled: false, definitionOps: false, pageManageRequest: true })
    );
    expect(pagesOnly).toEqual(expect.arrayContaining(['delete_page', 'manage_pages']));
    expect(pagesOnly).not.toContain('manage_redirects');
    const small = toolsForRun({
      state,
      selection: null,
      capabilities: constrained,
      codeEnabled: false,
      definitionOps: false,
      pageManageRequest: true,
      seoRequest: true
    });
    expect([small.mode, small.focused]).toEqual(['site', true]);
    expect(names(small)).toEqual(expect.arrayContaining(['delete_page', 'manage_pages', 'manage_redirects']));
    expect(names(small)).not.toContain('apply_operations');
    // A large model sends page.remove and redirect.* as operations; a page run asks to widen first.
    for (const other of [
      toolsForRun({ state, selection: null, capabilities: native, codeEnabled: false, definitionOps: true }),
      toolsForRun({
        state,
        selection: null,
        capabilities: constrained,
        codeEnabled: false,
        definitionOps: false,
        page: { route: '/about/' },
        pageManageRequest: true,
        seoRequest: true
      })
    ]) {
      expect(names(other)).not.toContain('delete_page');
      expect(names(other)).not.toContain('manage_redirects');
      expect(names(other)).not.toContain('manage_pages');
    }
    for (const t of small.tools.filter((x) => x.name === 'delete_page' || x.name === 'manage_pages' || x.name === 'manage_redirects')) {
      expect(findForbiddenShapes(toStrictSchema(t.parameters)), t.name).toEqual([]);
      expect(t.brief, t.name).toBeTruthy();
    }
    for (const compact of [false, true]) expect(findForbiddenShapes(envelopeSchema(small.tools, { compact }))).toEqual([]);
  });

  it('offers the site and page settings in the macro tools to a focused run alone (#1950)', () => {
    const state = createStarterState('business', 'Riverside Studio', false);
    const props = (r: ReturnType<typeof toolsForRun>, name: string) =>
      Object.keys((r.tools.find((t) => t.name === name)!.parameters as { properties: Record<string, unknown> }).properties);
    const settings = {
      update_site_brand: [
        'colorScheme',
        'regenerateDarkPalette',
        'lightPaletteFromDark',
        'favicon',
        'direction',
        'headerMenuOrder',
        'notFoundHeading'
      ],
      update_site_seo: ['favicon', 'search'],
      upsert_page_with_sections: ['showHeader', 'showFooter', 'searchHidden', 'preferStaticHtml']
    };
    // A small model's site run sets them once it opens brand and seo (#5496), and is offered neither tool before.
    const closed = toolsForRun({ state, selection: null, capabilities: constrained, codeEnabled: false, definitionOps: false });
    for (const name of ['update_site_brand', 'update_site_seo', 'update_page_seo'])
      expect(
        closed.tools.map((t) => t.name),
        name
      ).not.toContain(name);
    const small = toolsForRun({
      state,
      selection: null,
      capabilities: constrained,
      codeEnabled: false,
      definitionOps: false,
      brandRequest: true,
      seoRequest: true
    });
    // A large model sends them as operations, so its window keeps the room for reads.
    const large = toolsForRun({ state, selection: null, capabilities: native, codeEnabled: true, definitionOps: true });
    expect([small.focused, large.focused]).toEqual([true, false]);
    for (const [name, fields] of Object.entries(settings)) {
      expect(props(small, name), name).toEqual(expect.arrayContaining(fields));
      for (const field of fields) expect(props(large, name), `${name}.${field}`).not.toContain(field);
    }
    expect(small.tools.find((t) => t.name === 'update_site_brand')!.description).toContain('colorScheme');
    expect(large.tools.find((t) => t.name === 'update_site_brand')!.description).not.toContain('colorScheme');
    expect(large.tools.find((t) => t.name === 'update_site_seo')!.description).not.toContain('favicon');
  });

  it("offers a focused run the visitors' language selector only once it has pages to show on, or is on (#1868)", () => {
    const state = createStarterState('business', 'Riverside Studio', false);
    const offered = (s: ProjectState) =>
      Object.keys(
        (
          toolsForRun({
            state: s,
            selection: null,
            capabilities: constrained,
            codeEnabled: false,
            definitionOps: false,
            brandRequest: true
          }).tools.find((t) => t.name === 'update_site_brand')!.parameters as { properties: Record<string, unknown> }
        ).properties
      ).includes('languageSelector');
    // A single-language site has no page it would show on, so its window keeps the room.
    expect(offered(state)).toBe(false);
    const [home, about] = Object.values(state.pages);
    // One page in a translation group links nothing yet.
    const alone = structuredClone(state);
    alone.pages[home.id] = { ...home, translationGroup: 'g1' };
    expect(offered(alone)).toBe(false);
    const linked = structuredClone(alone);
    linked.pages[about.id] = { ...about, language: 'fr', translationGroup: 'g1' };
    expect(offered(linked)).toBe(true);
    // Once on, it is offered so it can be turned off again.
    expect(offered({ ...state, site: { ...state.site, languageSelector: true } })).toBe(true);
    // A large model sets it with site.update.
    const large = toolsForRun({ state: linked, selection: null, capabilities: native, codeEnabled: true, definitionOps: true });
    expect(
      Object.keys(
        (large.tools.find((t) => t.name === 'update_site_brand')!.parameters as { properties: Record<string, unknown> }).properties
      )
    ).not.toContain('languageSelector');
  });
});

describe('delete_page', () => {
  it('deletes a page by its route, pointing links to it at the page named, and is undone in one step', async () => {
    const session = await sessionFor();
    const h = hostFor(session);
    const about = byRoute(session.state, '/about/')!;
    const contact = byRoute(session.state, '/contact/')!;
    // Links still go to About: the engine says so, and nothing changes.
    const before = session.revision;
    const linked = await tool(h, 'delete_page', { pageId: '/about/' });
    expect(linked.content).toMatchObject({
      ok: false,
      error: { code: 'VALIDATION_FAILED', message: expect.stringMatching(/point to "About"\. Choose a replacement page/) }
    });
    expect(session.revision).toBe(before);
    const gone = await tool(h, 'delete_page', { pageId: '/about/', replacementPageId: '/contact/' });
    expect(gone.content, JSON.stringify(gone.content)).toMatchObject({ ok: true, pageId: about, deleted: true });
    expect(Object.hasOwn(session.state.pages, about)).toBe(false);
    expect(session.state.pages[contact]).toBeDefined();
    expect((await session.undo()).ok).toBe(true);
    expect(session.state.pages[about]?.route).toBe('/about/');
  });

  it('refuses a page it does not have, a replacement that is the page itself, and Home without the page that takes its place', async () => {
    const session = await sessionFor();
    const h = hostFor(session);
    const start = session.state;
    const refused = async (args: Record<string, unknown>, message: RegExp) =>
      expect((await tool(h, 'delete_page', args)).content).toMatchObject({ ok: false, error: { message: expect.stringMatching(message) } });
    await refused({ pageId: '/services/' }, /there is no page "\/services\/"\. Pages: .*\/about\//);
    await refused({ pageId: '/about/', replacementPageId: '/about/' }, /links go to another page than the one deleted/);
    await refused({ pageId: '/about/', newHome: true }, /only Home is replaced by a new, empty Home/);
    await refused({ pageId: '/', newHome: true, replacementPageId: '/about/' }, /send newHome or replacementPageId, not both/);
    await refused({ pageId: '/' }, /Home is deleted only with the page that moves to "\/" in its place/);
    expect(session.state).toBe(start);
    // With a new, empty Home in its place, it goes.
    const home = session.state.site.homePageId;
    const blank = await tool(h, 'delete_page', { pageId: '/', newHome: true });
    expect(blank.content, JSON.stringify(blank.content)).toMatchObject({ ok: true, deleted: true });
    expect(Object.hasOwn(session.state.pages, home)).toBe(false);
    expect(session.state.pages[session.state.site.homePageId].route).toBe('/');
  });

  it('deletes Home with the page the user chose moving to "/"', async () => {
    const session = await sessionFor();
    const about = byRoute(session.state, '/about/')!;
    const gone = await tool(hostFor(session), 'delete_page', { pageId: '/', replacementPageId: '/about/' });
    expect(gone.content, JSON.stringify(gone.content)).toMatchObject({ ok: true, deleted: true });
    expect(session.state.site.homePageId).toBe(about);
    expect(session.state.pages[about].route).toBe('/');
  });

  it('says which old addresses lead to the page, and lets them go only when told to (#5939)', async () => {
    const session = await sessionFor();
    const h = hostFor(session);
    const about = byRoute(session.state, '/about/')!;
    expect((await tool(h, 'manage_redirects', { action: 'add', from: '/team/', pageId: '/about/' })).content).toMatchObject({ ok: true });
    const contact = byRoute(session.state, '/contact/')!;
    // The refusal for its links names the old address too, which would follow them.
    expect((await tool(h, 'delete_page', { pageId: '/about/' })).content).toMatchObject({
      ok: false,
      error: { message: expect.stringMatching(/point to "About".* 1 old address \(\/team\/\) sends visitors there too/) }
    });
    const sent = await tool(h, 'delete_page', { pageId: '/about/', replacementPageId: '/contact/' });
    expect(sent.content, JSON.stringify(sent.content)).toMatchObject({ ok: true, deleted: true });
    expect(session.state.site.redirects).toMatchObject([{ from: '/team/', pageId: contact }]);
    expect((await session.undo()).ok).toBe(true);
    const retired = await tool(h, 'delete_page', { pageId: '/about/', replacementPageId: '/contact/', retireOldAddresses: true });
    expect(retired.content, JSON.stringify(retired.content)).toMatchObject({ ok: true, deleted: true });
    expect(session.state.site.redirects).toBeUndefined();
    expect((await session.undo()).ok).toBe(true);
    // Never exported there, so nobody has its address to keep; and keeping it names the page it opens.
    for (const [args, message] of [
      [{ replacementPageId: '/contact/', keepAddress: true }, /never exported with “About” there/],
      [{ keepAddress: true }, /name the page its address sends visitors to/]
    ] as const)
      expect((await tool(h, 'delete_page', { pageId: '/about/', ...args })).content).toMatchObject({
        ok: false,
        error: { message: expect.stringMatching(message) }
      });
    expect(session.state.pages[about]).toBeDefined();
  });

  it('is refused in a run limited to one page, as the operation it sends reaches the whole site', async () => {
    const session = await sessionFor();
    const about = byRoute(session.state, '/about/')!;
    const h = hostFor(session, { kind: 'page', pageId: about, label: 'the About page' });
    expect((await tool(h, 'delete_page', { pageId: '/about/', replacementPageId: '/contact/' })).content).toMatchObject({
      ok: false,
      error: { code: 'SCOPE_MISMATCH' }
    });
    expect(session.state.pages[about]).toBeDefined();
  });
});

describe('manage_redirects', () => {
  it('adds, changes and removes a redirect from an old address', async () => {
    const session = await sessionFor();
    const h = hostFor(session);
    const contact = byRoute(session.state, '/contact/')!;
    expect((await tool(h, 'manage_redirects', { action: 'add', from: '/old-services/', to: '/about/' })).content).toMatchObject({
      ok: true
    });
    expect(redirectRecords(session.state)).toContainEqual(expect.objectContaining({ from: '/old-services/', to: '/about/' }));
    expect((await tool(h, 'manage_redirects', { action: 'update', from: '/old-services/', pageId: '/contact/' })).content).toMatchObject({
      ok: true
    });
    expect(redirectRecords(session.state).find((r) => r.from === '/old-services/')).toMatchObject({ pageId: contact });
    expect((await tool(h, 'manage_redirects', { action: 'remove', from: '/old-services/' })).content).toMatchObject({ ok: true });
    expect(redirectRecords(session.state).some((r) => r.from === '/old-services/')).toBe(false);
    // To an entry, which it follows wherever it moves.
    await session.apply(
      {
        operations: [
          { type: 'collection.create', collectionId: 'posts' },
          { type: 'entry.create', collectionId: 'posts', entryId: 'en_kiln', title: 'New kiln', publishedAt: '2026-04-01', draft: false }
        ],
        expectedRevision: session.revision
      },
      { label: 'Add a post' }
    );
    expect((await tool(h, 'manage_redirects', { action: 'add', from: '/kiln/', entryId: 'en_kiln' })).content).toMatchObject({ ok: true });
    expect(redirectRecords(session.state).find((r) => r.from === '/kiln/')).toMatchObject({ entryId: 'en_kiln' });
    expect((await tool(h, 'manage_redirects', { action: 'update', from: '/kiln/', entryId: 'en_kiln' })).content).toMatchObject({
      ok: true
    });
  });

  it('makes a redirect temporary, and keeps it so until told otherwise (#2238)', async () => {
    const session = await sessionFor();
    const h = hostFor(session);
    const kept = () => redirectRecords(session.state).find((r) => r.from === '/latest/');
    expect(
      (await tool(h, 'manage_redirects', { action: 'add', from: '/latest/', to: '/about/?v=2#team', temporary: true })).content
    ).toMatchObject({ ok: true });
    expect(kept()).toMatchObject({ to: '/about/?v=2#team', temporary: true });
    await tool(h, 'manage_redirects', { action: 'update', from: '/latest/', to: '/contact/' });
    expect(kept()).toMatchObject({ to: '/contact/', temporary: true });
    await tool(h, 'manage_redirects', { action: 'update', from: '/latest/', to: '/contact/', temporary: false });
    expect(kept()).not.toHaveProperty('temporary');
    expect((await tool(h, 'manage_redirects', { action: 'remove', from: '/latest/', temporary: false })).content).toMatchObject({
      ok: false
    });
    expect(kept()).toBeDefined();
    await tool(h, 'manage_redirects', { action: 'update', from: '/latest/', to: '/about/?v=2#team', temporary: true });
    expect(redirectsRead(session.state).redirects).toContainEqual(
      expect.objectContaining({ from: '/latest/', temporary: true, leadsTo: '/about/?v=2#team' })
    );
  });

  it('refuses a target it cannot send to as asked, and names the old addresses it keeps for one it does not', async () => {
    const session = await sessionFor();
    const h = hostFor(session);
    await tool(h, 'manage_redirects', { action: 'add', from: '/old-home/', to: '/' });
    const refused = async (args: Record<string, unknown>, message: RegExp) =>
      expect((await tool(h, 'manage_redirects', args)).content).toMatchObject({
        ok: false,
        error: { message: expect.stringMatching(message) }
      });
    await refused({ action: 'add', from: '/old-team/' }, /add names exactly one of pageId, entryId, assetId or to/);
    await refused(
      { action: 'add', from: '/old-team/', to: '/about/', pageId: '/contact/' },
      /add names exactly one of pageId, entryId, assetId or to/
    );
    await refused({ action: 'update', from: '/old-home/', pageId: '/services/' }, /there is no page "\/services\/"/);
    await refused({ action: 'remove', from: '/old-home/', to: '/' }, /remove takes only from/);
    await refused({ action: 'remove', from: '/old-home/', assetId: 'a_fees' }, /remove takes only from/);
    await refused({ action: 'add', from: '/old-fees.pdf', assetId: 'a_gone' }, /document to send visitors to does not exist/);
    await tool(h, 'manage_redirects', { action: 'add', from: '/old-contact/', pageId: '/contact/' });
    await refused(
      { action: 'remove', from: '/never-kept/' },
      /not an old address the site keeps\. Old addresses it keeps: \/old-home\/ → \/, \/old-contact\/ → \/contact\//
    );
  });
});

describe('manage_pages', () => {
  it('duplicates a page beside the original, with the title and draft asked for, and undo removes the copy', async () => {
    const session = await sessionFor();
    const h = hostFor(session);
    const about = byRoute(session.state, '/about/')!;
    const copied = await tool(h, 'manage_pages', { action: 'duplicate', pageId: '/about/', title: 'About the team', draft: true });
    const content = copied.content as unknown as { ok: boolean; pageId: string; route: string };
    expect(content, JSON.stringify(content)).toMatchObject({
      ok: true,
      pageId: expect.any(String),
      route: expect.stringMatching(/^\/about-the-team\/?$/),
      draft: true
    });
    const copy = session.state.pages[content.pageId];
    expect(copy).toMatchObject({ title: 'About the team', draft: true, route: content.route });
    // Its sections come with it.
    expect(copy.rootIds.length).toBe(session.state.pages[about].rootIds.length);
    expect(copy.rootIds.length).toBeGreaterThan(0);
    expect(session.state.site.pageOrder.indexOf(content.pageId)).toBe(session.state.site.pageOrder.indexOf(about) + 1);
    expect((await session.undo()).ok).toBe(true);
    expect(Object.hasOwn(session.state.pages, content.pageId)).toBe(false);
  });

  it('reorders every page, by ID or route, and refuses a list that leaves a page out', async () => {
    const session = await sessionFor();
    const h = hostFor(session);
    const before = session.state.site.pageOrder;
    const contact = byRoute(session.state, '/contact/')!;
    const about = byRoute(session.state, '/about/')!;
    // A partial list would move the pages it names ahead of the rest, Home included: it is refused, naming the others.
    const partial = await tool(h, 'manage_pages', { action: 'reorder', pageIds: ['/contact/', about] });
    expect(partial.content).toMatchObject({
      ok: false,
      error: { message: expect.stringMatching(/name every page once, in its new order\. Not named: .*\(\/\)/) }
    });
    expect(session.state.site.pageOrder).toEqual(before);
    const next = [contact, about, ...before.filter((id) => id !== contact && id !== about)];
    const moved = await tool(h, 'manage_pages', { action: 'reorder', pageIds: next.map((id) => (id === contact ? '/contact/' : id)) });
    expect(moved.content, JSON.stringify(moved.content)).toMatchObject({
      ok: true,
      pages: next.map((id) => session.state.pages[id].route)
    });
    expect(session.state.site.pageOrder).toEqual(next);
    // The same order again changes nothing.
    const revision = session.revision;
    expect((await tool(h, 'manage_pages', { action: 'reorder', pageIds: next })).content).toMatchObject({
      ok: true,
      note: expect.stringMatching(/already in that order/)
    });
    expect(session.revision).toBe(revision);
  });

  it('makes a published page Home, moving the previous Home to an address of its own', async () => {
    const session = await sessionFor();
    const h = hostFor(session);
    const home = session.state.site.homePageId;
    const about = byRoute(session.state, '/about/')!;
    const made = await tool(h, 'manage_pages', { action: 'setHome', pageId: '/about/' });
    expect(made.content, JSON.stringify(made.content)).toMatchObject({
      ok: true,
      homePageId: about,
      previousHome: { pageId: home, route: expect.not.stringMatching(/^\/$/) }
    });
    expect(session.state.site.homePageId).toBe(about);
    expect(session.state.pages[about].route).toBe('/');
    expect((await tool(h, 'manage_pages', { action: 'setHome', pageId: '/' })).content).toMatchObject({
      ok: true,
      note: expect.stringMatching(/already the Home page/)
    });
  });

  it('refuses fields another action takes, pages it does not have, a page named twice, and a draft made Home', async () => {
    const session = await sessionFor();
    const h = hostFor(session);
    const start = session.state;
    const refused = async (args: Record<string, unknown>, message: RegExp) =>
      expect((await tool(h, 'manage_pages', args)).content).toMatchObject({
        ok: false,
        error: { message: expect.stringMatching(message) }
      });
    await refused({ action: 'reorder', pageId: '/about/' }, /pageId: reorder takes only pageIds/);
    await refused({ action: 'reorder' }, /reorder takes the pages in their new order/);
    await refused({ action: 'setHome', pageId: '/about/', title: 'Home' }, /title: setHome takes only pageId, keepOldAddress/);
    await refused({ action: 'duplicate' }, /duplicate takes the page/);
    await refused(
      { action: 'duplicate', pageId: '/about/', keepOldAddress: false },
      /keepOldAddress: duplicate takes only pageId, title, draft/
    );
    await refused({ action: 'duplicate', pageId: '/services/' }, /there is no page "\/services\/"/);
    await refused({ action: 'reorder', pageIds: ['/about/', '/about/'] }, /pageIds\[1\]: "\/about\/" is already in the list/);
    const about0 = byRoute(session.state, '/about/')!;
    await refused({ action: 'reorder', pageIds: ['/about/', about0] }, /pageIds\[1\]: ".*" is already in the list/);
    // A field another action takes is refused even when the page is Home already.
    await refused({ action: 'setHome', pageId: '/', title: 'Other' }, /title: setHome takes only pageId, keepOldAddress/);
    expect(session.state).toBe(start);
    const about = byRoute(session.state, '/about/')!;
    await session.apply(
      { operations: [{ type: 'page.update', pageId: about, draft: true }], expectedRevision: session.revision },
      { label: 'Draft' }
    );
    await refused({ action: 'setHome', pageId: '/about/' }, /is a draft\. Publish it before making it the Home page/);
  });

  it('is refused in a run limited to one page', async () => {
    const session = await sessionFor();
    const about = byRoute(session.state, '/about/')!;
    const h = hostFor(session, { kind: 'page', pageId: about, label: 'the About page' });
    expect((await tool(h, 'manage_pages', { action: 'duplicate', pageId: '/about/' })).content).toMatchObject({
      ok: false,
      error: { code: 'SCOPE_MISMATCH' }
    });
  });
});

describe('upsert_page_with_sections page settings', () => {
  it("sets a page's header, footer, site search and plain-HTML settings, also in a run limited to that page", async () => {
    const session = await sessionFor();
    const about = byRoute(session.state, '/about/')!;
    const h = hostFor(session, { kind: 'page', pageId: about, label: 'the About page' });
    const set = await tool(h, 'upsert_page_with_sections', {
      slug: '/about/',
      showHeader: false,
      showFooter: false,
      searchHidden: true,
      preferStaticHtml: true
    });
    expect(set.content, JSON.stringify(set.content)).toMatchObject({ ok: true });
    expect(session.state.pages[about]).toMatchObject({
      showHeader: false,
      showFooter: false,
      preferStaticHtml: true,
      seo: { searchHidden: true }
    });
    await tool(h, 'upsert_page_with_sections', { slug: '/about/', showHeader: true });
    expect(session.state.pages[about].showHeader).toBe(true);
    const small = toolsForRun({
      state: session.state,
      selection: null,
      capabilities: constrained,
      codeEnabled: false,
      definitionOps: false
    });
    const upsert = small.tools.find((t) => t.name === 'upsert_page_with_sections')!;
    expect(Object.keys((upsert.parameters as { properties: object }).properties)).toEqual(
      expect.arrayContaining(['showHeader', 'showFooter', 'searchHidden', 'preferStaticHtml'])
    );
  });

  it('omits unchanged and default page settings from page.update on new and existing pages (#2901)', async () => {
    const session = await sessionFor();
    const applied: EditOperation[] = [];
    const results: unknown[] = [];
    const baseHost = hostFor(session);
    const h: ToolHost = {
      ...baseHost,
      apply: async (operations, expectedRevision, label, key, opts) => {
        const res = await baseHost.apply(operations, expectedRevision, label, key, opts);
        if (res.ok) {
          applied.push(...operations);
          results.push(...(res.results ?? []));
        }
        return res;
      }
    };
    const defaultSettings = {
      navLabel: '',
      description: '',
      seoTitle: '',
      socialImage: '',
      noindex: false,
      searchHidden: false,
      showHeader: true,
      showFooter: true,
      canonical: '',
      structuredData: { type: 'WebPage' as const },
      draft: false,
      language: '',
      translationOf: ''
    };

    const beforeCreate = structuredClone(session.state);
    const created = await tool(h, 'upsert_page_with_sections', {
      slug: '/services/',
      title: 'Services',
      ...defaultSettings,
      sections: [{ componentId: 'intro.page', props: { heading: 'Services', lead: 'What we offer.' } }]
    });
    expect(created.content, JSON.stringify(created.content)).toMatchObject({ ok: true, created: true });
    expect(applied.filter((op) => op.type === 'page.update')).toEqual([]);
    expect(describeOps(applied, beforeCreate, session.state, results).map((c) => c.label)).toEqual([
      'Added page “Services” (/services/)',
      'Added Page introduction to Services'
    ]);

    // Updating an existing page with unchanged defaults emits no page.update; changing one field emits only that field.
    applied.length = 0;
    results.length = 0;
    const beforeNoop = structuredClone(session.state);
    const noop = await tool(h, 'upsert_page_with_sections', {
      slug: '/services/',
      title: 'Services',
      ...defaultSettings
    });
    expect(noop.content, JSON.stringify(noop.content)).toMatchObject({ ok: true, note: 'Nothing needed to change.' });
    expect(applied).toEqual([]);
    expect(describeOps(applied, beforeNoop, session.state, results)).toEqual([]);

    const beforeOne = structuredClone(session.state);
    const one = await tool(h, 'upsert_page_with_sections', {
      slug: '/services/',
      title: 'Services',
      ...defaultSettings,
      description: 'Architectural services across Cape Town.'
    });
    expect(one.content, JSON.stringify(one.content)).toMatchObject({ ok: true });
    const updates = applied.filter((op): op is Extract<EditOperation, { type: 'page.update' }> => op.type === 'page.update');
    expect(updates).toEqual([
      { type: 'page.update', pageId: byRoute(session.state, '/services/')!, description: 'Architectural services across Cape Town.' }
    ]);
    expect(describeOps(applied, beforeOne, session.state, results).map((c) => c.label)).toEqual([
      'Changed the description of page Services'
    ]);

    // Creating a new draft page with default values for every other field needs no page.update after page.create.
    applied.length = 0;
    results.length = 0;
    const beforeDraft = structuredClone(session.state);
    const createdDraft = await tool(h, 'upsert_page_with_sections', {
      slug: '/coming-soon/',
      title: 'Coming soon',
      ...defaultSettings,
      draft: true,
      sections: [{ componentId: 'intro.page', props: { heading: 'Coming soon', lead: 'Opening shortly.' } }]
    });
    expect(createdDraft.content, JSON.stringify(createdDraft.content)).toMatchObject({ ok: true, created: true });
    expect(applied.filter((op) => op.type === 'page.update')).toEqual([]);
    expect(session.state.pages[byRoute(session.state, '/coming-soon/')!].draft).toBe(true);
    expect(describeOps(applied, beforeDraft, session.state, results).map((c) => c.label)).toEqual([
      'Added page “Coming soon” (/coming-soon/)',
      'Added Page introduction to Coming soon'
    ]);
  });

  it('keeps populated settings unchanged when resent with equivalent values, preserves explicit clears, and keeps validation atomic (#2901)', async () => {
    const session = await sessionFor();
    await session.apply(
      {
        operations: [
          {
            type: 'asset.add',
            asset: {
              id: 'as_share',
              name: 'Share photo',
              file: 'static/assets/share-1a2b3c4d.jpg',
              mime: 'image/jpeg',
              bytes: 1000,
              width: 1200,
              height: 630,
              hash: 'h',
              kind: 'image',
              createdAt: '2026-01-01T00:00:00Z'
            }
          }
        ],
        expectedRevision: session.revision
      },
      { label: 'Add asset' }
    );
    const applied: EditOperation[] = [];
    const results: unknown[] = [];
    let attempts = 0;
    const baseHost = hostFor(session);
    const h: ToolHost = {
      ...baseHost,
      apply: async (operations, expectedRevision, label, key, opts) => {
        attempts++;
        const res = await baseHost.apply(operations, expectedRevision, label, key, opts);
        if (res.ok) {
          applied.push(...operations);
          results.push(...(res.results ?? []));
        }
        return res;
      }
    };

    // Populate every optional setting on a new French translation of /about/.
    const populated = {
      navLabel: 'Services FR',
      description: 'Nos services.',
      seoTitle: 'Services | Studio',
      socialImage: 'as_share',
      noindex: true,
      searchHidden: true,
      showHeader: false,
      showFooter: false,
      preferStaticHtml: true,
      canonical: 'https://example.com/fr/services',
      structuredData: { type: 'Service' as const, serviceType: 'Architecture', areaServed: 'Cape Town' },
      draft: true,
      language: 'fr',
      translationOf: '/about/'
    };
    const made = await tool(h, 'upsert_page_with_sections', {
      slug: '/fr/services/',
      title: 'Services',
      ...populated,
      sections: [{ componentId: 'intro.page', props: { heading: 'Services', lead: 'Nos services.' } }]
    });
    expect(made.content, JSON.stringify(made.content)).toMatchObject({ ok: true, created: true });
    const servicesId = byRoute(session.state, '/fr/services/')!;
    const aboutId = byRoute(session.state, '/about/')!;
    expect(session.state.pages[servicesId]).toMatchObject({
      navLabel: 'Services FR',
      showHeader: false,
      showFooter: false,
      preferStaticHtml: true,
      draft: true,
      language: 'fr',
      seo: {
        description: 'Nos services.',
        title: 'Services | Studio',
        socialImage: 'as_share',
        noindex: true,
        searchHidden: true,
        canonical: 'https://example.com/fr/services',
        structuredData: { type: 'Service', serviceType: 'Architecture', areaServed: 'Cape Town' }
      }
    });
    expect(session.state.pages[servicesId].translationGroup).toBeTruthy();
    expect(session.state.pages[aboutId].translationGroup).toBe(session.state.pages[servicesId].translationGroup);

    // Resending the same populated settings (with normalized-equivalent canonical URL and reordered/partial structuredData) is a no-op.
    applied.length = 0;
    results.length = 0;
    attempts = 0;
    const revBeforeNoop = session.revision;
    const resent = await tool(h, 'upsert_page_with_sections', {
      slug: '/fr/services/',
      title: 'Services',
      ...populated,
      canonical: 'HTTPS://Example.com/fr/services',
      structuredData: { areaServed: 'Cape Town', type: 'Service' }
    });
    expect(resent.content, JSON.stringify(resent.content)).toMatchObject({
      ok: true,
      revision: revBeforeNoop,
      note: 'Nothing needed to change.'
    });
    expect(attempts).toBe(0);
    expect(applied).toEqual([]);
    expect(session.revision).toBe(revBeforeNoop);

    // Explicitly clearing/resetting every populated setting emits the exact page.update and reports every changed field.
    const beforeClear = structuredClone(session.state);
    const cleared = await tool(h, 'upsert_page_with_sections', {
      slug: '/fr/services/',
      navLabel: '',
      description: '',
      seoTitle: '',
      socialImage: '',
      noindex: false,
      searchHidden: false,
      showHeader: true,
      showFooter: true,
      preferStaticHtml: false,
      canonical: '',
      structuredData: { type: 'WebPage' },
      draft: false,
      language: '',
      translationOf: ''
    });
    expect(cleared.content, JSON.stringify(cleared.content)).toMatchObject({ ok: true });
    expect(applied).toEqual([
      {
        type: 'page.update',
        pageId: servicesId,
        navLabel: '',
        description: '',
        seoTitle: '',
        socialImage: null,
        noindex: false,
        searchHidden: false,
        showHeader: true,
        showFooter: true,
        preferStaticHtml: false,
        canonical: '',
        structuredData: { type: 'WebPage' },
        draft: false,
        language: '',
        linkTranslationTo: null
      }
    ]);
    const pageAfterClear = session.state.pages[servicesId];
    expect(pageAfterClear).toMatchObject({ showHeader: true, showFooter: true });
    expect(pageAfterClear.navLabel).toBeUndefined();
    expect(pageAfterClear.draft).toBeUndefined();
    expect(pageAfterClear.preferStaticHtml).toBe(false);
    expect(pageAfterClear.language).toBeUndefined();
    expect(pageAfterClear.translationGroup).toBeUndefined();
    expect(session.state.pages[aboutId].translationGroup).toBeUndefined();
    expect(pageAfterClear.seo).toEqual({});
    expect(describeOps(applied, beforeClear, session.state, results).map((c) => c.label)).toEqual([
      'Changed the menu label, search title, description, search visibility, site search visibility, draft status, shared header, shared footer, static HTML preference, sharing image, canonical URL, language, translations and structured data of page Services'
    ]);

    // Invalid structuredData ({}), self-link translationOf, and invalid canonical URL fail in scratch before host.apply.
    attempts = 0;
    const revBeforeErrors = session.revision;
    const emptySdOnly = await tool(h, 'upsert_page_with_sections', { slug: '/fr/services/', structuredData: {} });
    expect(emptySdOnly.content).toMatchObject({ ok: false, error: { code: 'VALIDATION_FAILED' } });
    const emptySd = await tool(h, 'upsert_page_with_sections', {
      slug: '/fr/services/',
      description: 'Should not save',
      structuredData: {}
    });
    expect(emptySd.content).toMatchObject({ ok: false, error: { code: 'VALIDATION_FAILED' } });
    const selfLink = await tool(h, 'upsert_page_with_sections', {
      slug: '/fr/services/',
      description: 'Should not save',
      translationOf: '/fr/services/'
    });
    expect(selfLink.content).toMatchObject({ ok: false, error: { code: 'VALIDATION_FAILED' } });
    const badCanonical = await tool(h, 'upsert_page_with_sections', {
      slug: '/fr/services/',
      description: 'Should not save',
      canonical: 'not-a-url'
    });
    expect(badCanonical.content).toMatchObject({ ok: false, error: { code: 'VALIDATION_FAILED' } });
    expect(attempts).toBe(0);
    expect(session.revision).toBe(revBeforeErrors);
    expect(session.state.pages[servicesId].seo.description).toBeUndefined();
  });

  it('handles explicit site-language pins, isolated translation cases, malformed state, and repair-mode pruning (#2901)', async () => {
    const session = await sessionFor();
    const applied: EditOperation[] = [];
    const results: unknown[] = [];
    let attempts = 0;
    const baseHost = hostFor(session);
    const h: ToolHost = {
      ...baseHost,
      apply: async (operations, expectedRevision, label, key, opts) => {
        attempts++;
        const res = await baseHost.apply(operations, expectedRevision, label, key, opts);
        if (res.ok) {
          applied.push(...operations);
          results.push(...(res.results ?? []));
        }
        return res;
      }
    };
    const aboutId = byRoute(session.state, '/about/')!;

    // Explicit site-language pin ('en' on an 'en' site) is distinct from inheritance: set -> resend -> clear.
    const beforePin = structuredClone(session.state);
    expect((await tool(h, 'upsert_page_with_sections', { slug: '/about/', language: 'en' })).content).toMatchObject({ ok: true });
    expect(session.state.pages[aboutId].language).toBe('en');
    expect(applied).toEqual([{ type: 'page.update', pageId: aboutId, language: 'en' }]);
    expect(describeOps(applied, beforePin, session.state, results).map((c) => c.label)).toEqual(['Changed the language of page About']);

    applied.length = 0;
    results.length = 0;
    attempts = 0;
    expect((await tool(h, 'upsert_page_with_sections', { slug: '/about/', language: 'en' })).content).toMatchObject({
      ok: true,
      note: 'Nothing needed to change.'
    });
    expect(attempts).toBe(0);

    const beforeUnpin = structuredClone(session.state);
    expect((await tool(h, 'upsert_page_with_sections', { slug: '/about/', language: '' })).content).toMatchObject({ ok: true });
    expect(session.state.pages[aboutId].language).toBeUndefined();
    expect(applied).toEqual([{ type: 'page.update', pageId: aboutId, language: '' }]);
    expect(describeOps(applied, beforeUnpin, session.state, results).map((c) => c.label)).toEqual(['Changed the language of page About']);

    // Isolated translation checks: (1) adding a third-language peer keeps the group key while changing peers.
    const fr = await tool(h, 'upsert_page_with_sections', {
      slug: '/fr/about/',
      title: 'À propos',
      language: 'fr',
      translationOf: '/about/',
      sections: [{ componentId: 'intro.page', props: { heading: 'À propos', lead: 'Studio.' } }]
    });
    expect(fr.content).toMatchObject({ ok: true });
    const de = await tool(h, 'upsert_page_with_sections', {
      slug: '/de/about/',
      title: 'Über uns',
      language: 'de',
      sections: [{ componentId: 'intro.page', props: { heading: 'Über uns', lead: 'Studio.' } }]
    });
    expect(de.content).toMatchObject({ ok: true });
    const deId = byRoute(session.state, '/de/about/')!;
    const groupBefore = session.state.pages[aboutId].translationGroup;
    applied.length = 0;
    results.length = 0;
    const beforePeer = structuredClone(session.state);
    expect((await tool(h, 'upsert_page_with_sections', { slug: '/about/', translationOf: '/de/about/' })).content).toMatchObject({
      ok: true
    });
    expect(session.state.pages[aboutId].translationGroup).toBe(groupBefore);
    expect(session.state.pages[deId].translationGroup).toBe(groupBefore);
    expect(applied).toEqual([{ type: 'page.update', pageId: aboutId, linkTranslationTo: deId }]);
    expect(describeOps(applied, beforePeer, session.state, results).map((c) => c.label)).toEqual([
      'Changed the translations of page About'
    ]);

    // Hand-edited document fixtures run against a mutable in-memory host (ProjectSession freezes its state).
    let state = structuredClone(session.state);
    let rev = session.revision;
    const rawHost: ToolHost = {
      state: () => state,
      revision: () => rev,
      diagnostics: () => [],
      apply: async (operations) => {
        attempts++;
        const r = applyOperations(state, operations);
        state = r.state;
        rev++;
        applied.push(...operations);
        results.push(...r.results);
        return { ok: true, revision: rev, results: r.results };
      },
      compileAll: async () => [],
      inspectLayout: async () => ({}),
      ask: async () => ''
    };

    // (2) Unlinking a singleton orphan group key keeps linkTranslationTo: null to clean up, with empty report.
    const contactId = byRoute(state, '/contact/')!;
    state.pages[contactId].translationGroup = 'tr_orphan';
    applied.length = 0;
    results.length = 0;
    const beforeOrphan = structuredClone(state);
    expect((await tool(rawHost, 'upsert_page_with_sections', { slug: '/contact/', translationOf: '' })).content).toMatchObject({
      ok: true
    });
    expect(applied).toEqual([{ type: 'page.update', pageId: contactId, linkTranslationTo: null }]);
    expect(state.pages[contactId].translationGroup).toBeUndefined();
    expect(describeOps(applied, beforeOrphan, state, results)).toEqual([]);

    // (3) Unlinking a page with no group but a leftover translationReview cleans up the review silently.
    state.pages[contactId].translationReview = { [aboutId]: 'pending' };
    applied.length = 0;
    results.length = 0;
    const beforeReview = structuredClone(state);
    expect((await tool(rawHost, 'upsert_page_with_sections', { slug: '/contact/', translationOf: '' })).content).toMatchObject({
      ok: true
    });
    expect(applied).toEqual([{ type: 'page.update', pageId: contactId, linkTranslationTo: null }]);
    expect(state.pages[contactId].translationReview).toBeUndefined();
    expect(describeOps(applied, beforeReview, state, results)).toEqual([]);

    // Malformed state: truthy string draft is fixed to true; truthy string noindex/searchHidden can be cleared with
    // false; omitted showHeader is already true; own __proto__ key in stored structuredData is replaced; malformed
    // seo is repaired by { type: 'WebPage' }.
    (state.pages[contactId] as unknown as Record<string, unknown>).draft = 'true';
    applied.length = 0;
    results.length = 0;
    expect((await tool(rawHost, 'upsert_page_with_sections', { slug: '/contact/', draft: true })).content).toMatchObject({ ok: true });
    expect(applied).toEqual([{ type: 'page.update', pageId: contactId, draft: true }]);
    expect(state.pages[contactId].draft).toBe(true);

    (state.pages[contactId].seo as unknown as Record<string, unknown>).noindex = 'true';
    (state.pages[contactId].seo as unknown as Record<string, unknown>).searchHidden = 'true';
    applied.length = 0;
    results.length = 0;
    const beforeSeoClear = structuredClone(state);
    expect(
      (await tool(rawHost, 'upsert_page_with_sections', { slug: '/contact/', noindex: false, searchHidden: false })).content
    ).toMatchObject({ ok: true });
    expect(applied).toEqual([{ type: 'page.update', pageId: contactId, noindex: false, searchHidden: false }]);
    expect(state.pages[contactId].seo.noindex).toBeUndefined();
    expect(state.pages[contactId].seo.searchHidden).toBeUndefined();
    expect(describeOps(applied, beforeSeoClear, state, results).map((c) => c.label)).toEqual([
      'Changed the search visibility and site search visibility of page Contact'
    ]);

    delete (state.pages[contactId] as Partial<(typeof state.pages)[string]>).showHeader;
    applied.length = 0;
    attempts = 0;
    expect((await tool(rawHost, 'upsert_page_with_sections', { slug: '/contact/', showHeader: true })).content).toMatchObject({
      ok: true,
      note: 'Nothing needed to change.'
    });
    expect(attempts).toBe(0);

    state.pages[contactId].seo.structuredData = JSON.parse('{"type":"Service","__proto__":{}}');
    applied.length = 0;
    expect(
      (await tool(rawHost, 'upsert_page_with_sections', { slug: '/contact/', structuredData: { type: 'Service', serviceType: 'Design' } }))
        .content
    ).toMatchObject({ ok: true });
    expect(applied).toEqual([{ type: 'page.update', pageId: contactId, structuredData: { type: 'Service', serviceType: 'Design' } }]);
    expect(state.pages[contactId].seo.structuredData).toEqual({ type: 'Service', serviceType: 'Design' });

    (state.pages[contactId] as unknown as Record<string, unknown>).seo = null;
    applied.length = 0;
    results.length = 0;
    const beforeMalformed = structuredClone(state);
    expect(
      (await tool(rawHost, 'upsert_page_with_sections', { slug: '/contact/', structuredData: { type: 'WebPage' } })).content
    ).toMatchObject({ ok: true });
    expect(applied).toEqual([{ type: 'page.update', pageId: contactId, structuredData: { type: 'WebPage' } }]);
    expect(state.pages[contactId].seo).toEqual({});
    expect(describeOps(applied, beforeMalformed, state, results)).toEqual([]);

    // Repair mode: real settings from the rejected draft survive the merge while unchanged defaults are pruned.
    const memory = { drafts: new Map(), replay: new Map(), pendingLinks: [] };
    const repairHost: ToolHost = { ...h, macros: memory };
    const rejected = await tool(repairHost, 'upsert_page_with_sections', {
      slug: '/contact/',
      navLabel: '',
      description: session.state.pages[contactId].seo.description ?? '',
      seoTitle: 'Contact us',
      showHeader: true,
      showFooter: true,
      sections: [{ componentId: 'no.such-component', props: { heading: 'Contact' } }]
    });
    expect(rejected.content).toMatchObject({ ok: false });
    applied.length = 0;
    const repaired = await tool(repairHost, 'upsert_page_with_sections', {
      slug: '/contact/',
      repair: true,
      sections: [{ index: 0, componentId: 'intro.page', props: { heading: 'Get in touch', lead: 'Write to us.' } }]
    });
    expect(repaired.content, JSON.stringify(repaired.content)).toMatchObject({ ok: true });
    expect(applied.filter((op) => op.type === 'page.update')).toEqual([{ type: 'page.update', pageId: contactId, seoTitle: 'Contact us' }]);
  });
});

describe('manage_pages duplicate of a draft', () => {
  it('keeps a draft copy a draft when draft is false, and says so', async () => {
    const session = await sessionFor();
    const h = hostFor(session);
    const about = byRoute(session.state, '/about/')!;
    await session.apply(
      { operations: [{ type: 'page.update', pageId: about, draft: true }], expectedRevision: session.revision },
      { label: 'Draft' }
    );
    const copied = await tool(h, 'manage_pages', { action: 'duplicate', pageId: '/about/', draft: false });
    const content = copied.content as unknown as { pageId: string; draft: boolean };
    expect(content, JSON.stringify(content)).toMatchObject({ ok: true, draft: true });
    expect(session.state.pages[content.pageId].draft).toBe(true);
  });
});
