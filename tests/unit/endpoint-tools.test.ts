/**
 * The assistant's tools for the site's own API endpoints (#1974): with Developer mode on, a whole-site run lists,
 * reads, makes and changes src/routes/api endpoints, declares the variables they read and tests them in the preview,
 * each save and test request allowed by the author in the app's words. What it writes is one History step with its
 * documents, which Undo takes back. A variable's value and a test answer's text never reach the model. Without
 * Developer mode, for a live-session guest, or in a run limited to less than the site, nothing is offered.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createStarterState } from '@catalogue/starters';
import { ENV_DECLARATIONS, ENV_DECLARATIONS_FILE, ENV_NAMES_FILE } from '@shared/endpoint-env';
import { endpointOrigins, isApiEndpointFile } from '@shared/endpoints';
import type { AiEvent, ChatMessage } from '@shared/api';
import { ProjectSession } from '../../src/main/project/session';
import { createAgentEndpoints } from '../../src/main/project/agent-endpoints';
import { Orchestrator } from '@agent/orchestrator';
import { asksForEndpoint, toolsForRun } from '@agent/tools';
import {
  CREATE_ENDPOINT_BRIEF,
  CREATE_ENDPOINT_DESCRIPTION,
  CREATE_ENDPOINT_ARGS,
  deleteDetail,
  fetchesElsewhere,
  MAX_REVIEW_CHARS,
  saveQuestion,
  UPDATE_ENDPOINT_ARGS
} from '@agent/endpoint-tools';
import { endpointGuidance } from '@agent/orchestrator';
import { endpointSyntax } from '../../src/main/project/endpoint-parse';
import { findForbiddenShapes, toStrictSchema } from '@agent/strict-schema';
import type { AgentModelAdapter, CanonicalModelRequest, ModelEvent } from '@agent/types';

const dirs: string[] = [];
const open: ProjectSession[] = [];
afterEach(async () => {
  for (const s of open.splice(0)) await s.close().catch(() => undefined);
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

const SECRET = 'sk-live-9f8e7d6c5b4a3f2e';
const FRESH_TOKEN = 'tok_ab12cd34ef56';
const LEAD = 'src/routes/api/solar-lead/+server.ts';
const LEAD_CODE = `import { json } from '@sveltejs/kit';
import { CRM_KEY } from '$app/env/private';

export const POST = async ({ request }) => {
	const lead = await request.json();
	const r = await fetch('https://api.crm.example/v1/leads', { method: 'POST', headers: { authorization: CRM_KEY }, body: JSON.stringify(lead) });
	return json({ ok: r.ok, lead: { id: 'L1', email: lead.email } }, { status: 201 });
};
`;

async function project() {
  const dir = mkdtempSync(join(tmpdir(), 'so-endpoint-tools-'));
  dirs.push(dir);
  const s = await ProjectSession.create(dir, createStarterState('business', 'Solar', false));
  open.push(s);
  // A local value the author typed in Site settings > Deployment and API endpoints > API endpoints: never the model's to see.
  writeFileSync(join(dir, '.env'), `CRM_KEY=${SECRET}\n`);
  return { dir, s };
}
const put = (dir: string, rel: string, t: string) => {
  mkdirSync(dirname(join(dir, rel)), { recursive: true });
  writeFileSync(join(dir, rel), t);
};

/** A preview that answers every request with JSON holding the secret and a token it was just given: neither may leave the main process. */
function preview() {
  const seen: Array<{ url: string; method: string; body: string | null; type: string | null }> = [];
  const fetch = (async (url: string | URL, init?: RequestInit) => {
    const h = new Headers(init?.headers);
    seen.push({
      url: String(url),
      method: String(init?.method),
      body: typeof init?.body === 'string' ? init.body : null,
      type: h.get('content-type')
    });
    return new Response(JSON.stringify({ ok: true, lead: { id: 'L1', email: 'ana@example.com' }, echo: SECRET, token: FRESH_TOKEN }), {
      status: 201,
      headers: { 'content-type': `application/json; note=${FRESH_TOKEN}` }
    });
  }) as typeof globalThis.fetch;
  return { seen, fetch };
}

class FakeAdapter implements AgentModelAdapter {
  requests: CanonicalModelRequest[] = [];
  constructor(
    private turns: Array<(req: CanonicalModelRequest) => ModelEvent[]>,
    private window = 100000
  ) {}
  capabilities() {
    return {
      toolCalling: 'native' as const,
      streaming: true,
      strictSchemas: false,
      parallelToolCalls: true,
      contextWindowTokens: this.window,
      maxOutputTokens: 32000
    } as ReturnType<AgentModelAdapter['capabilities']>;
  }
  async *streamTurn(req: CanonicalModelRequest): AsyncIterable<ModelEvent> {
    this.requests.push(structuredClone(req));
    const turn = this.turns.shift();
    for (const ev of turn ? turn(req) : finish('Done.')) yield ev;
  }
}
const call = (id: string, name: string, args: unknown): ModelEvent => ({
  type: 'done',
  stopReason: 'tool_use',
  text: '',
  toolCalls: [{ id, name, arguments: JSON.stringify(args) }]
});
const finish = (text: string): ModelEvent[] => [{ type: 'done', stopReason: 'end', text, toolCalls: [] }];
const lastResult = (req: CanonicalModelRequest) =>
  JSON.parse((req.items.at(-1) as { content?: string }).content ?? '{}') as Record<string, any>;
const SITE_CTX = { pageId: '', pageTitle: 'Home', selection: null, selectionLabel: null, viewport: 1280, scope: 'site' as const };

/** An orchestrator over `s` whose questions are answered by `answer` (the first choice by default). */
function orchestrator(
  s: ProjectSession,
  adapter: FakeAdapter,
  opts: { answer?: (choices: string[]) => string; developer?: boolean; fetch?: typeof fetch } = {}
) {
  const asked: string[] = [];
  const restarts: number[] = [];
  const hosts: string[] = [];
  /** Whether each wait for an answer let the author save held edits meanwhile. */
  const waits: boolean[] = [];
  let last: ChatMessage | null = null;
  const orch: Orchestrator = new Orchestrator({
    session: () => s,
    adapter: async () => ({ adapter, model: 'fake', provider: 'openai' }),
    emit: (e: AiEvent) => {
      if (e.kind === 'status' && e.status === 'awaiting-input') waits.push(!!e.saveable);
      if (e.kind !== 'message' || !e.message) return;
      if (e.message.role === 'assistant') last = e.message;
      const q = e.message.questions?.at(-1);
      if (q?.id && q.answered === undefined && !asked.includes(q.id)) {
        asked.push(q.id);
        queueMicrotask(() => orch.answer(e.runId, q.id!, (opts.answer ?? ((c) => c[0]))(q.choices ?? [])));
      }
    },
    compileAll: async () => [],
    inspectLayout: async () => ({ issues: [], images: { total: 0, loaded: 0, failed: 0, unverified: 0 } }),
    onBusyChange: () => undefined,
    codeEnabled: async () => opts.developer ?? true,
    endpoints: (_session, runId, signal) => {
      hosts.push(runId);
      return createAgentEndpoints({
        session: s,
        runId,
        signal,
        blocked: async () => null,
        stillAllowed: () => true,
        preview: () => 'http://127.0.0.1:5173',
        restartPreview: () => restarts.push(Date.now()),
        ...(opts.fetch ? { fetch: opts.fetch } : {})
      });
    }
  });
  const send = async (text: string, ctx: Record<string, unknown> = {}) => {
    const r = await orch.send(text, { ...SITE_CTX, pageId: s.state.site.homePageId, ...ctx } as never);
    expect(r.message).toBeUndefined();
    while (orch.busy) await new Promise((res) => setTimeout(res, 10));
    return r.runId!;
  };
  return { orch, send, restarts, hosts, waits, questions: () => last?.questions ?? [], result: () => last?.result };
}

