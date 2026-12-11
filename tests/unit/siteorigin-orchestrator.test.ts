/**
 * The real orchestrator, session and tools driven by the free SiteOrigin AI tier's adapter (#3865), with the service
 * played by an injected fetch: tool calls run and their results go back under the service's IDs, and the tier's own
 * failures (a used-up allowance, a refused session, a long rate limit) end a run the way the tier needs.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AiEvent, ChatContext } from '@shared/api';
import { createStarterState } from '@catalogue/starters';
import { Orchestrator } from '@agent/orchestrator';
import { SiteOriginAdapter, type SiteOriginAuth } from '@agent/siteorigin';
import { SITEORIGIN_AI_MODEL } from '@shared/siteorigin-ai';
import { ProjectSession } from '../../src/main/project/session';

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

const enc = new TextEncoder();
const frame = (v: unknown) => `data: ${JSON.stringify(v)}\n\n`;
const sse = (...frames: string[]) =>
  new Response(new ReadableStream({ start: (c) => (frames.forEach((f) => c.enqueue(enc.encode(f))), c.close()) }), {
    status: 200,
    headers: { 'content-type': 'text/event-stream' }
  });
const toolCall = (id: string, name: string, args: unknown) =>
  sse(
    frame({
      choices: [
        {
          delta: { tool_calls: [{ index: 0, id, type: 'function', function: { name, arguments: JSON.stringify(args) } }] },
          finish_reason: null
        }
      ]
    }),
    frame({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] }),
    'data: [DONE]\n\n'
  );
const text = (t: string) => sse(frame({ choices: [{ delta: { content: t }, finish_reason: 'stop' }] }), 'data: [DONE]\n\n');
const refusal = (status: number, code: string, extra: Record<string, unknown> = {}, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify({ error: { code, ...extra } }), { status, headers: { 'content-type': 'application/json', ...headers } });

const auth = (): SiteOriginAuth => ({ token: async () => 'tok-orchestrator-0000', rejected: () => undefined });

async function setup(replies: Response[]) {
  const dir = mkdtempSync(join(tmpdir(), 'so-hosted-'));
  dirs.push(dir);
  const session = await ProjectSession.create(dir, createStarterState('business', 'Test', false));
  const fetch = vi.fn(async (_url: unknown, init?: RequestInit) => {
    void init;
    const next = replies.shift();
    if (!next) throw new Error('No reply scripted.');
    return next;
  });
  const adapter = new SiteOriginAdapter({ origin: 'http://127.0.0.1:9999', auth: auth(), fetch });
  const events: AiEvent[] = [];
  let busy = false;
  const orch = new Orchestrator({
    session: () => session,
    adapter: async () => ({ adapter, model: SITEORIGIN_AI_MODEL.id, provider: 'siteorigin' }),
    emit: (e) => events.push(e),
    compileAll: async () => [],
    inspectLayout: async () => ({ issues: [] }),
    onBusyChange: (b) => (busy = b),
    codeEnabled: async () => true
  });
  const header = session.state.site.shell.header.rootIds[0];
  const run = async (message: string) => {
    const ctx: ChatContext = {
      pageId: session.state.site.homePageId,
      pageTitle: 'Home',
      selection: null,
      selectionLabel: null,
      viewport: 1280
    };
    const r = await orch.send(message, ctx);
    expect(r.ok).toBe(true);
    await expect.poll(() => orch.busy || busy, { timeout: 15_000, interval: 5 }).toBe(false);
    const msg = [...events].reverse().find((e) => e.kind === 'message' && e.message?.result)?.message;
    return { result: msg?.result, turn: msg?.model };
  };
  const sent = () => fetch.mock.calls.map((c) => JSON.parse(String((c[1] as RequestInit).body)));
  const activity = () => events.flatMap((e) => (e.kind === 'message' ? (e.message?.activities ?? []).map((a) => a.label) : []));
  return { session, header, run, sent, fetch, orch, activity };
}

const headerName = (session: ProjectSession, header: string) =>
  (session.state.site.shell.header.nodes[header] as { props: Record<string, unknown> }).props.siteName;

describe('the orchestrator on the free SiteOrigin AI tier (#3865)', () => {
  it('runs a streamed tool call, sends its result back under the service’s ID, and finishes', async () => {
    const { session, header, run, sent } = await setup([
      // The hosted tier's small site run asks for the brand tool first (#5496).
      toolCall('call_svc_0', 'request_tools', { groups: ['brand'] }),
      toolCall('call_svc_1', 'update_site_brand', { siteName: 'Harbor Coffee' }),
      text('Renamed the site.')
    ]);
    const { result, turn } = await run('Rename the site to Harbor Coffee');
    expect(result).toMatchObject({ status: 'completed', summary: 'Renamed the site.' });
    expect(headerName(session, header)).toBe('Harbor Coffee');
    expect(turn).toMatchObject({ provider: 'siteorigin', id: SITEORIGIN_AI_MODEL.id, label: SITEORIGIN_AI_MODEL.label });
    const [first, , third] = sent();
    expect(first.model).toBe(SITEORIGIN_AI_MODEL.id);
    const assistant = third.messages.filter((m: { role: string }) => m.role === 'assistant').at(-1);
    expect(assistant.tool_calls[0]).toMatchObject({ id: 'call_svc_1', function: { name: 'update_site_brand' } });
    expect(third.messages.filter((m: { role: string }) => m.role === 'tool').at(-1)).toMatchObject({ tool_call_id: 'call_svc_1' });
  });

  it('ends at a used-up allowance after one request, pointing at Settings rather than a billing page', async () => {
    const { session, header, run, fetch } = await setup([
      refusal(429, 'quota_exhausted', { reset_at: '2026-12-07T00:00:00Z' }, { 'retry-after': '43200' })
    ]);
    const before = headerName(session, header);
    const { result } = await run('Rename the site to Harbor Coffee');
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ status: 'failed', repair: 'settings' });
    expect(result?.summary).toMatch(/Your free SiteOrigin AI allowance is used up until/);
    expect(headerName(session, header)).toBe(before);
  });

  it('says a refused session is the tier’s, never an API key to update', async () => {
    const { run, fetch } = await setup([refusal(401, 'unauthenticated'), refusal(401, 'unauthenticated')]);
    const { result } = await run('Rename the site to Harbor Coffee');
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(result).toMatchObject({ status: 'failed', repair: 'settings' });
    expect(result?.summary).not.toMatch(/API key/);
    expect(result?.summary).toMatch(/SiteOrigin AI could not start a session/);
  });

  it('ends at once at a rate limit longer than the run has left, rather than asking again sooner', async () => {
    const { run, fetch } = await setup([refusal(429, 'rate_limited', {}, { 'retry-after': '3600' })]);
    const { result } = await run('Rename the site to Harbor Coffee');
    expect(fetch).toHaveBeenCalledTimes(1);
    // Nothing was wrong with the request: it is offered again as it was, with no setting to fix first (#3974).
    expect(result).toMatchObject({ status: 'failed', resend: true });
    expect(result?.repair).toBeUndefined();
    expect(result?.summary).toMatch(/rate limiting/);
  });

  it('waits out a rate limit longer than other providers’ retries take, in full, when the run has the time', async () => {
    const { orch, fetch, activity, session } = await setup([refusal(429, 'rate_limited', {}, { 'retry-after': '25' })]);
    const ctx: ChatContext = {
      pageId: session.state.site.homePageId,
      pageTitle: 'Home',
      selection: null,
      selectionLabel: null,
      viewport: 1280
    };
    expect((await orch.send('Rename the site to Harbor Coffee', ctx)).ok).toBe(true);
    await expect
      .poll(activity, { timeout: 5_000, interval: 10 })
      .toContain('SiteOrigin AI is rate limiting requests. Retrying in 25 seconds…');
    // The wait is the service's 25 seconds, not cut to the 20 other providers' retries are held to, and nothing is sent
    // again while it lasts.
    await new Promise((r) => setTimeout(r, 300));
    expect(fetch).toHaveBeenCalledTimes(1);
    orch.stop();
    await expect.poll(() => orch.busy, { timeout: 15_000, interval: 5 }).toBe(false);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('retries a short rate limit as it would any provider', async () => {
    const { session, header, run, fetch } = await setup([
      refusal(429, 'rate_limited', {}, { 'retry-after': '0' }),
      toolCall('c0', 'request_tools', { groups: ['brand'] }),
      toolCall('c1', 'update_site_brand', { siteName: 'Harbor Coffee' }),
      text('Renamed.')
    ]);
    const { result } = await run('Rename the site to Harbor Coffee');
    expect(fetch).toHaveBeenCalledTimes(4);
    expect(result).toMatchObject({ status: 'completed' });
    expect(headerName(session, header)).toBe('Harbor Coffee');
  });
});

describe('the hosted tier’s prefix cache (#5497)', () => {
  type WireTool = { function: { name: string; parameters: Record<string, unknown> } };
  const names = (body: { tools: WireTool[] }) => body.tools.map((t) => t.function.name);

  it('keeps every tool it sent where it was when request_tools opens groups, adding theirs after in the order asked', async () => {
    const { run, sent } = await setup([toolCall('call_g', 'request_tools', { groups: ['find_replace', 'performance'] }), text('Ready.')]);
    await run('Find the old phone number everywhere, then check the speed');
    const [first, second] = sent() as Array<{ tools: WireTool[] }>;
    const before = names(first);
    expect(before.at(-1)).toBe('request_tools');
    const kept = first.tools.slice(0, -1);
    // Nothing in the project changed, so everything the first request sent but the menu goes out again byte for byte,
    // first, and the menu stays last.
    expect(JSON.stringify(second.tools.slice(0, kept.length))).toBe(JSON.stringify(kept));
    // Their tools come after, in the order the model asked for the groups, not the order the run builds them in.
    const added = names(second).slice(kept.length);
    expect(added.slice(0, 3)).toEqual(['search_site_content', 'replace_site_text', 'audit_performance']);
    // The menu, last, no longer offers what it opened.
    const menu = (body: { tools: WireTool[] }) => JSON.stringify(body.tools.at(-1)!.function.parameters);
    expect(names(second).at(-1)).toBe('request_tools');
    expect(menu(first)).toContain('"find_replace"');
    expect(menu(second)).not.toContain('"find_replace"');
    expect(menu(second)).not.toContain('"performance"');
    // The page tool, typed with the site's components, goes after the tools that stay as they are, not first.
    expect(before.indexOf('upsert_page_with_sections')).toBeGreaterThan(before.indexOf('read_project'));
    // Its schema takes the compact form (#5494): one shape for every section, its componentId from the site's catalogue
    // and its props open (read_component gives them), inline where sharing a shape this small would save nothing.
    const page = first.tools.find((t) => t.function.name === 'upsert_page_with_sections')!;
    type Section = { required: string[]; properties: { componentId: { enum: string[] }; props: Record<string, unknown> } };
    const section = (page.function.parameters.properties as { sections: { items: Section } }).sections.items;
    expect(section.required).toContain('componentId');
    expect(section.properties.componentId.enum.length).toBeGreaterThan(0);
    expect(section.properties.props).toMatchObject({ type: 'object' });
    expect(section.properties.props.properties).toBeUndefined();
  });
});
