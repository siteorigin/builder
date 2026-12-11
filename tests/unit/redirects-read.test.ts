/**
 * read_project lists the old addresses the site keeps with where each sends visitors now, and the host its redirect
 * rules are written for, in Ask runs as in Edit runs; a small model's whole-site run sets that host with
 * update_site_seo (#1993).
 */
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { executeTool, toolsForRun, ASK_TOOLS, type ToolHost } from '@agent/tools';
import { projectSummary, redirectsRead, REDIRECTS_LISTED } from '@agent/context';
import { applyContextBudget } from '@agent/budget';
import { publishedState } from '@engine/published-state';
import { resolveRedirects } from '@shared/redirects';
import type { CanonicalItem } from '@agent/types';
import { ProjectSession } from '../../src/main/project/session';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

async function sessionFor(): Promise<ProjectSession> {
  const dir = mkdtempSync(join(tmpdir(), 'so-redirects-read-'));
  dirs.push(dir);
  return ProjectSession.create(dir, structuredClone(createStarterState('business', 'Riverside Studio', false)));
}

function hostFor(session: ProjectSession): ToolHost {
  return {
    state: () => session.state,
    revision: () => session.revision,
    diagnostics: () => session.diagnostics(),
    apply: async (operations, expectedRevision, label, key) =>
      session.apply({ operations, expectedRevision }, { label, source: 'ai', idempotencyKey: key }),
    compileAll: async () => [],
    inspectLayout: async () => ({}),
    ask: async () => ''
  };
}

let calls = 0;
const tool = (h: ToolHost, name: string, args: unknown) => executeTool(name, JSON.stringify(args), h, `call_${name}_${++calls}`);
const byRoute = (s: ProjectState, route: string) => Object.values(s.pages).find((p) => p.route === route)!;
const starter = () => structuredClone(createStarterState('business', 'Riverside Studio', false));

