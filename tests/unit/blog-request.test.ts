/**
 * A blog asked of the assistant is the app's own blog (#1423): the ready-made "posts" collection, its posts written as
 * entries, never a /blog/ page with dated article pages under it. A small model is offered the tool that makes it, a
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
import { applyOperations } from '@engine/apply';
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
    return { toolCalling: this.toolCalling, streaming: true, strictSchemas: false, parallelToolCalls: true, contextWindowTokens: 100000, maxOutputTokens: 32000 } as ReturnType<AgentModelAdapter['capabilities']>;
  }
  async *streamTurn(req: CanonicalModelRequest): AsyncIterable<ModelEvent> {
    this.requests.push(structuredClone(req));
    const turn = this.turns.shift();
    for (const ev of turn ? turn(req) : [{ type: 'done' as const, stopReason: 'end' as const, text: 'Done.', toolCalls: [] }]) yield ev;
  }
}
const call = (id: string, name: string, args: unknown): ModelEvent => ({ type: 'done', stopReason: 'tool_use', text: '', toolCalls: [{ id, name, arguments: JSON.stringify(args) }] });
const lastResult = (req: CanonicalModelRequest) => JSON.parse((req.items.at(-1) as { content?: string }).content ?? '{}') as Record<string, unknown>;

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
async function run(start: ProjectState, text: string, ctx: Partial<ChatContext>, opts: { turns?: Array<(req: CanonicalModelRequest) => ModelEvent[]>; toolCalling?: 'constrained-json' } = {}) {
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
  const r = await orch.send(text, { pageId: session.state.site.homePageId, pageTitle: 'Home', selection: null, selectionLabel: null, viewport: 1280, ...ctx });
  expect(r.ok).toBe(true);
  while (orch.busy || busy) await new Promise((res) => setTimeout(res, 10));
  return { adapter, session };
}

const toolText = (req: CanonicalModelRequest, name: string) => {
  const t = req.tools.find((x) => x.name === name);
  return t ? `${t.description}\n${JSON.stringify(t.parameters)}` : '';
};

describe('a request for a blog (#1423)', () => {
  it('counts as a request for a collection, so a small model is offered the tool that makes the blog', () => {
    for (const text of [REQUEST, 'Start a blog', 'Add two blog posts about glazes', 'Write three posts for the news section', 'Write a post about kiln firing', 'Publish the drafts posts']) expect(asksForCollection(text), text).toBe(true);
    for (const text of ['Make the hero teal', 'Add our post office box to the footer', 'Add a postcode field to the contact form', 'Add a page about cedar fence posts', 'Write a postcard offer on Home']) expect(asksForCollection(text), text).toBe(false);
    const small = { toolCalling: 'constrained-json' as const, contextWindowTokens: 8000 };
    const tools = (collectionRequest: boolean) => toolsForRun({ state: blank(), selection: null, capabilities: small, codeEnabled: false, definitionOps: false, collectionRequest }).tools.map((t) => t.name);
    expect(tools(asksForCollection(REQUEST))).toContain('define_collection');
    expect(tools(false)).not.toContain('define_collection');
  });

  it.each([
    ['a native model', undefined],
    ['a grammar-constrained model', 'constrained-json' as const]
  ])('tells %s on the whole site that a blog is the posts collection, never article pages', async (_, toolCalling) => {
    const { adapter } = await run(blank(), REQUEST, { scope: 'site' }, { toolCalling });
    const req = adapter.requests[0];
    expect(req.tools.map((t) => t.name)).toContain('define_collection');
    // One instruction line names the posts collection, how define_collection makes it, and that a blog is never pages.
    expect(req.system).toMatch(/^(?=[^\n]*\bblog\b)(?=[^\n]*define_collection)(?=[^\n]*"posts")(?=[^\n]*never[^\n]*pages)[^\n]*$/im);
    expect(toolText(req, 'define_collection')).toMatch(/blog[^\n]*"posts"|"posts"[^\n]*blog/i);
    // The page tool's dated articles say they are not a blog's posts.
    expect(toolText(req, 'upsert_page_with_sections')).toMatch(/blog posts? (are|is) (entries|an entry)/i);
  });

  it('makes the posts collection at /blog/ and writes each post as a draft entry, with no page added', async () => {
    const start = blank();
    const results: Record<string, unknown>[] = [];
    const { adapter, session } = await run(start, REQUEST, { scope: 'site' }, {
      turns: [
        () => [call('c1', 'define_collection', { action: 'create', collectionId: 'posts' })],
        (req) => (results.push(lastResult(req)), [call('c2', 'upsert_collection_entry', { collectionId: 'posts', title: 'What Glaze Does to Clay', body: ['Glaze is glass.'] })]),
        (req) => (results.push(lastResult(req)), [call('c3', 'upsert_collection_entry', { collectionId: 'posts', title: 'What Happens in a Kiln Firing', body: ['Heat changes clay.'] })]),
        (req) => (results.push(lastResult(req)), [{ type: 'done', stopReason: 'end', text: 'Started the blog with two draft posts.', toolCalls: [] }])
      ]
    });
    expect(results[0], JSON.stringify(results[0])).toMatchObject({ ok: true, collectionId: 'posts', route: '/blog/' });
    for (const r of results.slice(1)) expect(r, JSON.stringify(r)).toMatchObject({ ok: true });
    expect(adapter.requests).toHaveLength(4);
    // The step that makes the blog can already write its posts (#1952); once it exists, the next step is told how.
    expect(adapter.requests[0].tools.find((t) => t.name === 'upsert_collection_entry')).toEqual(adapter.requests[1].tools.find((t) => t.name === 'upsert_collection_entry'));
    expect(adapter.requests[0].tools.map((t) => t.name)).toContain('upsert_collection_entry');
    expect(adapter.requests[1].system).toMatch(/^(?=[^\n]*\bblog\b)(?=[^\n]*upsert_collection_entry)(?=[^\n]*never[^\n]*pages)[^\n]*$/im);
    const posts = session.state.collections.posts;
    expect(posts.settings.route).toBe('/blog/');
    expect(Object.keys(posts.settings.taxonomies).sort()).toEqual(['categories', 'tags']);
    expect(Object.values(posts.entries).map((e) => [e.title, e.draft]).sort()).toEqual([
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
      expect(req.system).toMatch(/^(?=[^\n]*\bblog\b)(?=[^\n]*"posts")(?=[^\n]*request_clarification \(widenScope: true\))(?=[^\n]*never[^\n]*pages)[^\n]*$/im);
    }
  });

  it.each([
    ['a native model', undefined],
    ['a grammar-constrained model', 'constrained-json' as const]
  ])('has %s answer a question with where the author writes a blog post', async (_, toolCalling) => {
    const question = 'Where do I go to write a new blog post myself?';
    // Answered in words, the steps are the answer: an arrowed path with no located field is sent back as made-up labels.
    const answer = 'Open Content in the left rail, choose Posts, then New post.';
    const asked = async (start: ProjectState) => (await run(start, question, { mode: 'ask' }, { toolCalling, turns: [() => [{ type: 'done', stopReason: 'end', text: answer, toolCalls: [] }]] })).adapter.requests;
    const none = await asked(blank());
    expect(blogLine(none[0].system)).toMatch(/no blog yet[^\n]*Content[^\n]*Blog posts/);
    const named = withPosts(blank());
    named.collections.posts.settings.name = 'Journal';
    named.collections.posts.settings.singularName = 'Entry';
    const some = await asked(named);
    expect(blogLine(some[0].system)).toMatch(/blog post[^\n]*Content[^\n]*"Journal"[^\n]*New entry/);
    expect(some[0].system).not.toMatch(/no blog yet/);
    for (const reqs of [none, some]) {
      expect(blogLine(reqs[0].system)).toMatch(/never[^\n]*Article starter/);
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