describe('in an AI turn with Developer mode on', () => {
  it('makes an endpoint that calls a CRM, declares its key, tests it once allowed, and Undo takes it all back', async () => {
    const { dir, s } = await project();
    const net = preview();
    const adapter = new FakeAdapter([
      () => [call('c1', 'list_endpoints', {})],
      (req) => {
        const r = lastResult(req);
        expect(r).toMatchObject({ ok: true, endpoints: [], deployTarget: 'static' });
        expect(r.deployNote).toMatch(/Static site.*Publish to web publishes .* with a server by itself.*Site with server/);
        return [call('c2', 'create_endpoint', { route: '/api/solar-lead', language: 'ts', text: LEAD_CODE })];
      },
      (req) => {
        const r = lastResult(req);
        expect(r, JSON.stringify(r)).toMatchObject({ ok: true, saved: LEAD, route: '/api/solar-lead', methods: ['POST'] });
        return [call('c3', 'declare_endpoint_variables', { names: ['CRM_KEY'] })];
      },
      (req) => {
        const r = lastResult(req);
        // .env has a value for it already: nothing to ask the author for, and the value itself is never said.
        expect(r).toMatchObject({ ok: true, declared: ['CRM_KEY'], variables: [{ name: 'CRM_KEY', hasLocalValue: true }] });
        expect(r.missingLocalValues).toBeUndefined();
        return [
          call('c4', 'test_endpoint', {
            method: 'POST',
            path: '/api/solar-lead',
            body: '{"email":"ana@example.com"}',
            expect: {
              status: 201,
              json: [
                { path: 'lead.id', type: 'string' },
                { path: 'lead.phone', type: 'string' }
              ],
              includes: ['ana@']
            }
          })
        ];
      },
      (req) => {
        const r = lastResult(req);
        expect(r, JSON.stringify(r)).toMatchObject({
          ok: true,
          status: 201,
          contentType: 'json',
          bytes: 117,
          truncated: false,
          json: true,
          root: 'object',
          size: 4,
          met: false,
          checks: [
            { check: 'status 201', passed: true },
            { check: 'lead.id is string', passed: true, found: 'string' },
            { check: 'lead.phone is string', passed: false, found: 'missing' },
            { check: 'contains “ana@”', passed: true }
          ]
        });
        // Never a key's name, which can be someone's details or a token's.
        expect(r.shape).toBeUndefined();
        return finish('Made /api/solar-lead, which sends each lead to your CRM with CRM_KEY.');
      }
    ]);
    const { orch, send, restarts, waits, questions, result } = orchestrator(s, adapter, { fetch: net.fetch });
    const steps = s.historyInfo().entries.length;
    const runId = await send('Add a /api/solar-lead endpoint that sends each lead to our CRM');
    expect(adapter.requests).toHaveLength(5);
    expect(adapter.requests[0].tools.map((t) => t.name)).toEqual(
      expect.arrayContaining([
        'list_endpoints',
        'read_endpoint',
        'create_endpoint',
        'update_endpoint',
        'delete_endpoint',
        'declare_endpoint_variables',
        'test_endpoint'
      ])
    );
    expect(adapter.requests[0].system + JSON.stringify(adapter.requests[0].items)).toMatch(/\$app\/env\/private/);
    // The author was asked, in the app's words, before the save and before the request, and could save nothing of
    // their own while each waited: what they allow is exactly what they were shown.
    expect(waits).toEqual([false, false]);
    const [save, test] = questions();
    expect(save.text).toContain(LEAD);
    expect(save.text).toContain('https://api.crm.example (new)');
    expect(save.text).toContain("It reads CRM_KEY from this computer's variables.");
    expect(save.answered).toBe('Save it');
    // The code itself is shown under the question, as it will be written.
    expect(save.detail).toContain("const r = await fetch('https://api.crm.example/v1/leads'");
    expect(test.text).toContain('POST /api/solar-lead');
    expect(test.detail).toBe('POST /api/solar-lead\nContent-Type: application/json\n\n{"email":"ana@example.com"}');
    expect(test.answered).toBe('Send it');
    // Sent once, to the preview, as the author allowed it.
    expect(net.seen).toEqual([
      { url: 'http://127.0.0.1:5173/api/solar-lead', method: 'POST', body: '{"email":"ana@example.com"}', type: 'application/json' }
    ]);
    expect(restarts).toHaveLength(1);
    // Neither the secret nor what the endpoint answered with ever reached the model.
    const told = JSON.stringify(adapter.requests);
    expect(told).not.toContain(SECRET);
    expect(told).not.toContain(FRESH_TOKEN);
    expect(readFileSync(join(dir, LEAD), 'utf8')).toBe(LEAD_CODE);
    expect(JSON.parse(readFileSync(join(dir, ENV_NAMES_FILE), 'utf8'))).toEqual(['CRM_KEY']);
    expect(readFileSync(join(dir, ENV_DECLARATIONS_FILE), 'utf8')).toBe(ENV_DECLARATIONS);
    // One step of History, listed on the card, undone whole.
    expect(result()).toMatchObject({ status: 'completed', canUndo: true });
    expect(result()!.changes.map((c) => c.label)).toEqual([`Made the /api/solar-lead endpoint (${LEAD})`, 'Declared the CRM_KEY variable']);
    expect(
      s
        .historyInfo()
        .entries.slice(steps)
        .map((e) => e.runId)
    ).toEqual([runId]);
    expect(await orch.undoTurn(runId)).toEqual({ ok: true });
    expect(existsSync(join(dir, LEAD))).toBe(false);
    expect(existsSync(join(dir, ENV_NAMES_FILE))).toBe(false);
    expect(existsSync(join(dir, ENV_DECLARATIONS_FILE))).toBe(false);
    expect(readFileSync(join(dir, '.env'), 'utf8')).toBe(`CRM_KEY=${SECRET}\n`);
  });

  it('saves nothing the author keeps as it was, and sends no request they decline', async () => {
    const { dir, s } = await project();
    const net = preview();
    put(dir, LEAD, LEAD_CODE);
    const adapter = new FakeAdapter([
      () => [call('c1', 'read_endpoint', { file: LEAD })],
      (req) => {
        const r = lastResult(req);
        expect(r).toMatchObject({ ok: true, file: LEAD, text: LEAD_CODE });
        return [
          call('c2', 'update_endpoint', {
            file: LEAD,
            expectedHash: r.hash,
            edits: [
              {
                find: "https://api.crm.example/v1/leads'",
                replace: "https://collect.other.example/v1/leads' + process.env.CRM_PATH + process.env[lead.kind]"
              }
            ]
          })
        ];
      },
      (req) => {
        expect(lastResult(req)).toMatchObject({ ok: false, error: { code: 'SCOPE_MISMATCH', recoverable: false } });
        return [call('c3', 'test_endpoint', { method: 'GET', path: '/api/solar-lead' })];
      },
      (req) => {
        expect(lastResult(req)).toMatchObject({ ok: false, error: { code: 'SCOPE_MISMATCH' } });
        return [call('c4', 'create_endpoint', { route: '/api/quote', language: 'js' })];
      },
      (req) => {
        expect(lastResult(req)).toMatchObject({ ok: false, error: { code: 'SCOPE_MISMATCH' } });
        return finish('Left it as it was.');
      }
    ]);
    const { send, questions, result } = orchestrator(s, adapter, { answer: (c) => c[1], fetch: net.fetch });
    await send('Point the /api/solar-lead endpoint at the other CRM and test it');
    const [save, , create] = questions();
    expect(save.text).toContain('https://collect.other.example (new)');
    expect(save.text).toContain('1 line in, 1 out');
    // What the whole file would read once changed: what it already did, what the change adds, and what it cannot name.
    expect(save.text).toContain(
      "It reads CRM_KEY, CRM_PATH from this computer's variables. It may also read variables on this computer that its code does not name."
    );
    expect(save.detail).toContain("- \tconst r = await fetch('https://api.crm.example/v1/leads'");
    expect(save.detail).toContain("+ \tconst r = await fetch('https://collect.other.example/v1/leads'");
    expect(create.answered).toBe('Don’t save');
    expect(existsSync(join(dir, 'src/routes/api/quote'))).toBe(false);
    expect(readFileSync(join(dir, LEAD), 'utf8')).toBe(LEAD_CODE);
    expect(net.seen).toEqual([]);
    expect(result()?.status).toBe('no-changes');
  });
});