describe('read_project redirects', () => {
  it('lists each old address with what it names and where it sends visitors now, and the redirect host', async () => {
    const session = await sessionFor();
    const h = hostFor(session);
    const about = byRoute(session.state, '/about/');
    await tool(h, 'manage_redirects', { action: 'add', from: '/old-about/', pageId: about.id });
    await tool(h, 'manage_redirects', { action: 'add', from: '/older-about/', to: '/old-about/' });

    const out = (await tool(h, 'read_project', { sections: ['redirects'] })).content as unknown as {
      ok: boolean;
      redirects: ReturnType<typeof redirectsRead>;
    };
    expect(out.ok).toBe(true);
    // Every host's rules are written (#3101): the read names none.
    expect('redirectHost' in out.redirects).toBe(false);
    expect(out.redirects.redirects).toEqual(
      expect.arrayContaining([
        { from: '/old-about/', pageId: about.id, source: 'author', leadsTo: '/about/', title: about.title },
        { from: '/older-about/', to: '/old-about/', source: 'author', leadsTo: '/about/', title: about.title, via: ['/old-about/'] }
      ])
    );
    expect(out.redirects.count).toBe(2);
    // The summary says how many there are, with every read, but not the rules.
    const summary = (await tool(h, 'read_project', {})).content as unknown as { site: { seo: Record<string, unknown> } };
    expect(summary.site.seo).toMatchObject({ redirectCount: 2 });
    expect('redirectHost' in summary.site.seo).toBe(false);
    expect('redirects' in summary).toBe(false);
    // The rules are read alone, and offset only goes on reading them.
    expect((await tool(h, 'read_project', { sections: ['redirects', 'tokens'] })).content).toMatchObject({
      ok: false,
      error: { code: 'INVALID_ARGUMENT' }
    });
    expect((await tool(h, 'read_project', { offset: 2 })).content).toMatchObject({ ok: false, error: { code: 'INVALID_ARGUMENT' } });
    const rest = (await tool(h, 'read_project', { sections: ['redirects'], offset: 1 })).content as unknown as {
      redirects: ReturnType<typeof redirectsRead>;
    };
    expect(rest.redirects).toMatchObject({ count: 2, offset: 1, redirects: [{ from: '/older-about/' }] });
    // Each argument goes with the section it reads.
    for (const args of [
      { sections: ['siteCode'], offset: 1 },
      { sections: ['visitorText'], offset: 1 },
      { sections: ['redirects'], language: 'fr' },
      { sections: ['redirects'], keys: ['searchLabel'] }
    ])
      expect((await tool(h, 'read_project', args)).content, JSON.stringify(args)).toMatchObject({
        ok: false,
        error: { code: 'INVALID_ARGUMENT' }
      });
  });

  it('says why an old address sends visitors nowhere, or is left out, as the website works it out', () => {
    const s = starter();
    const about = byRoute(s, '/about/');
    s.site.redirects = [
      { from: '/gone-page/', pageId: 'pg_gone', custom: true },
      // The first one leads to a page that is gone, so the second one at the same address wins it.
      { from: '/gone-page/', to: '/about/', custom: true },
      { from: '/gone-page/', to: '/contact/', custom: true },
      { from: '/about/', to: '/contact/', custom: true },
      { from: '/nowhere/', to: '/never-made/', custom: true },
      { from: '/loop-a/', to: '/loop-b/', custom: true },
      { from: '/loop-b/', to: '/loop-a/', custom: true },
      // One a page's move recorded.
      { from: '/team/', pageId: about.id }
    ];
    const read = redirectsRead(s);
    const at = (from: string) => read.redirects.filter((r) => r.from === from);
    expect(at('/gone-page/')).toEqual([
      { from: '/gone-page/', pageId: 'pg_gone', source: 'author', inactive: 'the page it leads to is gone' },
      { from: '/gone-page/', to: '/about/', source: 'author', leadsTo: '/about/', title: about.title },
      {
        from: '/gone-page/',
        to: '/contact/',
        source: 'author',
        inactive: 'an earlier redirect has this address (update and remove change the first one kept at an address)'
      }
    ]);
    expect(at('/team/')).toEqual([{ from: '/team/', pageId: about.id, source: 'move', leadsTo: '/about/', title: about.title }]);
    expect(at('/about/')[0].inactive).toMatch(/a page has this address now/);
    expect(at('/nowhere/')[0].problem).toBe('leads to /never-made/, which the site does not have');
    expect(at('/loop-a/')[0].problem).toBe('goes round in a loop: /loop-a/ → /loop-b/ → /loop-a/');
  });

  it('includes the addresses an export delivered for a page that has left them, resolved to where the page is now', () => {
    const s = starter();
    const about = byRoute(s, '/about/');
    s.published = { pages: { '/our-story/': about.id }, entries: {} };
    const read = redirectsRead(s);
    expect(read.redirects).toContainEqual({
      from: '/our-story/',
      pageId: about.id,
      source: 'published',
      leadsTo: '/about/',
      title: about.title
    });
    expect(projectSummary(s, 1).site.seo).toMatchObject({ redirectCount: 1 });
  });

  it('reads a long list a part at a time, each part at most a hundred and as much as one result holds', () => {
    const s = starter();
    s.site.redirects = Array.from({ length: REDIRECTS_LISTED + 5 }, (_, i) => ({ from: `/old-${i}/`, to: '/', custom: true as const }));
    const first = redirectsRead(s);
    expect(first.redirects).toHaveLength(REDIRECTS_LISTED);
    expect([first.count, first.nextOffset]).toEqual([REDIRECTS_LISTED + 5, REDIRECTS_LISTED]);
    const second = redirectsRead(s, first.nextOffset);
    expect(second.redirects.map((r) => r.from)).toEqual([100, 101, 102, 103, 104].map((i) => `/old-${i}/`));
    expect('nextOffset' in second).toBe(false);
    // Long addresses fill a result before a hundred do; every one is still reached.
    s.site.redirects = Array.from({ length: 60 }, (_, i) => ({ from: `/${'a'.repeat(400)}-${i}/`, to: '/', custom: true as const }));
    const seen: string[] = [];
    let offset: number | undefined = 0;
    while (offset !== undefined) {
      const part = redirectsRead(s, offset);
      expect(JSON.stringify(part).length).toBeLessThan(24000);
      seen.push(...part.redirects.map((r) => r.from as string));
      offset = part.nextOffset;
    }
    expect(seen).toHaveLength(60);
    expect(new Set(seen).size).toBe(60);
  });

  it('names only the first few addresses of a long loop, so one row never fills a result', () => {
    const s = starter();
    const hop = (i: number) => `/${'a'.repeat(60)}/${'b'.repeat(60)}/${'c'.repeat(60)}/${'d'.repeat(60)}/${'e'.repeat(60)}/loop-${i}/`;
    s.site.redirects = Array.from({ length: 60 }, (_, i) => ({ from: hop(i), to: hop((i + 1) % 60), custom: true as const }));
    const read = redirectsRead(s);
    expect(read.redirects[0].problem).toMatch(/^goes round in a loop: .* → … \(60 addresses in all\)$/);
    expect((read.redirects[0].problem as string).split(' → ')).toHaveLength(11);
    expect(JSON.stringify(read).length).toBeLessThan(24000);
    expect(read.nextOffset).toBeGreaterThan(0);
  });

  it('works out drafts as the website does', () => {
    const s = starter();
    const about = byRoute(s, '/about/');
    const contact = byRoute(s, '/contact/');
    contact.draft = true;
    s.site.redirects = [
      // At a draft's address, the website still sends visitors on.
      { from: '/contact/', pageId: about.id, custom: true },
      // Ending at a draft, it is left out until the draft is published.
      { from: '/old-contact/', pageId: contact.id, custom: true }
    ];
    const read = redirectsRead(s);
    expect(read.redirects[0]).toEqual({ from: '/contact/', pageId: about.id, source: 'author', leadsTo: '/about/', title: about.title });
    expect(read.redirects[1]).toMatchObject({
      from: '/old-contact/',
      leadsTo: '/contact/',
      inactive: expect.stringMatching(/leads to a draft/)
    });
  });

  it('is offered to Ask runs, whose tools include read_project with the redirects section', () => {
    const state = starter();
    expect(ASK_TOOLS).toContain('read_project');
    const ask = toolsForRun({
      state,
      selection: null,
      capabilities: { toolCalling: 'native', contextWindowTokens: 200000 },
      codeEnabled: false,
      definitionOps: true,
      ask: true
    } as Parameters<typeof toolsForRun>[0]);
    const read = ask.tools.find((t) => t.name === 'read_project')!;
    expect(JSON.stringify(read.parameters)).toContain('"redirects"');
  });
});

