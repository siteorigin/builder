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
    apply: async (operations, expectedRevision, label, key) => session.apply({ operations, expectedRevision }, { label, source: 'ai', idempotencyKey: key }),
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

    const out = (await tool(h, 'read_project', { sections: ['redirects'] })).content as { ok: boolean; redirects: ReturnType<typeof redirectsRead> };
    expect(out.ok).toBe(true);
    expect(out.redirects.redirectHost).toBe('cloudflare');
    expect(out.redirects.redirects).toEqual(
      expect.arrayContaining([
        { from: '/old-about/', pageId: about.id, source: 'author', leadsTo: '/about/', title: about.title },
        { from: '/older-about/', to: '/old-about/', source: 'author', leadsTo: '/about/', title: about.title, via: ['/old-about/'] }
      ])
    );
    expect(out.redirects.count).toBe(2);
    // The summary says how many there are and which host they are written for, with every read, but not the rules.
    const summary = (await tool(h, 'read_project', {})).content as { site: { seo: Record<string, unknown> } };
    expect(summary.site.seo).toMatchObject({ redirectCount: 2, redirectHost: 'cloudflare' });
    expect('redirects' in summary).toBe(false);
    // The rules are read alone, and offset only goes on reading them.
    expect((await tool(h, 'read_project', { sections: ['redirects', 'tokens'] })).content).toMatchObject({ ok: false, error: { code: 'INVALID_ARGUMENT' } });
    expect((await tool(h, 'read_project', { offset: 2 })).content).toMatchObject({ ok: false, error: { code: 'INVALID_ARGUMENT' } });
    const rest = (await tool(h, 'read_project', { sections: ['redirects'], offset: 1 })).content as { redirects: ReturnType<typeof redirectsRead> };
    expect(rest.redirects).toMatchObject({ count: 2, offset: 1, redirects: [{ from: '/older-about/' }] });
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
      { from: '/gone-page/', to: '/contact/', source: 'author', inactive: 'an earlier redirect has this address' }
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
    expect(read.redirects).toContainEqual({ from: '/our-story/', pageId: about.id, source: 'published', leadsTo: '/about/', title: about.title });
    expect(projectSummary(s, 1).site.seo).toMatchObject({ redirectCount: 1, redirectHost: 'cloudflare' });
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
    expect(read.redirects[1]).toMatchObject({ from: '/old-contact/', leadsTo: '/contact/', inactive: expect.stringMatching(/leads to a draft/) });
  });

  it('is offered to Ask runs, whose tools include read_project with the redirects section', () => {
    const state = starter();
    expect(ASK_TOOLS).toContain('read_project');
    const ask = toolsForRun({ state, selection: null, capabilities: { toolCalling: 'native', contextWindowTokens: 200000 }, codeEnabled: false, definitionOps: true, ask: true } as Parameters<typeof toolsForRun>[0]);
    const read = ask.tools.find((t) => t.name === 'read_project')!;
    expect(JSON.stringify(read.parameters)).toContain('"redirects"');
  });
});

describe('update_site_seo redirectHost', () => {
  it('sets the host a small model’s whole-site run writes redirect rules for', async () => {
    const session = await sessionFor();
    const h = hostFor(session);
    const small = toolsForRun({ state: session.state, selection: null, capabilities: { toolCalling: 'constrained-json', contextWindowTokens: 8000 }, codeEnabled: false, definitionOps: false });
    expect(small.focused).toBe(true);
    expect(JSON.stringify(small.tools.find((t) => t.name === 'update_site_seo')!.parameters)).toContain('netlify');
    expect((await tool(h, 'update_site_seo', { redirectHost: 'netlify' })).content).toMatchObject({ ok: true });
    expect(session.state.site.redirectHost).toBe('netlify');
    // Chosen, the host shows in the summary even before the site keeps any old address.
    expect(projectSummary(session.state, session.revision).site.seo).toEqual({ socialImageSet: expect.any(Boolean), faviconSet: expect.any(Boolean), redirectHost: 'netlify' });
    expect((await tool(h, 'update_site_seo', { redirectHost: 'github' })).content).toMatchObject({ ok: false });
  });
});