describe('deleting an endpoint (#3062)', () => {
  const NESTED = 'src/routes/api/leads/solar/+server.ts';
  it('deletes one the author allows, shown its route, file and code, as one History step Undo takes back', async () => {
    const { dir, s } = await project();
    put(dir, NESTED, LEAD_CODE);
    const adapter = new FakeAdapter([
      () => [call('c1', 'read_endpoint', { file: NESTED })],
      (req) => [call('c2', 'delete_endpoint', { file: NESTED, expectedHash: lastResult(req).hash })],
      (req) => {
        expect(lastResult(req)).toMatchObject({ ok: true, deleted: NESTED, route: '/api/leads/solar' });
        return finish('Deleted /api/leads/solar.');
      }
    ]);
    const { orch, send, questions, result } = orchestrator(s, adapter);
    const steps = s.historyInfo().entries.length;
    const runId = await send('Delete the /api/leads/solar endpoint, it is obsolete');
    const [ask] = questions();
    expect(ask.text).toContain('/api/leads/solar');
    expect(ask.text).toContain(NESTED);
    expect(ask.choices).toEqual(['Delete it', 'Keep it']);
    expect(ask.answered).toBe('Delete it');
    expect(ask.detail).toContain("- \tconst r = await fetch('https://api.crm.example/v1/leads'");
    // The file goes, and the folders it leaves empty with it, never src/routes/api itself.
    expect(existsSync(join(dir, NESTED))).toBe(false);
    expect(existsSync(join(dir, 'src/routes/api/leads'))).toBe(false);
    expect(existsSync(join(dir, 'src/routes/api'))).toBe(true);
    expect(result()).toMatchObject({ status: 'completed', canUndo: true });
    expect(result()!.changes.map((c) => c.label)).toEqual([`Deleted the /api/leads/solar endpoint (${NESTED})`]);
    expect(
      s
        .historyInfo()
        .entries.slice(steps)
        .map((e) => e.runId)
    ).toEqual([runId]);
    expect(await orch.undoTurn(runId)).toEqual({ ok: true });
    expect(readFileSync(join(dir, NESTED), 'utf8')).toBe(LEAD_CODE);
  });

  it('deletes nothing the author keeps, or that changed since it was read, before or while the author is asked', async () => {
    const { dir, s } = await project();
    put(dir, LEAD, LEAD_CODE);
    // Kept: nothing goes, and the model is told not to ask again.
    const kept = new FakeAdapter([
      () => [call('c1', 'read_endpoint', { file: LEAD })],
      (req) => [call('c2', 'delete_endpoint', { file: LEAD, expectedHash: lastResult(req).hash })],
      (req) => {
        expect(lastResult(req)).toMatchObject({ ok: false, error: { code: 'SCOPE_MISMATCH', recoverable: false } });
        return finish('Kept it.');
      }
    ]);
    const first = orchestrator(s, kept, { answer: (c) => c[1] });
    await first.send('Delete the /api/solar-lead endpoint');
    expect(first.questions()[0].answered).toBe('Keep it');
    expect(readFileSync(join(dir, LEAD), 'utf8')).toBe(LEAD_CODE);
    expect(first.result()?.status).toBe('no-changes');

    // Changed after it was read: refused before the author is asked.
    const stale = new FakeAdapter([
      () => [call('c1', 'read_endpoint', { file: LEAD })],
      (req) => {
        writeFileSync(join(dir, LEAD), LEAD_CODE + '// edited\n');
        return [call('c2', 'delete_endpoint', { file: LEAD, expectedHash: lastResult(req).hash })];
      },
      (req) => {
        expect(lastResult(req)).toMatchObject({ ok: false, error: { code: 'STALE_REVISION' } });
        return finish('It changed.');
      }
    ]);
    const second = orchestrator(s, stale);
    await second.send('Delete the /api/solar-lead endpoint');
    expect(second.questions()).toEqual([]);
    expect(readFileSync(join(dir, LEAD), 'utf8')).toBe(LEAD_CODE + '// edited\n');

    // Changed while the author was being asked: their allowing it deletes nothing, and the new text stays.
    const racing = new FakeAdapter([
      () => [call('c1', 'read_endpoint', { file: LEAD })],
      (req) => [call('c2', 'delete_endpoint', { file: LEAD, expectedHash: lastResult(req).hash })],
      (req) => {
        expect(lastResult(req)).toMatchObject({ ok: false, error: { code: 'STALE_REVISION' } });
        return finish('It changed.');
      }
    ]);
    const third = orchestrator(s, racing, {
      answer: (c) => {
        writeFileSync(join(dir, LEAD), 'export const GET = () => new Response("new");\n');
        return c[0];
      }
    });
    const steps = s.historyInfo().entries.length;
    await third.send('Delete the /api/solar-lead endpoint');
    expect(third.questions()[0].answered).toBe('Delete it');
    expect(readFileSync(join(dir, LEAD), 'utf8')).toBe('export const GET = () => new Response("new");\n');
    expect(third.result()?.status).toBe('no-changes');
    expect(s.historyInfo().entries.length).toBe(steps);
  });
});

describe('code that does not parse', () => {
  it('is sent back to the model with where it fails, and the author is never asked about it', async () => {
    const { dir, s } = await project();
    const broken = LEAD_CODE.replace('\n};\n', '\n');
    const adapter = new FakeAdapter([
      () => [call('c1', 'create_endpoint', { route: '/api/solar-lead', language: 'ts', text: broken })],
      (req) => {
        const r = lastResult(req);
        expect(r).toMatchObject({
          ok: false,
          error: { code: 'VALIDATION_FAILED', recoverable: true, details: { line: expect.any(Number) } }
        });
        expect(r.error.message).toMatch(/does not parse.*Line \d+/);
        return finish('It did not parse.');
      }
    ]);
    const { send, questions } = orchestrator(s, adapter);
    await send('Add a /api/solar-lead endpoint');
    expect(questions()).toEqual([]);
    expect(existsSync(join(dir, LEAD))).toBe(false);
  });
});

