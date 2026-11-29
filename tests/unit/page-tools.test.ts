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
import { executeTool, toolsForRun, type ToolHost } from '@agent/tools';
import { checkAuthority, type Authority } from '@agent/scope';
import { findForbiddenShapes, toStrictSchema } from '@agent/strict-schema';
import { envelopeSchema } from '@agent/constrained';
import { redirectRecords } from '@shared/redirects';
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
    const small = toolsForRun({ state, selection: null, capabilities: constrained, codeEnabled: false, definitionOps: false });
    expect([small.mode, small.focused]).toEqual(['site', true]);
    expect(names(small)).toEqual(expect.arrayContaining(['delete_page', 'manage_redirects']));
    expect(names(small)).not.toContain('apply_operations');
    // A large model sends page.remove and redirect.* as operations; a page run asks to widen first.
    for (const other of [toolsForRun({ state, selection: null, capabilities: native, codeEnabled: false, definitionOps: true }), toolsForRun({ state, selection: null, capabilities: constrained, codeEnabled: false, definitionOps: false, page: { route: '/about/' } })]) {
      expect(names(other)).not.toContain('delete_page');
      expect(names(other)).not.toContain('manage_redirects');
    }
    for (const t of small.tools.filter((x) => x.name === 'delete_page' || x.name === 'manage_redirects')) {
      expect(findForbiddenShapes(toStrictSchema(t.parameters)), t.name).toEqual([]);
      expect(t.brief, t.name).toBeTruthy();
    }
    for (const compact of [false, true]) expect(findForbiddenShapes(envelopeSchema(small.tools, { compact }))).toEqual([]);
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
    expect(linked.content).toMatchObject({ ok: false, error: { code: 'VALIDATION_FAILED', message: expect.stringMatching(/point to "About"\. Choose a replacement page/) } });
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
    const refused = async (args: Record<string, unknown>, message: RegExp) => expect((await tool(h, 'delete_page', args)).content).toMatchObject({ ok: false, error: { message: expect.stringMatching(message) } });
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

  it('is refused in a run limited to one page, as the operation it sends reaches the whole site', async () => {
    const session = await sessionFor();
    const about = byRoute(session.state, '/about/')!;
    const h = hostFor(session, { kind: 'page', pageId: about, label: 'the About page' });
    expect((await tool(h, 'delete_page', { pageId: '/about/', replacementPageId: '/contact/' })).content).toMatchObject({ ok: false, error: { code: 'SCOPE_MISMATCH' } });
    expect(session.state.pages[about]).toBeDefined();
  });
});

describe('manage_redirects', () => {
  it('adds, changes and removes a redirect from an old address', async () => {
    const session = await sessionFor();
    const h = hostFor(session);
    const contact = byRoute(session.state, '/contact/')!;
    expect((await tool(h, 'manage_redirects', { action: 'add', from: '/old-services/', to: '/about/' })).content).toMatchObject({ ok: true });
    expect(redirectRecords(session.state)).toContainEqual(expect.objectContaining({ from: '/old-services/', to: '/about/' }));
    expect((await tool(h, 'manage_redirects', { action: 'update', from: '/old-services/', pageId: '/contact/' })).content).toMatchObject({ ok: true });
    expect(redirectRecords(session.state).find((r) => r.from === '/old-services/')).toMatchObject({ pageId: contact });
    expect((await tool(h, 'manage_redirects', { action: 'remove', from: '/old-services/' })).content).toMatchObject({ ok: true });
    expect(redirectRecords(session.state).some((r) => r.from === '/old-services/')).toBe(false);
    // To an entry, which it follows wherever it moves.
    await session.apply({ operations: [{ type: 'collection.create', collectionId: 'posts' }, { type: 'entry.create', collectionId: 'posts', entryId: 'en_kiln', title: 'New kiln', publishedAt: '2026-04-01', draft: false }], expectedRevision: session.revision }, { label: 'Add a post' });
    expect((await tool(h, 'manage_redirects', { action: 'add', from: '/kiln/', entryId: 'en_kiln' })).content).toMatchObject({ ok: true });
    expect(redirectRecords(session.state).find((r) => r.from === '/kiln/')).toMatchObject({ entryId: 'en_kiln' });
    expect((await tool(h, 'manage_redirects', { action: 'update', from: '/kiln/', entryId: 'en_kiln' })).content).toMatchObject({ ok: true });
  });

  it('refuses a target it cannot send to as asked, and names the old addresses it keeps for one it does not', async () => {
    const session = await sessionFor();
    const h = hostFor(session);
    await tool(h, 'manage_redirects', { action: 'add', from: '/old-home/', to: '/' });
    const refused = async (args: Record<string, unknown>, message: RegExp) => expect((await tool(h, 'manage_redirects', args)).content).toMatchObject({ ok: false, error: { message: expect.stringMatching(message) } });
    await refused({ action: 'add', from: '/old-team/' }, /add names exactly one of pageId, entryId or to/);
    await refused({ action: 'add', from: '/old-team/', to: '/about/', pageId: '/contact/' }, /add names exactly one of pageId, entryId or to/);
    await refused({ action: 'update', from: '/old-home/', pageId: '/services/' }, /there is no page "\/services\/"/);
    await refused({ action: 'remove', from: '/old-home/', to: '/' }, /remove takes only from/);
    await tool(h, 'manage_redirects', { action: 'add', from: '/old-contact/', pageId: '/contact/' });
    await refused({ action: 'remove', from: '/never-kept/' }, /not an old address the site keeps\. Old addresses it keeps: \/old-home\/ → \/, \/old-contact\/ → \/contact\//);
  });
});
