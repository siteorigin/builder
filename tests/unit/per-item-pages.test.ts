/**
 * A page for each item of a list (#2536): asked with the About page's Team grid selected, on a small model, the run
 * widens, offers a collection or separate pages, confirms the fields and address, then moves the three members into a
 * structured Team collection as published entries and shows the grid from it, so the exported site has each member's
 * page and the About grid still lists them, each linking to its page.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AiEvent } from '@shared/api';
import type { ImageValue, InstanceNode, ListItem, ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { Orchestrator } from '@agent/orchestrator';
import type { AgentModelAdapter, CanonicalModelRequest, ModelEvent } from '@agent/types';
import { generateProject, publishedState } from '@generator/index';
import { ProjectSession } from '../../src/main/project/session';
import { removeRendered, serverHtml } from './generated-site';

class FakeAdapter implements AgentModelAdapter {
  requests: CanonicalModelRequest[] = [];
  constructor(private turns: Array<(req: CanonicalModelRequest) => ModelEvent[]>) {}
  capabilities() {
    // A small window (under FOCUSED_WINDOW_TOKENS): the run gets the focused tools.
    return { toolCalling: 'native' as const, streaming: true, strictSchemas: false, parallelToolCalls: true, contextWindowTokens: 32_000, maxOutputTokens: 4000 } as ReturnType<AgentModelAdapter['capabilities']>;
  }
  async *streamTurn(req: CanonicalModelRequest): AsyncIterable<ModelEvent> {
    this.requests.push(structuredClone(req));
    const turn = this.turns.shift();
    for (const ev of turn ? turn(req) : [{ type: 'done' as const, stopReason: 'end' as const, text: 'Done.', toolCalls: [] }]) yield ev;
  }
}
const call = (id: string, name: string, args: unknown): ModelEvent[] => [{ type: 'done', stopReason: 'tool_use', text: '', toolCalls: [{ id, name, arguments: JSON.stringify(args) }] }];
const lastResult = (req: CanonicalModelRequest) => JSON.parse((req.items.at(-1) as { content?: string }).content ?? '{}') as Record<string, any>;
const ok = (req: CanonicalModelRequest) => expect(lastResult(req), JSON.stringify(lastResult(req)).slice(0, 400)).toMatchObject({ ok: true });

/** The About page and its Team grid in the Business starter. */
function about(s: ProjectState) {
  const page = Object.values(s.pages).find((p) => p.route === '/about/')!;
  const grid = page.rootIds.find((id) => (page.nodes[id] as InstanceNode).definitionId === 'foundation.team.grid')!;
  return { page, grid, people: (page.nodes[grid] as InstanceNode).props.people as Array<ListItem & { name: string; role: string; bio: string; portrait: ImageValue }> };
}

const dirs: string[] = [];
const sessions: ProjectSession[] = [];
afterEach(async () => {
  for (const s of sessions.splice(0)) await s.close().catch(() => undefined);
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
  removeRendered();
});