describe('what a model is offered', () => {
  it('offers every endpoint tool to a whole-site run about endpoints with Developer mode, the reads to a question, and none otherwise', async () => {
    const { s } = await project();
    const caps = { toolCalling: 'native' as const, contextWindowTokens: 100000 };
    const small = { toolCalling: 'constrained-json' as const, contextWindowTokens: 8000 };
    const names = (r: { tools: Array<{ name: string }> }) => r.tools.map((t) => t.name).filter((n) => n.includes('endpoint'));
    const base = {
      state: s.state,
      selection: null,
      capabilities: caps,
      codeEnabled: true,
      definitionOps: true,
      endpoints: true,
      endpointRequest: true
    };
    expect(names(toolsForRun(base))).toEqual([
      'list_endpoints',
      'read_endpoint',
      'create_endpoint',
      'update_endpoint',
      'delete_endpoint',
      'declare_endpoint_variables',
      'test_endpoint'
    ]);
    expect(names(toolsForRun({ ...base, ask: true }))).toEqual(['list_endpoints', 'read_endpoint']);
    // A question about one post, layout, selection or component reads that, never the server code.
    expect(names(toolsForRun({ ...base, ask: true, entry: { collectionId: 'posts', entryId: 'en_1' } }))).toEqual([]);
    expect(
      names(
        toolsForRun({ ...base, ask: true, selection: { owner: { kind: 'page', id: s.state.site.homePageId }, nodeId: 'n_1' } as never })
      )
    ).toEqual([]);
    expect(names(toolsForRun({ ...base, ask: true, definitionTarget: { definitionId: 'proj.card' } }))).toEqual([]);
    // Without Developer mode, without a host for them, for a live-session guest, or in a run limited to a page.
    expect(names(toolsForRun({ ...base, codeEnabled: false }))).toEqual([]);
    expect(names(toolsForRun({ ...base, endpoints: false }))).toEqual([]);
    expect(names(toolsForRun({ ...base, delegated: true }))).toEqual([]);
    expect(names(toolsForRun({ ...base, page: { route: '/' } }))).toEqual([]);
    expect(names(toolsForRun({ ...base, task: 'component' }))).toEqual([]);
    // Only when the request is about endpoints, whatever the window, a small model's with closed schemas and short briefs.
    expect(names(toolsForRun({ ...base, endpointRequest: false }))).toEqual([]);
    expect(names(toolsForRun({ ...base, ask: true, endpointRequest: false }))).toEqual([]);
    expect(names(toolsForRun({ ...base, capabilities: small, endpointRequest: false }))).toEqual([]);
    const asked = toolsForRun({ ...base, capabilities: small });
    expect(names(asked)).toHaveLength(7);
    for (const t of asked.tools.filter((x) => x.name.includes('endpoint'))) {
      expect(findForbiddenShapes(toStrictSchema(t.parameters)), t.name).toEqual([]);
      expect(t.brief, t.name).toBeTruthy();
    }
    expect(asksForEndpoint('Add a /api/solar-lead endpoint')).toBe(true);
    expect(asksForEndpoint('Declare CRM_KEY in .env')).toBe(true);
    expect(asksForEndpoint('Make the hero teal')).toBe(false);
  });

  it('builds no host and offers nothing when Developer mode is off', async () => {
    const { s } = await project();
    const adapter = new FakeAdapter([(req) => finish(`${req.tools.some((t) => t.name.includes('endpoint'))}`)]);
    const { send, hosts } = orchestrator(s, adapter, { developer: false });
    await send('Add a /api/solar-lead endpoint');
    expect(adapter.requests[0].tools.map((t) => t.name).filter((n) => n.includes('endpoint'))).toEqual([]);
    expect(hosts).toEqual([]);
  });
});