describe('read_project redirects with collection entries and drafts', () => {
  it('says when an entry, or a draft entry, has an address or is where a redirect leads', async () => {
    const session = await sessionFor();
    await session.apply(
      {
        operations: [
          { type: 'collection.create', collectionId: 'posts' },
          { type: 'entry.create', collectionId: 'posts', entryId: 'en_kiln', title: 'New kiln', publishedAt: '2026-04-01', draft: false },
          { type: 'entry.create', collectionId: 'posts', entryId: 'en_soon', title: 'Coming soon', publishedAt: '2026-04-02', draft: true }
        ],
        expectedRevision: session.revision
      },
      { label: 'Add posts' }
    );
    const s = structuredClone(session.state) as ProjectState;
    const route = (id: string) => resolveRedirects({ ...s, site: { ...s.site, redirects: [{ from: '/probe/', entryId: id }] } }).live[0].to;
    const kiln = route('en_kiln');
    const soon = route('en_soon');
    s.site.redirects = [
      { from: '/old-kiln/', entryId: 'en_kiln', custom: true },
      { from: '/old-soon/', entryId: 'en_soon', custom: true },
      { from: kiln, to: '/about/', custom: true },
      { from: soon, to: '/about/', custom: true }
    ];
    const at = (from: string) => redirectsRead(s).redirects.find((r) => r.from === from)!;
    expect(at('/old-kiln/')).toEqual({ from: '/old-kiln/', entryId: 'en_kiln', source: 'author', leadsTo: kiln, title: 'New kiln' });
    expect(at('/old-soon/').inactive).toMatch(/leads to a draft/);
    expect(at(kiln).inactive).toMatch(/^an entry has this address now/);
    expect(at(soon).inactive).toMatch(/^a draft entry has this address/);
  });

  it('says an old address to a term archive only a draft is filed under waits for it, rather than leading nowhere (#2784)', async () => {
    const session = await sessionFor();
    await session.apply(
      {
        operations: [
          { type: 'collection.create', collectionId: 'posts' },
          { type: 'collection.createTerm', collectionId: 'posts', taxonomyId: 'categories', label: 'Internal' },
          {
            type: 'entry.create',
            collectionId: 'posts',
            entryId: 'en_soon',
            title: 'Coming soon',
            publishedAt: '2026-04-02',
            draft: true,
            terms: { categories: ['internal'] }
          },
          { type: 'redirect.add', from: '/category/internal/', to: '/blog/category/internal/', archiveOf: 'posts' },
          { type: 'redirect.add', from: '/older/', to: '/category/internal/' }
        ],
        expectedRevision: session.revision
      },
      { label: 'Add posts' }
    );
    expect(session.state.collections.posts.entries.en_soon).toMatchObject({ draft: true, terms: { categories: ['internal'] } });
    const waits =
      'it leads to /blog/category/internal/, the archive of a term none of the entries its index lists is filed under yet, so the website leaves it out until one is';
    const rows = redirectsRead(session.state).redirects;
    // One leading there through another old address says where it ends, not where it goes next.
    expect(rows).toEqual([
      { from: '/category/internal/', to: '/blog/category/internal/', source: 'author', archiveOf: 'posts', inactive: waits },
      { from: '/older/', to: '/category/internal/', source: 'author', inactive: waits }
    ]);
  });

  it('never calls live a redirect the exported website leaves out', async () => {
    const session = await sessionFor();
    await session.apply(
      {
        operations: [
          { type: 'collection.create', collectionId: 'posts' },
          { type: 'entry.create', collectionId: 'posts', entryId: 'en_kiln', title: 'New kiln', publishedAt: '2026-04-01', draft: false }
        ],
        expectedRevision: session.revision
      },
      { label: 'Add posts' }
    );
    const s = structuredClone(session.state) as ProjectState;
    const blog = s.collections.posts.settings.route as string;
    byRoute(s, '/contact/').draft = true;
    s.site.redirects = [
      // The second one keeps the archive page from its address, so the first is kept there; an export, working the
      // redirects out again without the draft, leaves the second out and gives the address back to the archive page.
      { from: blog, to: 'https://example.com/', custom: true },
      { from: blog, pageId: byRoute(s, '/about/').id, custom: true },
      { from: '/old-about/', pageId: byRoute(s, '/about/').id, custom: true }
    ];
    const exported = new Set(resolveRedirects(publishedState(s), 'website').live.map((l) => l.from.toLowerCase()));
    const rows = redirectsRead(s).redirects;
    for (const r of rows)
      if (r.leadsTo !== undefined && r.inactive === undefined)
        expect(exported.has((r.from as string).toLowerCase()), r.from as string).toBe(true);
    expect(rows.find((r) => r.from === '/old-about/')).toMatchObject({ leadsTo: '/about/' });
    expect(rows.find((r) => r.from === blog)).toMatchObject({
      to: 'https://example.com/',
      inactive: expect.stringMatching(/^the published website has something else/)
    });
  });
});

