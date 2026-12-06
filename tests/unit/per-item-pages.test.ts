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
import { asksForCollection } from '@agent/tools';
import type { AgentModelAdapter, CanonicalModelRequest, ModelEvent } from '@agent/types';
import { generateProject } from '@generator/index';
import { publishedState } from '@engine/published-state';
import { ProjectSession } from '../../src/main/project/session';
import { removeRendered, serverHtml } from './generated-site';

class FakeAdapter implements AgentModelAdapter {
  requests: CanonicalModelRequest[] = [];
  errors: Error[] = [];
  constructor(private turns: Array<(req: CanonicalModelRequest) => ModelEvent[]>) {}
  capabilities() {
    // A small window (under FOCUSED_WINDOW_TOKENS): the run gets the focused tools.
    return {
      toolCalling: 'native' as const,
      streaming: true,
      strictSchemas: false,
      parallelToolCalls: true,
      contextWindowTokens: 48_000,
      maxOutputTokens: 4000
    } as ReturnType<AgentModelAdapter['capabilities']>;
  }
  async *streamTurn(req: CanonicalModelRequest): AsyncIterable<ModelEvent> {
    this.requests.push(structuredClone(req));
    const turn = this.turns.shift();
    let events: ModelEvent[];
    try {
      events = turn ? turn(req) : [{ type: 'done' as const, stopReason: 'end' as const, text: 'Done.', toolCalls: [] }];
    } catch (e) {
      // An assertion inside a turn would only end the run: keep it to report.
      this.errors.push(e as Error);
      throw e;
    }
    for (const ev of events) yield ev;
  }
}
const call = (id: string, name: string, args: unknown): ModelEvent[] => [
  { type: 'done', stopReason: 'tool_use', text: '', toolCalls: [{ id, name, arguments: JSON.stringify(args) }] }
];
const lastResult = (req: CanonicalModelRequest) =>
  JSON.parse((req.items.at(-1) as { content?: string }).content ?? '{}') as Record<string, any>;
const ok = (req: CanonicalModelRequest) =>
  expect(lastResult(req), JSON.stringify(lastResult(req)).slice(0, 400)).toMatchObject({ ok: true });

/** The About page, its Team grid and the call-to-action banner below it, in the Business starter. */
function about(s: ProjectState) {
  const page = Object.values(s.pages).find((p) => p.route === '/about/')!;
  const by = (definitionId: string) => page.rootIds.find((id) => (page.nodes[id] as InstanceNode).definitionId === definitionId)!;
  const grid = by('foundation.team.grid');
  return {
    page,
    grid,
    banner: by('foundation.cta.banner'),
    people: (page.nodes[grid] as InstanceNode).props.people as Array<
      ListItem & { name: string; role: string; bio: string; portrait: ImageValue }
    >
  };
}

/** The Business starter with its Team grid in an order neither alphabetical nor by date: Sofia, Hannah, Marcus. */
function studio(): ProjectState {
  const s = createStarterState('business', 'Riverside Studio', false);
  const { page, grid } = about(s);
  const node = s.pages[page.id].nodes[grid] as InstanceNode;
  const [hannah, marcus, sofia] = node.props.people as ListItem[];
  node.props.people = [sofia, hannah, marcus];
  return s;
}

/** Waits for `done`, for at most five seconds. */
async function until(done: () => boolean) {
  for (let i = 0; i < 500 && !done(); i++) await new Promise((res) => setTimeout(res, 10));
  expect(done()).toBe(true);
}

/** The About grid's rows as rendered: each member's name and the address it links to. */
async function aboutRows(files: Map<string, string>) {
  const html = await serverHtml(files, 'per-item-pages-', 'src/routes/about/+page.svelte');
  return [...html.matchAll(/<li class="[^"]*team__member[^"]*">([\s\S]*?)<\/li>/g)].map((m) => ({
    row: m[1],
    name: m[1].match(/<a [^>]*>(?:<!---->)?([^<]*)/)?.[1],
    href: m[1].match(/href="([^"]*)"/)?.[1]
  }));
}

const dirs: string[] = [];
const sessions: ProjectSession[] = [];
afterEach(async () => {
  for (const s of sessions.splice(0)) await s.close().catch(() => undefined);
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
  removeRendered();
});