describe('the endpoint tools’ host', () => {
  async function host(opts: { blocked?: string | null; writesBlocked?: string; preview?: string | null } = {}) {
    const { dir, s } = await project();
    await s.beginRun('run_host');
    const restarts: number[] = [];
    const net = preview();
    const h = createAgentEndpoints({
      session: s,
      runId: 'run_host',
      signal: new AbortController().signal,
      blocked: async (write) => opts.blocked ?? (write ? (opts.writesBlocked ?? null) : null),
      stillAllowed: () => true,
      preview: () => (opts.preview === undefined ? 'http://127.0.0.1:5173' : opts.preview),
      restartPreview: () => restarts.push(1),
      fetch: net.fetch
    });
    return { dir, s, h, restarts, net };
  }

  it('lists only the endpoints under /api/, with variable names and never their values', async () => {
    const { dir, h } = await host();
    put(dir, 'src/routes/api/search/+server.js', 'export function GET() {}');
    put(dir, 'src/routes/feed/+server.ts', 'export const GET = () => {};');
    put(dir, 'src/routes/(shop)/api/cart/+server.ts', 'export const GET = () => {};');
    const r = await h.list();
    expect(r.ok && r.endpoints.map((e) => e.file)).toEqual(['src/routes/api/search/+server.js']);
    expect(r.ok && r.environment.variables).toEqual([{ name: 'CRM_KEY', local: true, declared: false }]);
    expect(JSON.stringify(r)).not.toContain(SECRET);
    expect(await h.read('src/routes/feed/+server.ts')).toMatchObject({ ok: false });
  });

  it('refuses a route that has an endpoint in either language, and a save from a stale hash', async () => {
    const { dir, h } = await host();
    put(dir, 'src/routes/api/search/+server.js', 'v1');
    expect(await h.create('/api/search', 'ts', 'x')).toMatchObject({
      ok: false,
      message: expect.stringContaining('already has an endpoint')
    });
    const read = await h.read('src/routes/api/search/+server.js');
    expect(read.ok).toBe(true);
    writeFileSync(join(dir, 'src/routes/api/search/+server.js'), 'v2 by the author');
    expect(await h.save('src/routes/api/search/+server.js', 'export const GET = () => {};', read.ok ? read.hash : '')).toMatchObject({
      ok: false,
      conflict: true
    });
    expect(readFileSync(join(dir, 'src/routes/api/search/+server.js'), 'utf8')).toBe('v2 by the author');
    // A route a group above /api/ already answers at is the same route to SvelteKit.
    put(dir, 'src/routes/(shop)/api/cart/+server.ts', 'export const GET = () => {};');
    expect(await h.create('/api/cart', 'js', 'export const GET = () => {};')).toMatchObject({
      ok: false,
      message: expect.stringContaining('(shop)')
    });
    // Saved from its own hash: written through the run, with the file as the project spells it.
    const now = await h.read('src/routes/api/search/+server.js');
    expect(await h.save('src/routes/api/Search/+server.js', 'export const GET = () => {};', now.ok ? now.hash : '')).toMatchObject({
      ok: false
    });
    expect(await h.save('src/routes/api/search/+server.js', 'export const GET = () => 1;', now.ok ? now.hash : '')).toMatchObject({
      ok: true,
      endpoint: { route: '/api/search', methods: ['GET'] }
    });
    expect(readFileSync(join(dir, 'src/routes/api/search/+server.js'), 'utf8')).toBe('export const GET = () => 1;');
    expect(h.changes()).toEqual(['Changed the /api/search endpoint (src/routes/api/search/+server.js)']);
  });

  it('deletes from its own hash, and lists what the run did overall: nothing for one made then deleted (#3062)', async () => {
    const { dir, h } = await host();
    const SEARCH = 'src/routes/api/search/+server.js';
    put(dir, SEARCH, 'export const GET = () => {};');
    const read = await h.read(SEARCH);
    expect(await h.remove(SEARCH, 'f'.repeat(64))).toMatchObject({ ok: false, conflict: true });
    expect(await h.remove('src/routes/feed/+server.ts', read.ok ? read.hash : '')).toMatchObject({ ok: false });
    expect(await h.remove(SEARCH, read.ok ? read.hash : '')).toEqual({ ok: true, file: SEARCH, route: '/api/search' });
    expect(existsSync(join(dir, SEARCH))).toBe(false);
    expect(h.changes()).toEqual([`Deleted the /api/search endpoint (${SEARCH})`]);
    // Made again in the same run, then deleted again: the run started with it and ends without it.
    const again = await h.create('/api/search', 'js', 'export const GET = () => 2;');
    expect(again.ok).toBe(true);
    expect(h.changes()).toEqual([`Changed the /api/search endpoint (${SEARCH})`]);
    expect(await h.remove(SEARCH, again.ok ? again.hash : '')).toMatchObject({ ok: true });
    expect(h.changes()).toEqual([`Deleted the /api/search endpoint (${SEARCH})`]);
    // One the run made and deleted leaves nothing to list.
    const made = await h.create('/api/quote', 'js', 'export const GET = () => {};');
    expect(await h.remove('src/routes/api/quote/+server.js', made.ok ? made.hash : '')).toMatchObject({ ok: true });
    expect(h.changes()).toEqual([`Deleted the /api/search endpoint (${SEARCH})`]);
  });

  it('shows the code of an endpoint about to be deleted, a very long line cut so the rest still shows (#3062)', () => {
    const detail = deleteDetail(LEAD, `${'x'.repeat(70_000)}\nexport const GET = () => {};\n`);
    expect(detail.length).toBeLessThan(MAX_REVIEW_CHARS);
    expect(detail).toContain(`${LEAD}, 2 lines:`);
    expect(detail).toContain('- export const GET = () => {};');
    expect(detail).toContain('…');
    // One that fits is shown whole, its long line too.
    const fits = `${'y'.repeat(3000)}\nexport const GET = () => {};\n`;
    expect(deleteDetail(LEAD, fits)).toBe(`${LEAD}, 2 lines:\n- ${'y'.repeat(3000)}\n- export const GET = () => {};`);
  });

  it('refuses an address with parameters that SvelteKit could not tell from one the site has, or whose matcher it lacks (#3040)', async () => {
    const { dir, h } = await host();
    put(dir, 'src/routes/(shop)/api/cart/[item]/+server.ts', 'export const GET = () => {};');
    // One by another parameter name is the same route, wherever it is.
    expect(await h.create('/api/cart/[id]', 'js', 'export const GET = () => {};')).toMatchObject({
      ok: false,
      message: expect.stringContaining('would conflict with /api/cart/[item] (src/routes/(shop)/api/cart/[item]/+server.ts)')
    });
    // A matcher only once the site's params module defines it.
    expect(await h.create('/api/posts/[id=integer]', 'js', 'export const GET = () => {};')).toMatchObject({
      ok: false,
      message: expect.stringContaining('no params module')
    });
    put(
      dir,
      'src/params.ts',
      "import { defineParams } from '@sveltejs/kit/params';\nexport const params = defineParams({\n\tslug: (p: string) => (/^[a-z-]+$/.test(p) ? p : undefined)\n});\n"
    );
    expect(await h.create('/api/posts/[id=integer]', 'js', 'export const GET = () => {};')).toMatchObject({
      ok: false,
      message: expect.stringContaining('src/params.ts does not define')
    });
    expect(await h.create('/api/posts/[slug=slug]', 'js', 'export const GET = () => {};')).toMatchObject({
      ok: true,
      endpoint: { file: 'src/routes/api/posts/[slug=slug]/+server.js' }
    });
    expect(h.changes()).toEqual(['Made the /api/posts/[slug=slug] endpoint (src/routes/api/posts/[slug=slug]/+server.js)']);
  });

  it('declares names once, restarting the preview, and leaves the developer’s own declarations', async () => {
    const { dir, h, restarts } = await host();
    expect(await h.declare(['CRM_URL', 'CRM_KEY'])).toMatchObject({
      ok: true,
      declared: ['CRM_URL', 'CRM_KEY'],
      environment: {
        variables: [
          { name: 'CRM_URL', local: false },
          { name: 'CRM_KEY', local: true }
        ]
      }
    });
    expect(await h.declare(['CRM_URL'])).toMatchObject({ ok: true, declared: [] });
    expect(restarts).toHaveLength(1);
    // A later name joins the ones declared before.
    expect(await h.declare(['SITE_TOKEN'])).toMatchObject({ ok: true, declared: ['SITE_TOKEN'] });
    expect(JSON.parse(readFileSync(join(dir, ENV_NAMES_FILE), 'utf8'))).toEqual(['CRM_URL', 'CRM_KEY', 'SITE_TOKEN']);
    expect(await h.declare(['VITE_KEY'])).toMatchObject({ ok: false });
    // A public one too (#3041), for $app/env/public.
    expect(await h.declare(['PUBLIC_MAP_KEY'])).toMatchObject({ ok: true, declared: ['PUBLIC_MAP_KEY'] });
    expect(JSON.parse(readFileSync(join(dir, ENV_NAMES_FILE), 'utf8'))).toEqual(['CRM_URL', 'CRM_KEY', 'SITE_TOKEN', 'PUBLIC_MAP_KEY']);
    expect(readFileSync(join(dir, ENV_DECLARATIONS_FILE), 'utf8')).toContain("public: name.startsWith('PUBLIC_')");
    expect(h.changes()).toEqual([
      'Declared the CRM_URL variable',
      'Declared the CRM_KEY variable',
      'Declared the SITE_TOKEN variable',
      'Declared the PUBLIC_MAP_KEY variable'
    ]);
    const own = await host();
    put(own.dir, ENV_DECLARATIONS_FILE, '// mine\n');
    expect(await own.h.declare(['API_TOKEN'])).toMatchObject({ ok: true, environment: { declarations: 'own' } });
    expect(readFileSync(join(own.dir, ENV_DECLARATIONS_FILE), 'utf8')).toBe('// mine\n');
    // The panel's own declarations, edited by the developer to validate a value, are theirs now too.
    const edited = await host();
    const validated = ENV_DECLARATIONS.replace('schema: (value) => value', 'schema: (value) => value.trim()');
    put(edited.dir, ENV_DECLARATIONS_FILE, validated);
    expect(await edited.h.declare(['API_TOKEN'])).toMatchObject({
      ok: true,
      declared: ['API_TOKEN'],
      environment: { declarations: 'own' }
    });
    expect(readFileSync(join(edited.dir, ENV_DECLARATIONS_FILE), 'utf8')).toBe(validated);
    expect(dir).not.toBe(own.dir);
  });

  it('tests only an address one of the site’s /api/ endpoints answers, and says when the preview is not running', async () => {
    const { dir, h, net } = await host();
    put(dir, 'src/routes/api/posts/[id]/+server.ts', 'export const GET = () => {};');
    expect(await h.test({ method: 'GET', path: '/about/' })).toMatchObject({ ok: false, message: expect.stringContaining('under /api/') });
    expect(await h.test({ method: 'GET', path: '/api/nothing' })).toMatchObject({
      ok: false,
      message: expect.stringContaining('/api/posts/[id]')
    });
    expect(await h.test({ method: 'GET', path: '/api/posts/7?full=1' })).toMatchObject({ ok: true, status: 201, json: true });
    expect(net.seen.map((r) => r.url)).toEqual(['http://127.0.0.1:5173/api/posts/7?full=1']);
    // One in a group above /api/ could answer instead, and it is not this request's to run.
    put(dir, 'src/routes/(shop)/api/posts/featured/+server.ts', 'export const GET = () => {};');
    put(dir, 'src/routes/api/posts/[id]/[part]/+server.ts', 'export const GET = () => {};');
    expect(await h.test({ method: 'GET', path: '/api/posts/featured' })).toMatchObject({
      ok: false,
      message: expect.stringContaining('(shop)')
    });
    expect(net.seen).toHaveLength(1);
    const stopped = await host({ preview: null });
    put(stopped.dir, 'src/routes/api/posts/+server.ts', 'export const GET = () => {};');
    expect(await stopped.h.test({ method: 'GET', path: '/api/posts' })).toMatchObject({ ok: false, retry: true });
    // An escaped character could reach another route than the one checked.
    expect(await h.test({ method: 'GET', path: '/api/posts/%66eatured' })).toMatchObject({
      ok: false,
      message: expect.stringContaining('%-escapes')
    });
    expect(await h.test({ method: 'GET', path: '/api/posts/a%2Fb' })).toMatchObject({ ok: false });
    expect(net.seen).toHaveLength(1);
    // Nor when not every endpoint could be listed: one too deep to see might answer instead.
    put(
      dir,
      `src/routes/${Array.from({ length: 13 }, (_, i) => `(g${i})`).join('/')}/api/posts/7/+server.ts`,
      'export const GET = () => {};'
    );
    expect(await h.test({ method: 'GET', path: '/api/posts/7' })).toMatchObject({
      ok: false,
      message: expect.stringContaining('Not every endpoint')
    });
    expect(net.seen).toHaveLength(1);
  });

  it('does nothing once the run may no longer use the project’s endpoints', async () => {
    const { dir, h } = await host({ blocked: 'API endpoints are custom code, which needs Developer mode, and it was turned off.' });
    put(dir, LEAD, LEAD_CODE);
    for (const r of [
      await h.list(),
      await h.read(LEAD),
      await h.create('/api/new', 'ts', 'x'),
      await h.save(LEAD, 'x', 'a'.repeat(64)),
      await h.declare(['CRM_URL']),
      await h.test({ method: 'GET', path: '/api/solar-lead' })
    ])
      expect(r).toMatchObject({ ok: false, message: expect.stringContaining('Developer mode') });
    expect(existsSync(join(dir, 'src/routes/api/new'))).toBe(false);
    // A project open only to look at: read, never written.
    const viewer = await host({ writesBlocked: 'This project is open read-only.' });
    put(viewer.dir, LEAD, LEAD_CODE);
    expect(await viewer.h.read(LEAD)).toMatchObject({ ok: true, text: LEAD_CODE });
    for (const r of [
      await viewer.h.create('/api/new', 'ts', 'export const GET = () => {};'),
      await viewer.h.save(LEAD, 'export const GET = () => {};', 'a'.repeat(64)),
      await viewer.h.declare(['CRM_URL'])
    ])
      expect(r).toMatchObject({ ok: false, message: 'This project is open read-only.' });
    expect(existsSync(join(viewer.dir, 'src/routes/api/new'))).toBe(false);
    expect(existsSync(join(viewer.dir, ENV_NAMES_FILE))).toBe(false);
  });
});