describe('a page for each Team member, as a collection (#2536)', () => {
  it('asks, then moves the About grid’s members into a published Team collection the grid shows and links to', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'so-per-item-'));
    dirs.push(dir);
    const start = createStarterState('business', 'Riverside Studio', false);
    expect(Object.keys(start.collections ?? {})).toEqual([]);
    const session = await ProjectSession.create(dir, start);
    sessions.push(session);
    const { page, grid, people } = about(session.state);
    expect(people.map((p) => p.name)).toEqual(['Hannah Wells', 'Marcus Lee', 'Sofia Alvarez']);
    const startRevision = session.revision;
    const pagesBefore = Object.keys(session.state.pages).sort();
    const offered = (req: CanonicalModelRequest) => req.tools.map((t) => t.name);
    const written: string[] = [];

    const adapter = new FakeAdapter([
      // Limited to the selected grid: the run asks to change more.
      (req) => {
        expect(offered(req)).not.toContain('define_collection');
        return call('w1', 'request_clarification', { question: 'A page for each member changes more than this section. Allow it?', widenScope: true });
      },
      // Widened from a section that lists items: a small model now has the collection tools and is told to ask first.
      (req) => {
        expect(offered(req)).toEqual(expect.arrayContaining(['define_collection', 'upsert_collection_entry', 'connect_collection_list']));
        expect(req.system).toContain('"Structured collection"');
        expect(req.system).toMatch(/draft: false/);
        return call('q1', 'request_clarification', { question: 'How should the member pages work? A collection shares one layout and makes new members easy to add; custom pages are each designed on their own.', choices: ['Structured collection', 'Individual custom pages'] });
      },
      (req) => {
        expect(JSON.stringify(req.items.at(-1))).toContain('Structured collection');
        return call('q2', 'request_clarification', { question: 'Team at /team/, each member with a portrait, role, short bio and a full profile. Use these?', choices: ['Use these settings', 'Put them under /about/team/'] });
      },
      (req) => {
        expect(JSON.stringify(req.items.at(-1))).toContain('Use these settings');
        // Nothing changed while the author was being asked.
        expect(session.revision).toBe(startRevision);
        return call('c1', 'define_collection', { action: 'create', collectionId: 'team', name: 'Team', singularName: 'Team member', kind: 'structured', pages: { detail: true, archive: false }, route: '/team/', fields: [{ name: 'role', type: 'string', label: 'Role' }, { name: 'bio', type: 'string', label: 'Short bio' }] });
      },
      ...people.map((p, i) => (req: CanonicalModelRequest) => {
        ok(req);
        if (i > 0) written.push(lastResult(req).entryId);
        return call(`e${i}`, 'upsert_collection_entry', { collectionId: 'team', title: p.name, draft: false, ...(p.portrait?.assetId ? { featuredImage: p.portrait.assetId, featuredImageAlt: p.portrait.alt } : {}), values: [{ field: 'role', value: p.role }, { field: 'bio', value: p.bio }], body: [`${p.name} is part of the studio.`] });
      }),
      // Written together, the entries share a date: the run puts them back in the grid's order.
      (req) => {
        ok(req);
        written.push(lastResult(req).entryId);
        expect(offered(req)).toContain('reorder_collection_entries');
        return call('o1', 'reorder_collection_entries', { collectionId: 'team', entryIds: written });
      },
      (req) => {
        ok(req);
        return call('c2', 'connect_collection_list', {
          owner: { kind: 'page', id: page.id },
          nodeId: grid,
          prop: 'people',
          query: { collectionId: 'team' },
          fields: [
            { itemField: 'name', entryField: 'title' },
            { itemField: 'role', entryField: 'field.role' },
            { itemField: 'bio', entryField: 'field.bio' },
            { itemField: 'portrait', entryField: 'featuredImage' },
            { itemField: 'link', entryField: 'entryLink' }
          ]
        });
      },
      (req) => (ok(req), [{ type: 'done', stopReason: 'end', text: 'Made a Team collection with a page for each member, and the About grid now lists them from it.', toolCalls: [] }])
    ]);
    const events: AiEvent[] = [];
    let busy = false;
    const orch = new Orchestrator({ session: () => session, adapter: async () => ({ adapter, model: 'fake', provider: 'openai' }), emit: (e) => events.push(e), compileAll: async () => [], inspectLayout: async () => ({ issues: [] }), onBusyChange: (b) => (busy = b) });
    const r = await orch.send('hey, please add a page for each one of these', { pageId: page.id, pageTitle: 'About', selection: { owner: { kind: 'page', id: page.id }, instancePath: [], nodeId: grid }, selectionLabel: 'Team', viewport: 1280 });
    expect(r.message).toBeUndefined();
    /** Answers the next question the run asks with its choice `pick`. */
    const answer = async (n: number, pick: number) => {
      // Each question once, as first asked: an answered one is sent again with its answer.
      const asked = () => events.flatMap((e) => e.message?.questions ?? []).filter((q, i, all) => all.findIndex((o) => o.id === q.id) === i);
      for (let i = 0; i < 300 && asked().length <= n; i++) await new Promise((res) => setTimeout(res, 10));
      const q = asked()[n];
      expect(q, `question ${n}`).toBeDefined();
      expect(orch.answer(r.runId!, q.id!, q.choices[pick])).toBe(true);
      return q;
    };
    expect((await answer(0, 0)).widen).toBe(true);
    expect((await answer(1, 0)).choices).toEqual(['Structured collection', 'Individual custom pages']);
    await answer(2, 0);
    while (orch.busy || busy) await new Promise((res) => setTimeout(res, 10));
    expect(adapter.requests).toHaveLength(10);

    const state = session.state;
    // Every member is a published entry, in the grid's order, and no static page was made.
    const entries = state.collections.team.settings.entryOrder!.map((id) => state.collections.team.entries[id]);
    expect(entries.map((e) => [e.title, e.draft])).toEqual(people.map((p) => [p.name, false]));
    expect(Object.keys(state.pages).sort()).toEqual(pagesBefore);
    expect((state.pages[page.id].nodes[grid] as InstanceNode).listSources?.people).toMatchObject({ query: { collectionId: 'team' } });

    // The exported site: a page for each member, and the About grid still lists all three, each linking to its page.
    const files = generateProject(publishedState(state));
    const routes = ['hannah-wells', 'marcus-lee', 'sofia-alvarez'];
    for (const slug of routes) expect([...files.keys()], slug).toContain(`src/routes/team/${slug}/+page.svelte`);
    const html = await serverHtml(files, 'per-item-pages-', 'src/routes/about/+page.svelte');
    const rows = [...html.matchAll(/<li class="[^"]*team__member[^"]*">([\s\S]*?)<\/li>/g)].map((m) => m[1]);
    expect(rows).toHaveLength(3);
    rows.forEach((row, i) => {
      for (const text of [people[i].name, people[i].role, people[i].bio]) expect(row).toContain(text.replace(/&/g, '&amp;'));
      expect(row).toMatch(new RegExp(`href="/team/${routes[i]}/?"`));
    });
  });
});