describe('read_project redirects in a long conversation', () => {
  it('lets a later read of a part stand in only for an earlier read of the same part', () => {
    const part = (offset: number) =>
      JSON.stringify({
        revision: 1,
        redirects: {
          count: 300,
          offset,
          redirects: [{ from: `/x-${offset}/`, to: '/', source: 'author', leadsTo: '/', title: 'Home', pad: 'x'.repeat(6000) }]
        }
      });
    const summary = JSON.stringify({ revision: 1, site: { name: 'Riverside' }, pages: [], pad: 'y'.repeat(6000) });
    const read = (callId: string, args: Record<string, unknown>, content: string): CanonicalItem[] => [
      { kind: 'assistant', text: '', toolCalls: [{ id: callId, name: 'read_project', arguments: JSON.stringify(args) }] },
      { kind: 'tool_result', callId, name: 'read_project', content }
    ];
    const items: CanonicalItem[] = [
      { kind: 'user', text: 'go' },
      ...read('a', { sections: ['redirects'] }, part(0)),
      ...read('b', {}, summary),
      ...read('c', { sections: ['redirects'], offset: 100 }, part(100)),
      ...read('d', { sections: ['redirects'] }, part(0))
    ];
    applyContextBudget(items, {
      system: 'sys',
      tools: [],
      capabilities: { contextWindowTokens: 6000, maxOutputTokens: 500 },
      isMutation: () => false
    });
    const kept = (items.filter((i) => i.kind === 'tool_result') as Array<{ content: string }>).map(
      (r) => !('superseded' in JSON.parse(r.content))
    );
    expect(kept).toEqual([false, true, true, true]);
  });
});

describe('update_site_seo with no host to choose (#3101)', () => {
  it('offers no redirect host, and refuses one, since every host’s rules are written', async () => {
    const session = await sessionFor();
    const h = hostFor(session);
    const small = toolsForRun({
      state: session.state,
      selection: null,
      capabilities: { toolCalling: 'constrained-json', contextWindowTokens: 8000 },
      codeEnabled: false,
      definitionOps: false,
      seoRequest: true
    });
    expect(small.focused).toBe(true);
    expect(JSON.stringify(small.tools.find((t) => t.name === 'update_site_seo')!.parameters)).not.toContain('redirectHost');
    expect((await tool(h, 'update_site_seo', { redirectHost: 'netlify' })).content).toMatchObject({ ok: false });
    expect('redirectHost' in session.state.site).toBe(false);
    expect('redirectHost' in projectSummary(session.state, session.revision).site.seo).toBe(false);
  });
});
