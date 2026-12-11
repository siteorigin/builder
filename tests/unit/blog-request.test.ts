/**
 * A blog asked of the assistant is the app's own blog (#1423): the ready-made "posts" collection, its posts written as
 * entries, never a /blog/ page with a page for each post under it. A small model asks for the tool that makes it, a
 * run limited to one page asks to widen first, and a question says where the author writes a post.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ChatContext } from '@shared/api';
import type { ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState, type StarterId } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { Orchestrator } from '@agent/orchestrator';
import type { AgentModelAdapter, CanonicalModelRequest, ModelEvent } from '@agent/types';
import { asksForCollection, toolsForRun } from '@agent/tools';
import { ProjectSession } from '../../src/main/project/session';

const REQUEST = 'please add a blog to my site with two short posts, one about glazes and one about kiln firing';

class FakeAdapter implements AgentModelAdapter {
  requests: CanonicalModelRequest[] = [];
  constructor(
    private turns: Array<(req: CanonicalModelRequest) => ModelEvent[]> = [],
    private toolCalling: 'native' | 'constrained-json' = 'native'
  ) {}
  capabilities() {
    return {
      toolCalling: this.toolCalling,
      streaming: true,
      strictSchemas: false,
      parallelToolCalls: true,
      contextWindowTokens: 100000,
      maxOutputTokens: 32000
    } as ReturnType<AgentModelAdapter['capabilities']>;
  }
  async *streamTurn(req: CanonicalModelRequest): AsyncIterable<ModelEvent> {
    this.requests.push(structuredClone(req));
    const turn = this.turns.shift();
    for (const ev of turn ? turn(req) : [{ type: 'done' as const, stopReason: 'end' as const, text: 'Done.', toolCalls: [] }]) yield ev;
  }
}
const call = (id: string, name: string, args: unknown): ModelEvent => ({
  type: 'done',
  stopReason: 'tool_use',
  text: '',
  toolCalls: [{ id, name, arguments: JSON.stringify(args) }]
});
const lastResult = (req: CanonicalModelRequest) =>
  JSON.parse((req.items.at(-1) as { content?: string }).content ?? '{}') as Record<string, unknown>;

const blank = () => structuredClone(createStarterState('blank' as StarterId, 'Clay Studio', false));
const withPosts = (s: ProjectState) => applyOperations(s, [{ type: 'collection.create', collectionId: 'posts' } as EditOperation]).state;
/** A blog synced from an external source: read-only here. */
const synced = (s: ProjectState) => {
  const out = structuredClone(withPosts(s));
  out.collections.posts.settings.sourceId = 'src_wp';
  return out;
};
/** The one instruction line about where a blog post is written, from a question's instructions. */
const blogLine = (system: string) => system.split('\n').find((l) => /\bblog\b/i.test(l) && /Content|external source/.test(l)) ?? '';