describe('a page for each Team member, as a collection (#2536)', () => {
  /** A session over `start`, an orchestrator on a small model playing `turns`, and a helper that answers its questions. */
  async function setup(start: ProjectState, turns: Array<(req: CanonicalModelRequest) => ModelEvent[]>) {
    const dir = mkdtempSync(join(tmpdir(), 'so-per-item-'));
    dirs.push(dir);
    const session = await ProjectSession.create(dir, start);
    sessions.push(session);
    const adapter = new FakeAdapter(turns);
    const events: AiEvent[] = [];
    let busy = false;
    const orch = new Orchestrator({
      session: () => session,
      adapter: async () => ({ adapter, model: 'fake', provider: 'openai' }),
      emit: (e) => events.push(e),
      compileAll: async () => [],
      inspectLayout: async () => ({ issues: [] }),
      onBusyChange: (b) => (busy = b)
    });
    const send = async (text: string, nodeId: string) => {
      const page = about(session.state).page;
      const r = await orch.send(text, {
        pageId: page.id,
        pageTitle: 'About',
        selection: { owner: { kind: 'page', id: page.id }, instancePath: [], nodeId },
        selectionLabel: 'Section',
        viewport: 1280
      });
      expect(r.message).toBeUndefined();
      return r.runId!;
    };
    // Each question once, as first asked: an answered one is sent again with its answer.
    const asked = () => events.flatMap((e) => e.message?.questions ?? []).filter((q, i, all) => all.findIndex((o) => o.id === q.id) === i);
    /** Answers question `n` of run `runId` with its choice `pick`. */
    const answer = async (runId: string, n: number, pick: number) => {
      await until(() => asked().length > n);
      const q = asked()[n];
      expect(orch.answer(runId, q.id!, q.choices[pick])).toBe(true);
      return q;
    };
    /** Waits for the run to end, and how it ended. */
    const ended = async () => {
      await until(() => !orch.busy && !busy);
      expect(adapter.errors.map((e) => e.message)).toEqual([]);
      return events.filter((e) => e.kind === 'status').at(-1)?.status;
    };
    return { session, adapter, send, answer, ended };
  }
  const offered = (req: CanonicalModelRequest) => req.tools.map((t) => t.name);

  it('asks, then moves the About grid’s members into a published Team collection the grid shows and links to', async () => {
    const start = studio();
    expect(Object.keys(start.collections ?? {})).toEqual([]);
    const { page, grid, people } = about(start);
    expect(people.map((p) => p.name)).toEqual(['Sofia Alvarez', 'Hannah Wells', 'Marcus Lee']);
    const written: string[] = [];
    let startRevision = -1;
    const env = await setup(start, [
      // Limited to the selected grid: the run asks to change more.
      (req) => {
        expect(offered(req)).not.toContain('define_collection');
        return call('w1', 'request_clarification', {
          question: 'A page for each member changes more than this section. Allow it?',
          widenScope: true
        });
      },
      // Widened from a section that lists items: a small model now has the collection tools and is told to ask first.
      (req) => {
        expect(offered(req)).toEqual(expect.arrayContaining(['define_collection', 'upsert_collection_entry', 'connect_collection_list']));
        expect(req.system).toContain('"Structured collection"');
        expect(req.system).toMatch(/draft: false/);
        return call('q1', 'request_clarification', {
          question:
            'How should the member pages work? A collection shares one layout and makes new members easy to add; custom pages are each designed on their own.',
          choices: ['Structured collection', 'Individual custom pages']
        });
      },
      (req) => {
        expect(JSON.stringify(req.items.at(-1))).toContain('Structured collection');
        return call('q2', 'request_clarification', {
          question: 'Team at /team/, each member with a portrait, role, short bio and a full profile. Use these?',
          choices: ['Use these settings', 'Put them under /about/team/']
        });
      },
      (req) => {
        expect(JSON.stringify(req.items.at(-1))).toContain('Use these settings');
        // Nothing changed while the author was being asked.
        expect(env.session.revision).toBe(startRevision);
        return call('c1', 'define_collection', {
          action: 'create',
          collectionId: 'team',
          name: 'Team',
          singularName: 'Team member',
          kind: 'structured',
          pages: { detail: true, archive: false },
          route: '/team/',
          fields: [
            { name: 'role', type: 'string', label: 'Role' },
            { name: 'bio', type: 'string', label: 'Short bio' }
          ]
        });
      },
      // Each a day later than the one before, so newest first would turn the grid upside down.
      ...people.map((p, i) => (req: CanonicalModelRequest) => {
        ok(req);
        if (i > 0) written.push(lastResult(req).entryId);
        return call(`e${i}`, 'upsert_collection_entry', {
          collectionId: 'team',
          title: p.name,
          draft: false,
          publishedAt: `2026-01-0${i + 1}`,
          ...(p.portrait?.assetId ? { featuredImage: p.portrait.assetId, featuredImageAlt: p.portrait.alt } : {}),
          values: [
            { field: 'role', value: p.role },
            { field: 'bio', value: p.bio }
          ],
          body: [`${p.name} is part of the studio.`]
        });
      }),
      // The run puts them in the grid's order, which their dates would not give.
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
          query: { collectionId: 'team', sort: [{ field: 'entryOrder' }] },
          fields: [
            { itemField: 'name', entryField: 'title' },
            { itemField: 'role', entryField: 'field.role' },
            { itemField: 'bio', entryField: 'field.bio' },
            { itemField: 'portrait', entryField: 'featuredImage' },
            { itemField: 'link', entryField: 'entryLink' }
          ]
        });
      },
      (req) => (
        ok(req),
        [
          {
            type: 'done',
            stopReason: 'end',
            text: 'Made a Team collection with a page for each member, and the About grid now lists them from it.',
            toolCalls: []
          }
        ]
      )
    ]);
    startRevision = env.session.revision;
    const pagesBefore = Object.keys(env.session.state.pages).sort();
    const runId = await env.send('hey, please add a page for each one of these', grid);
    expect((await env.answer(runId, 0, 0)).widen).toBe(true);
    expect((await env.answer(runId, 1, 0)).choices).toEqual(['Structured collection', 'Individual custom pages']);
    await env.answer(runId, 2, 0);
    expect(await env.ended()).toBe('completed');

    const state = env.session.state;
    const team = state.collections.team;
    // A structured collection with a page per member and no index; every member a published entry, in the grid's
    // order; and no static page made.
    expect(team.settings).toMatchObject({ kind: 'structured', pages: { detail: true, archive: false }, route: '/team/' });
    expect(team.settings.entryOrder!.map((id) => [team.entries[id].title, team.entries[id].draft])).toEqual(
      people.map((p) => [p.name, false])
    );
    expect(Object.keys(state.pages).sort()).toEqual(pagesBefore);
    expect((state.pages[page.id].nodes[grid] as InstanceNode).listSources?.people).toMatchObject({ query: { collectionId: 'team' } });

    // The exported site: a page for each member, and the About grid still lists all three in its order, each linking
    // to its own page.
    const files = generateProject(publishedState(state));
    const slugs = ['sofia-alvarez', 'hannah-wells', 'marcus-lee'];
    for (const slug of slugs) expect([...files.keys()], slug).toContain(`src/routes/team/${slug}/+page.svelte`);
    const rows = await aboutRows(files);
    expect(rows.map((r) => [r.name, r.href])).toEqual(people.map((p, i) => [p.name, `/team/${slugs[i]}/`]));
    rows.forEach(({ row }, i) => {
      for (const text of [people[i].role, people[i].bio]) expect(row).toContain(text.replace(/&/g, '&amp;'));
    });

    // Had a member stayed a draft, the export would drop both their page and their row.
    const drafted = structuredClone(state);
    const hannah = Object.values(drafted.collections.team.entries).find((e) => e.title === 'Hannah Wells')!;
    hannah.draft = true;
    const without = generateProject(publishedState(drafted));
    expect([...without.keys()]).not.toContain('src/routes/team/hannah-wells/+page.svelte');
    expect((await aboutRows(without)).map((r) => [r.name, r.href])).toEqual([
      ['Sofia Alvarez', '/team/sofia-alvarez/'],
      ['Marcus Lee', '/team/marcus-lee/']
    ]);
  });

  it('offers the collection tools from the Team grid whatever the words, and not from a section with no list', async () => {
    const text = 'Give these people profile pages';
    expect(asksForCollection(text, studio())).toBe(false);
    for (const [section, expected] of [
      ['grid', true],
      ['banner', false]
    ] as const) {
      // A small selection run asks with request_wider_scope, which every selection is offered.
      const env = await setup(studio(), [
        () => call('w1', 'request_wider_scope', { question: 'This changes more than the section. Allow it?' })
      ]);
      const runId = await env.send(text, about(env.session.state)[section]);
      expect((await env.answer(runId, 0, 0)).widen).toBe(true);
      await env.ended();
      const tools = offered(env.adapter.requests[1]);
      for (const name of ['define_collection', 'connect_collection_list'])
        expect(tools.includes(name), `${section} ${name}`).toBe(expected);
    }
  });
});