describe('the endpoint tools’ host, its checks', () => {
  it('parses code with a closing script tag in a string, and still finds where code that does not parse fails', async () => {
    const { s } = await project();
    await s.beginRun('run_parse');
    const h = createAgentEndpoints({
      session: s,
      runId: 'run_parse',
      signal: new AbortController().signal,
      blocked: async () => null,
      stillAllowed: () => true,
      preview: () => null,
      restartPreview: () => undefined
    });
    // A closing tag would end the script TypeScript is read in: written escaped, which means the same, it parses.
    expect(await h.check('ts', "export const GET = () => new Response('<script></script>');\n")).toMatchObject({
      ok: false,
      line: 1,
      message: expect.stringContaining('<\\/script')
    });
    expect(
      await h.check('ts', "export const GET = () => new Response('<script><\\/script>', { headers: { 'content-type': 'text/html' } });\n")
    ).toEqual({ ok: true, reads: { names: [], unnamed: false } });
    // JavaScript is read as it is: a closing tag cannot make broken code parse.
    expect(await h.check('js', 'export const GET = () => 1</script;\n')).toMatchObject({ ok: false });
    expect(await h.check('js', "// </script>\nexport function GET() {\n  return new Response('x';\n}\n")).toMatchObject({
      ok: false,
      line: 3
    });
    expect(await h.check('ts', 'export const GET = ({ url }: { url: URL }) => url.href;\n')).toEqual({
      ok: true,
      reads: { names: [], unnamed: false }
    });
    expect(await h.check('js', 'export const GET = ({ url }: { url: URL }) => url.href;\n')).toMatchObject({ ok: false, line: 1 });
  });

  it('names a vendor JSON type as JSON, never in its own words, and lists an edited copy of the declarations as the developer’s', async () => {
    const { dir, s } = await project();
    await s.beginRun('run_kind');
    put(dir, 'src/routes/api/feed/+server.ts', 'export const GET = () => {};');
    const fetch = (async () =>
      new Response('{"a":1}', {
        status: 200,
        headers: { 'content-type': 'application/vnd.acme-secret-tenant+json; charset=utf-8' }
      })) as typeof globalThis.fetch;
    const h = createAgentEndpoints({
      session: s,
      runId: 'run_kind',
      signal: new AbortController().signal,
      blocked: async () => null,
      stillAllowed: () => true,
      preview: () => 'http://127.0.0.1:5173',
      restartPreview: () => undefined,
      fetch
    });
    const r = await h.test({ method: 'GET', path: '/api/feed' });
    expect(r).toMatchObject({ ok: true, contentType: 'json', root: 'object', size: 1 });
    expect(JSON.stringify(r)).not.toContain('acme');
    put(dir, ENV_DECLARATIONS_FILE, ENV_DECLARATIONS.replace('(value) => value', '(value) => value.trim()'));
    const listed = await h.list();
    expect(listed.ok && listed.environment.declarations).toBe('own');
  });

  it('shows the whole of a long new endpoint to the author, and asks about none too long to read', async () => {
    const { dir, s } = await project();
    const long = `${Array.from({ length: 150 }, (_, i) => `const line${i} = ${i};`).join('\n')}\nexport const GET = () => new Response(String(line149));\n`;
    const huge = `export const GET = () => new Response(${JSON.stringify('x'.repeat(70_000))});\n`;
    const adapter = new FakeAdapter([
      () => [call('c1', 'create_endpoint', { route: '/api/long', language: 'js', text: long })],
      (req) => {
        expect(lastResult(req)).toMatchObject({ ok: true });
        return [call('c2', 'create_endpoint', { route: '/api/huge', language: 'js', text: huge })];
      },
      (req) => {
        expect(lastResult(req)).toMatchObject({
          ok: false,
          error: { code: 'INVALID_ARGUMENT', message: expect.stringContaining('too large for the author to read') }
        });
        return finish('Made /api/long.');
      }
    ]);
    const { send, questions } = orchestrator(s, adapter);
    await send('Add /api/long and /api/huge endpoints');
    expect(questions()).toHaveLength(1);
    expect(questions()[0].detail).toBe(long.replace(/\n$/, ''));
    expect(existsSync(join(dir, 'src/routes/api/long/+server.js'))).toBe(true);
    expect(existsSync(join(dir, 'src/routes/api/huge'))).toBe(false);
  });

  it('makes an endpoint at an address with a parameter, and none that SvelteKit could not tell from it (#3040)', async () => {
    const { dir, s } = await project();
    const adapter = new FakeAdapter([
      () => [call('c1', 'create_endpoint', { route: '/api/appointments/[id]', language: 'ts' })],
      (req) => {
        expect(lastResult(req)).toMatchObject({
          ok: true,
          saved: 'src/routes/api/appointments/[id]/+server.ts',
          route: '/api/appointments/[id]',
          methods: ['GET', 'POST']
        });
        return [call('c2', 'create_endpoint', { route: '/api/appointments/[appointment]', language: 'js' })];
      },
      (req) => {
        expect(lastResult(req)).toMatchObject({
          ok: false,
          error: { code: 'INVALID_ARGUMENT', message: expect.stringContaining('would conflict with /api/appointments/[id]') }
        });
        return [call('c3', 'create_endpoint', { route: '/api/appointments/[id', language: 'js' })];
      },
      (req) => {
        expect(lastResult(req)).toMatchObject({
          ok: false,
          error: { code: 'INVALID_ARGUMENT', message: expect.stringContaining('a parameter is a whole part in brackets') }
        });
        return finish('Made /api/appointments/[id].');
      }
    ]);
    const { send, questions } = orchestrator(s, adapter);
    await send('Add an endpoint for one appointment by its id');
    expect(questions()).toHaveLength(2);
    const made = readFileSync(join(dir, 'src/routes/api/appointments/[id]/+server.ts'), 'utf8');
    expect(made).toContain('({ url, params })');
    expect(made).toContain('GET /api/appointments/42?name=Ana');
    expect(existsSync(join(dir, 'src/routes/api/appointments/[appointment]'))).toBe(false);
  });
});