const dirs: string[] = [];
const sessions: ProjectSession[] = [];
afterEach(async () => {
  for (const s of sessions.splice(0)) await s.close().catch(() => undefined);
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

/** Sends one request to a project and returns the model's adapter, with every request it was sent, and the session. */
async function run(
  start: ProjectState,
  text: string,
  ctx: Partial<ChatContext>,
  opts: { turns?: Array<(req: CanonicalModelRequest) => ModelEvent[]>; toolCalling?: 'constrained-json' } = {}
) {
  const dir = mkdtempSync(join(tmpdir(), 'so-blog-'));
  dirs.push(dir);
  const session = await ProjectSession.create(dir, start);
  sessions.push(session);
  const adapter = new FakeAdapter(opts.turns, opts.toolCalling);
  let busy = false;
  const orch = new Orchestrator({
    session: () => session,
    adapter: async () => ({ adapter, model: 'fake', provider: 'openai' }),
    emit: () => {},
    compileAll: async () => [],
    inspectLayout: async () => ({ issues: [] }),
    onBusyChange: (b) => (busy = b)
  });
  const r = await orch.send(text, {
    pageId: session.state.site.homePageId,
    pageTitle: 'Home',
    selection: null,
    selectionLabel: null,
    viewport: 1280,
    ...ctx
  });
  expect(r.ok).toBe(true);
  while (orch.busy || busy) await new Promise((res) => setTimeout(res, 10));
  return { adapter, session };
}

/**
 * A grammar-constrained (small) model asks for the collection tools first (#3863): its next request has them. A site with
 * no collection yet needs the tools that make one (collection_schema); one with its posts, those that write them (#5496).
 */
const asksForCollections = (toolCalling: 'constrained-json' | undefined, state: ProjectState) =>
  toolCalling
    ? {
        turns: [
          () => [
            call('t1', 'request_tools', { groups: [Object.keys(state.collections).length ? 'collection_entries' : 'collection_schema'] })
          ]
        ]
      }
    : {};

const toolText = (req: CanonicalModelRequest, name: string) => {
  const t = req.tools.find((x) => x.name === name);
  return t ? `${t.description}\n${JSON.stringify(t.parameters)}` : '';
};

describe('a request for a blog (#1423)', () => {
  it('counts as a request for a collection, so a small model is offered the tool that makes the blog', () => {
    for (const text of [
      REQUEST,
      'Start a blog',
      'Add two blog posts about glazes',
      'Write three posts for the news section',
      'Write a post about kiln firing',
      'Publish the drafts posts'
    ])
      expect(asksForCollection(text), text).toBe(true);
    for (const text of [
      'Make the hero teal',
      'Add our post office box to the footer',
      'Add a postcode field to the contact form',
      'Add a page about cedar fence posts',
      'Write a postcard offer on Home'
    ])
      expect(asksForCollection(text), text).toBe(false);
    const small = { toolCalling: 'constrained-json' as const, contextWindowTokens: 8000 };
    const tools = (collectionSchemaRequest: boolean) =>
      toolsForRun({
        state: blank(),
        selection: null,
        capabilities: small,
        codeEnabled: false,
        definitionOps: false,
        collectionSchemaRequest
      }).tools.map((t) => t.name);
    expect(tools(asksForCollection(REQUEST))).toContain('define_collection');
    expect(tools(false)).not.toContain('define_collection');
  });

  it.each([
    ['a native model', undefined],
    ['a grammar-constrained model', 'constrained-json' as const]
  ])('tells %s on the whole site that a blog is the posts collection, never article pages', async (_, toolCalling) => {
    const { adapter } = await run(blank(), REQUEST, { scope: 'site' }, { toolCalling, ...asksForCollections(toolCalling, blank()) });
    if (toolCalling) expect(adapter.requests[0].tools.map((t) => t.name)).not.toContain('define_collection');
    const req = adapter.requests[toolCalling ? 1 : 0];
    expect(req.tools.map((t) => t.name)).toContain('define_collection');
    // One instruction line names the posts collection, how define_collection makes it, and that a blog is never pages.
    expect(req.system).toMatch(/^(?=[^\n]*\bblog\b)(?=[^\n]*define_collection)(?=[^\n]*"posts")(?=[^\n]*never[^\n]*pages)[^\n]*$/im);
    expect(toolText(req, 'define_collection')).toMatch(/blog[^\n]*"posts"|"posts"[^\n]*blog/i);
    // The page tool says a blog's posts are entries.
    expect(toolText(req, 'upsert_page_with_sections')).toMatch(/blog posts? (are|is) (entries|an entry)/i);
  });

  it('makes the posts collection at /blog/ and writes each post as a draft entry, with no page added', async () => {
    const start = blank();
    const results: Record<string, unknown>[] = [];
    const { adapter, session } = await run(
      start,
      REQUEST,
      { scope: 'site' },
      {
        turns: [
          () => [call('c1', 'define_collection', { action: 'create', collectionId: 'posts' })],
          (req) => (
            results.push(lastResult(req)),
            [call('c2', 'upsert_collection_entry', { collectionId: 'posts', title: 'What Glaze Does to Clay', body: ['Glaze is glass.'] })]
          ),
          (req) => (
            results.push(lastResult(req)),
            [
              call('c3', 'upsert_collection_entry', {
                collectionId: 'posts',
                title: 'What Happens in a Kiln Firing',
                body: ['Heat changes clay.']
              })
            ]
          ),
          (req) => (
            results.push(lastResult(req)),
            [{ type: 'done', stopReason: 'end', text: 'Started the blog with two draft posts.', toolCalls: [] }]
          )
        ]
      }
    );
    expect(results[0], JSON.stringify(results[0])).toMatchObject({ ok: true, collectionId: 'posts', route: '/blog/' });
    for (const r of results.slice(1)) expect(r, JSON.stringify(r)).toMatchObject({ ok: true });
    expect(adapter.requests).toHaveLength(4);
    // The step that makes the blog can already write its posts (#1952); once it exists, the next step is told how.
    expect(adapter.requests[0].tools.find((t) => t.name === 'upsert_collection_entry')).toEqual(
      adapter.requests[1].tools.find((t) => t.name === 'upsert_collection_entry')
    );
    expect(adapter.requests[0].tools.map((t) => t.name)).toContain('upsert_collection_entry');
    expect(adapter.requests[1].system).toMatch(/^(?=[^\n]*\bblog\b)(?=[^\n]*upsert_collection_entry)(?=[^\n]*never[^\n]*pages)[^\n]*$/im);
    const posts = session.state.collections.posts;
    expect(posts.settings.route).toBe('/blog/');
    expect(Object.keys(posts.settings.taxonomies).sort()).toEqual(['categories', 'tags']);
    expect(
      Object.values(posts.entries)
        .map((e) => [e.title, e.draft])
        .sort()
    ).toEqual([
      ['What Glaze Does to Clay', true],
      ['What Happens in a Kiln Firing', true]
    ]);
    expect(Object.keys(session.state.pages)).toEqual(Object.keys(start.pages));
  });

  it.each([
    ['a native model', undefined],
    ['a grammar-constrained model', 'constrained-json' as const]
  ])('has %s limited to one page ask to widen before it starts a blog', async (_, toolCalling) => {
    for (const start of [blank(), withPosts(blank())]) {
      const { adapter } = await run(start, REQUEST, { scope: 'page' }, { toolCalling });
      const req = adapter.requests[0];
      expect(req.tools.map((t) => t.name)).toContain('request_clarification');
      expect(req.system).toMatch(
        /^(?=[^\n]*\bblog\b)(?=[^\n]*"posts")(?=[^\n]*request_clarification \(widenScope: true\))(?=[^\n]*never[^\n]*pages)[^\n]*$/im
      );
    }
  });

  it.each([
    ['a native model', undefined],
    ['a grammar-constrained model', 'constrained-json' as const]
  ])('has %s answer a question with where the author writes a blog post', async (_, toolCalling) => {
    const question = 'Where do I go to write a new blog post myself?';
    // Answered in words, the steps are the answer: an arrowed path with no located field is sent back as made-up labels.
    const answer = 'Open Content in the left rail, choose Posts, then New post.';
    const asked = async (start: ProjectState) =>
      (
        await run(
          start,
          question,
          { mode: 'ask' },
          { toolCalling, turns: [() => [{ type: 'done', stopReason: 'end', text: answer, toolCalls: [] }]] }
        )
      ).adapter.requests;
    const none = await asked(blank());
    expect(blogLine(none[0].system)).toMatch(/no blog yet[^\n]*Content[^\n]*Blog posts/);
    const named = withPosts(blank());
    named.collections.posts.settings.name = 'Journal';
    named.collections.posts.settings.singularName = 'Entry';
    const some = await asked(named);
    expect(blogLine(some[0].system)).toMatch(/blog post[^\n]*Content[^\n]*"Journal"[^\n]*New entry/);
    expect(some[0].system).not.toMatch(/no blog yet/);
    for (const reqs of [none, some]) {
      expect(blogLine(reqs[0].system)).toMatch(/never as pages/);
      // News and announcements are written there too (#2318).
      expect(blogLine(reqs[0].system)).toMatch(/news[^\n]*announcement|announcement[^\n]*news/i);
      expect(blogLine(reqs[0].system)).not.toMatch(/→|->/);
      expect(reqs, 'answered without being sent back').toHaveLength(1);
    }
    // A synced blog is written at its source: no New post button points the author there.
    const away = blogLine((await asked(synced(blank())))[0].system);
    expect(away).toMatch(/synced from an external source/);
    expect(away).not.toMatch(/New post/);
  });

  it.each([
    ['the whole site', 'site' as const],
    ['one page', 'page' as const]
  ])('says a synced blog is written at its source, on %s, rather than writing or asking to widen', async (_, scope) => {
    const { adapter } = await run(synced(blank()), REQUEST, { scope });
    const system = adapter.requests[0].system;
    expect(system).toMatch(/^[^\n]*"posts"[^\n]*synced from an external source[^\n]*never[^\n]*pages[^\n]*$/im);
    expect(system).not.toMatch(/^[^\n]*"posts"[^\n]*widenScope[^\n]*$/im);
    expect(system).not.toMatch(/write each one with upsert_collection_entry/);
  });
});

/** A request for news or an announcement (#2318): a post in the "posts" collection, never a dated article page. */
const NEWS = 'Write an announcement that the studio reopens on 3 March, and a news item about our new kiln';

describe('a request for news or announcements (#2318)', () => {
  it('counts as a request for a collection, so a small model is offered the tools that write posts', () => {
    for (const text of [
      NEWS,
      'Add a news item about the spring fair',
      'Post an announcement about holiday hours',
      'Share some news: we won an award',
      'Write two announcements'
    ])
      expect(asksForCollection(text), text).toBe(true);
    // A newsletter is no news.
    for (const text of ['Add a newsletter signup to the footer', 'Make the hero teal']) expect(asksForCollection(text), text).toBe(false);
    const small = { toolCalling: 'constrained-json' as const, contextWindowTokens: 8000 };
    const tools = toolsForRun({
      state: blank(),
      selection: null,
      capabilities: small,
      codeEnabled: false,
      definitionOps: false,
      collectionSchemaRequest: asksForCollection(NEWS),
      collectionEntriesRequest: asksForCollection(NEWS)
    }).tools.map((t) => t.name);
    expect(tools).toContain('define_collection');
    expect(tools).toContain('upsert_collection_entry');
  });

  it.each([
    ['a native model', undefined],
    ['a grammar-constrained model', 'constrained-json' as const]
  ])('tells %s that news and announcements are posts, never pages, and offers no article starter', async (_, toolCalling) => {
    for (const start of [blank(), withPosts(blank())]) {
      const { adapter } = await run(start, NEWS, { scope: 'site' }, { toolCalling, ...asksForCollections(toolCalling, start) });
      const req = adapter.requests[toolCalling ? 1 : 0];
      expect(req.system).toMatch(/^(?=[^\n]*\bnews\b)(?=[^\n]*announcements?)(?=[^\n]*"posts")(?=[^\n]*never[^\n]*pages)[^\n]*$/im);
      expect(toolText(req, 'upsert_page_with_sections')).toMatch(/news[^\n]*entries of the "posts" collection/i);
      expect(toolText(req, 'upsert_page_with_sections')).not.toMatch(/articleDate|newsHidden/);
      expect(toolText(req, 'apply_operations')).not.toMatch(/articleDate|newsHidden|"article"/);
    }
  });

  it('makes the posts collection when the site has none, then writes the news and the announcement as entries, with no page added', async () => {
    const start = blank();
    const results: Record<string, unknown>[] = [];
    const { session } = await run(
      start,
      NEWS,
      { scope: 'site' },
      {
        turns: [
          () => [call('n1', 'define_collection', { action: 'create', collectionId: 'posts' })],
          (req) => (
            results.push(lastResult(req)),
            [
              call('n2', 'upsert_collection_entry', {
                collectionId: 'posts',
                title: 'We Reopen on 3 March',
                publishedAt: '2027-03-03',
                body: ['The studio reopens on 3 March.']
              })
            ]
          ),
          (req) => (
            results.push(lastResult(req)),
            [call('n3', 'upsert_collection_entry', { collectionId: 'posts', title: 'Our New Kiln', body: ['A bigger kiln arrives.'] })]
          ),
          (req) => (
            results.push(lastResult(req)),
            [{ type: 'done', stopReason: 'end', text: 'Added the announcement and the news item as draft posts.', toolCalls: [] }]
          )
        ]
      }
    );
    for (const r of results) expect(r, JSON.stringify(r)).toMatchObject({ ok: true });
    const entries = Object.values(session.state.collections.posts.entries);
    expect(entries.map((e) => [e.title, e.draft]).sort()).toEqual([
      ['Our New Kiln', true],
      ['We Reopen on 3 March', true]
    ]);
    expect(entries.find((e) => e.title === 'We Reopen on 3 March')?.publishedAt).toBe('2027-03-03');
    expect(Object.keys(session.state.pages)).toEqual(Object.keys(start.pages));
  });

  it('writes into the posts collection the site already has', async () => {
    const start = withPosts(blank());
    const { session, adapter } = await run(
      start,
      'Post an announcement about holiday hours',
      { scope: 'site' },
      {
        turns: [
          () => [call('n1', 'upsert_collection_entry', { collectionId: 'posts', title: 'Holiday Hours', body: ['We close on the 25th.'] })],
          () => [{ type: 'done', stopReason: 'end', text: 'Drafted the announcement.', toolCalls: [] }]
        ]
      }
    );
    expect(adapter.requests[0].system).toMatch(
      /^(?=[^\n]*announcement)(?=[^\n]*upsert_collection_entry)(?=[^\n]*never[^\n]*pages)[^\n]*$/im
    );
    expect(Object.values(session.state.collections.posts.entries).map((e) => e.title)).toEqual(['Holiday Hours']);
    expect(Object.keys(session.state.pages)).toEqual(Object.keys(start.pages));
  });

  it('refuses a dated article page the model makes anyway, naming the field, and changes nothing', async () => {
    const start = blank();
    const { session, adapter } = await run(
      start,
      NEWS,
      { scope: 'site' },
      {
        turns: [
          // A valid edit first: the batch is refused whole, the edit before the refused operation included.
          () => [
            call('a1', 'apply_operations', {
              expectedRevision: 0,
              operations: [
                { type: 'page.update', pageId: start.site.homePageId, title: 'Welcome' },
                { type: 'page.create', title: 'We reopen', route: '/news/reopen/', articleDate: '2027-03-01' }
              ]
            })
          ],
          () => [
            call('a2', 'upsert_page_with_sections', {
              slug: 'news/kiln',
              title: 'Our new kiln',
              articleDate: '2027-03-03',
              sections: [{ componentId: 'content.text', props: { heading: '', body: 'A bigger kiln.' } }]
            })
          ],
          () => [{ type: 'done', stopReason: 'end', text: 'Could not add them.', toolCalls: [] }]
        ]
      }
    );
    for (const [i, id] of [
      [1, 'a1'],
      [2, 'a2']
    ] as const) {
      const r = adapter.requests[i].items.find((it) => it.kind === 'tool_result' && it.callId === id) as {
        content: string;
        isError: boolean;
      };
      expect(r.isError, id).toBe(true);
      expect(r.content, id).toMatch(/Unrecognized key.*articleDate/);
    }
    expect(session.state.pages).toEqual(start.pages);
    expect(session.revision).toBe(0);
  });

  it.each([
    ['a native model', undefined],
    ['a grammar-constrained model', 'constrained-json' as const]
  ])('has %s limited to one page ask to widen before it writes news', async (_, toolCalling) => {
    for (const start of [blank(), withPosts(blank())]) {
      const { adapter } = await run(start, NEWS, { scope: 'page' }, { toolCalling });
      const req = adapter.requests[0];
      expect(req.system).toMatch(
        /^(?=[^\n]*\bnews\b)(?=[^\n]*"posts")(?=[^\n]*request_clarification \(widenScope: true\))(?=[^\n]*never[^\n]*pages)[^\n]*$/im
      );
    }
  });
});