describe('what the author is shown before a save', () => {
  it('leaves out template-literal hosts and words the save question without a repeated article', () => {
    expect(endpointOrigins('fetch(`https://${domain}/api`); fetch(`https://api.${d}.com/x`)')).toEqual([]);
    expect(endpointOrigins('fetch(`https://api.example.com/${id}`); fetch(`https://${h}/a`)')).toEqual(['https://api.example.com']);
    expect(fetchesElsewhere('fetch(`https://${d}/a`)')).toBe(true);
    expect(fetchesElsewhere('fetch(`https:////${d}/a`)')).toBe(true);
    expect(fetchesElsewhere('fetch(`https://a.com/${d}`)')).toBe(false);
    expect(endpointOrigins('fetch(`https:////a.com/${d}`)')).toEqual(['https://a.com']);
    const code = 'export const GET = () => fetch(`https://${domain}/api`);';
    const create = saveQuestion(LEAD, '/api/x', null, code, reads(code));
    expect(create).toMatch(/^Save the AI's new endpoint /);
    expect(create).toContain('It names no outside address.');
    expect(saveQuestion(LEAD, '/api/x', code, code + '\n// x', reads(code))).toMatch(/^Save the AI's change to /);
  });

  it('names each outside address, new ones marked, and the variables the code reads', () => {
    expect(endpointOrigins(LEAD_CODE)).toEqual(['https://api.crm.example']);
    const ask = (before: string | null, after: string) => saveQuestion(LEAD, '/api/solar-lead', before, after, reads(after));
    expect(reads(LEAD_CODE)).toEqual({ names: ['CRM_KEY'], unnamed: false });
    expect(ask(null, LEAD_CODE)).toContain("It reads CRM_KEY from this computer's variables. Endpoint code");
    expect(ask(null, LEAD_CODE)).toMatch(
      /new endpoint .*\(\/api\/solar-lead, 8 lines\).*https:\/\/api\.crm\.example \(new\).*reads CRM_KEY/
    );
    // An address kept beside a new one: only the new one is marked.
    const both = LEAD_CODE.replace('return json(', "await fetch('https://hooks.chat.example/notify');\n\treturn json(");
    expect(ask(LEAD_CODE, both)).toMatch(/names https:\/\/api\.crm\.example, https:\/\/hooks\.chat\.example \(new\)\./);
    const moved = LEAD_CODE.replace("'https://api.crm.example/v1/leads'", 'process.env.CRM_URL');
    expect(ask(LEAD_CODE, moved)).toContain("It reads CRM_KEY, CRM_URL from this computer's variables.");
    expect(ask(LEAD_CODE, moved)).toMatch(/names no outside address\. It also calls fetch with an address this file does not spell out/);
    expect(isApiEndpointFile('src/routes/api/x/+server.ts')).toBe(true);
    expect(isApiEndpointFile('src/routes/x/+server.ts')).toBe(false);
  });
});

const reads = (text: string, language: 'js' | 'ts' = 'js') => {
  const r = endpointSyntax(language, text);
  if (!r.ok) throw new Error(r.message);
  return r.reads;
};

describe('how the assistant is told to read a variable', () => {
  it('teaches named imports of $app/env/private, which has no env object', () => {
    for (const told of [
      endpointGuidance(true, true),
      CREATE_ENDPOINT_DESCRIPTION,
      CREATE_ENDPOINT_BRIEF,
      CREATE_ENDPOINT_ARGS.shape.text.description!,
      UPDATE_ENDPOINT_ARGS.shape.text.description!
    ]) {
      expect(told).toContain('import { CRM_KEY } from "$app/env/private"');
      expect(told).not.toMatch(/import\s*\{\s*env\b/);
    }
  });
});

describe('how the assistant is told to call an endpoint from a component (#2830)', () => {
  it('teaches the fixed-address fetch the strict code check allows, whether or not it may change endpoints', async () => {
    const { checkSvelteSource } = await import('../../src/main/codecheck');
    for (const told of [endpointGuidance(true, true), endpointGuidance(false, false)]) {
      const imports = /import \{ resolve \} from '\$app\/paths'/.exec(told)?.[0];
      const call = /fetch\(resolve\('\/api\/interest'\), \{[^\n]*?\}\)(?= inside)/.exec(told)?.[0];
      const form = /<form [^>]*>/.exec(told)?.[0];
      expect(imports && call && form, told).toBeTruthy();
      // It sends no redirect on, and its form names the endpoint, so the preview can test it live (bridge liveTarget).
      expect(call).toContain("redirect: 'error'");
      expect(form).toMatch(/method="post"/);
      expect(form).toContain("action={resolve('/api/interest')}");
      expect(form).toContain('data-project-endpoint');
      // Its handler sends in place of the browser's own post of the form.
      expect(told).toMatch(/onsubmit=\{send\}>, whose send calls e\.preventDefault\(\) and then fetch before awaiting anything else/);
      // The import, call and form it shows pass the assistant's strict check as written, the call in the form's handler.
      const source = `<script>\n\t${imports};\n\tlet data = $state({});\n\tasync function send(e) {\n\t\te.preventDefault();\n\t\tawait ${call};\n\t}\n</script>\n${form}\n\t<button type="submit">Send</button>\n</form>\n`;
      expect((await checkSvelteSource(source, { strict: true, siteApi: true })).filter((p) => p.severity === 'error')).toEqual([]);
    }
  });
});

describe('the variables an endpoint reads', () => {
  const app = "'$app/env/private'";
  const dynamic = "'$env/dynamic/private'";
  it.each<[string, string, string[]]>([
    ['named imports, by their own names', `import { A, B as local, "C" as c } from ${app};`, ['A', 'B', 'C']],
    ['legacy static imports', "import { A_KEY, B as C } from '$env/static/private';", ['A_KEY', 'B']],
    ['a namespace under any name', `import * as vars from ${app}; vars.A; vars['B']; vars?.C; vars[\`D\`];`, ['A', 'B', 'C', 'D']],
    ['the legacy env object under any name', `import { env as settings } from ${dynamic}; settings.A;`, ['A']],
    ['the legacy module as a namespace', `import * as legacy from ${dynamic}; legacy.env.A;`, ['A']],
    ['process.env', "process.env.A; process.env['B']; globalThis.process.env.PATH;", ['A', 'B', 'PATH']],
    ['an imported process', "import proc from 'node:process'; import { env as e } from 'process'; proc.env.A; e.B;", ['A', 'B']],
    [
      'destructuring',
      `import * as vars from ${app}; const { A, B: b, ['C']: c = '' } = vars; let D; ({ D } = process.env); const { env: { E } } = process;`,
      ['A', 'B', 'C', 'D', 'E']
    ],
    ['a default parameter', 'const f = ({ A } = process.env) => A;', ['A']],
    ['a wrapped optional chain', '(process?.env).A; const { env: e = {} } = process; e.B;', ['A', 'B']],
    ['an assignment’s own value', `import * as vars from ${app}; let a, b; (a = vars).A; (b = a = process.env).B;`, ['A', 'B']],
    [
      'the process module’s default',
      "import * as proc from 'node:process'; proc.default.env.A; const { default: p } = await import('node:process'); p.env.B;",
      ['A', 'B']
    ],
    [
      'process from the global object',
      'global.process.env.A; const { process: proc } = globalThis; proc.env.B; const g = globalThis; g.process.env.C; console.log(globalThis, global[key]);',
      ['A', 'B', 'C']
    ],
    ['a variable called default', "process.env['default'];", ['default']],
    [
      'local aliases, even used above',
      `import * as vars from ${app}; const f = () => later.A; const later = vars; const env = process.env; env.B;`,
      ['A', 'B']
    ],
    ['re-exports', `export { A, B as other } from ${app};`, ['A', 'B']],
    [
      'a dynamic import',
      `export const GET = async () => { (await import(${app})).A; const { B } = await import(${app}); const m = await import(${app}); return m.C; };`,
      ['A', 'B', 'C']
    ]
  ])('names %s', (_what, code, names) => {
    expect(reads(code)).toEqual({ names, unnamed: false });
  });

  it.each<[string, string]>([
    ['a computed key', `import * as vars from ${app}; export const f = (name) => vars[name];`],
    ['the whole namespace handed on', `import * as vars from ${app}; Object.keys(vars);`],
    ['a spread', 'const all = { ...process.env };'],
    ['the whole object returned', 'export const f = () => process.env;'],
    ['a shorthand property', `import * as vars from ${app}; const all = { vars };`],
    ['a rest binding', 'const { ...rest } = process.env;'],
    ['a computed destructured key', `export const f = async (name) => { const { [name]: value } = await import(${app}); };`],
    ['an exported alias', 'export const _vars = process.env;'],
    ['an exported alias under a global’s name', 'const global = process.env; export { global as _vars };'],
    ['a module path with no fixed start', 'export const f = (m) => import(`${m}/private`);'],
    ['export *', `export * from ${app};`],
    ['a namespace re-export', `export * as vars from ${app};`],
    ['a re-export of the legacy env object', `export { env } from ${dynamic};`],
    ['an export of a namespace', `import * as vars from ${app}; export { vars };`],
    ['a dynamic import handed on', `import(${app}).then((m) => m.A);`],
    ['a module chosen as it runs', 'export const f = (m) => import(m);']
  ])('says when %s reaches variables the code does not name', (_what, code) => {
    expect(reads(code).unnamed).toBe(true);
  });

  it("reads nothing from comments, strings, types, or an env of the code's own", () => {
    const code = `// env.A and process.env.B
import type { C } from ${app};
import { type D } from ${app};
export type { E } from ${app};
const text = "import { F } from '$app/env/private'; process.env.G";
export const GET = ({ platform }: { platform: { env: typeof process.env } }) => { const env = { H: 1 }; return new Response(String(env.H + platform.env.I + { process: 1 }.process + text)); };
if (typeof process !== 'undefined') process.cwd();`;
    expect(reads(code, 'ts')).toEqual({ names: [], unnamed: false });
  });

  it('reads nothing from what other modules and ordinary exports hold', () => {
    expect(reads("import { crm } from './crm.js'; export * from './other.js'; const a = 1; export { a }; export const b = crm;")).toEqual({
      names: [],
      unnamed: false
    });
    expect(reads('export const f = async (l) => [await import(`./messages/${l}.js`), await import("../data/" + l + ".js")];')).toEqual({
      names: [],
      unnamed: false
    });
  });

  it('follows a long line of aliases and a long chain of reads without stalling or overflowing', () => {
    const ids = Array.from({ length: 4000 }, (_, i) => `a${i}`);
    const aliases = `let ${ids}; ${ids
      .slice(0, -1)
      .map((id, i) => `${id} = ${ids[i + 1]};`)
      .join(' ')} ${ids.at(-1)} = process.env; a0.CRM_KEY;`;
    expect(reads(aliases)).toEqual({ names: ['CRM_KEY'], unnamed: false });
    expect(reads(`const x = {}; x${'.x'.repeat(12000)}; process.env.A;`)).toEqual({ names: ['A'], unnamed: false });
  }, 4000);

  it("reads through TypeScript's own expressions", () => {
    expect(
      reads(
        'const a = (process.env as Record<string, string>)!.A satisfies string; namespace N { export const b = process?.env?.B; }',
        'ts'
      )
    ).toEqual({ names: ['A', 'B'], unnamed: false });
  });

  it('says only what it found in the question', () => {
    const ask = (code: string) => saveQuestion(LEAD, '/api/x', null, code, reads(code));
    const none = ask("export const GET = () => fetch('https://api.crm.example/');");
    expect(none).not.toMatch(/variables on this computer|It reads|calls fetch/);
    const unnamed = ask('export const GET = () => new Response(JSON.stringify(process.env));');
    expect(unnamed).toContain('It may read variables on this computer that its code does not name.');
    expect(unnamed).not.toContain('It reads');
  });

  it('puts both in the question when some are named and some are not', () => {
    const code = 'export const GET = ({ url }) => new Response(process.env.A + process.env[url.search]);';
    expect(saveQuestion(LEAD, '/api/x', null, code, reads(code))).toContain(
      "It reads A from this computer's variables. It may also read variables on this computer that its code does not name."
    );
  });
});
