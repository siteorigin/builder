import { describe, expect, it, vi } from 'vitest';
import { retryAfter, serviceFailure, SiteOriginAdapter, SiteOriginAuthError, testSiteOrigin, type SiteOriginAuth } from '@agent/siteorigin';
import type { CanonicalModelRequest, ModelEvent } from '@agent/types';
import { SITEORIGIN_AI_MODEL, serviceOrigin, type ServiceCheck } from '@shared/siteorigin-ai';
import { modelProfile, modelSees } from '@agent/models';
import { readImage } from '@agent/read-image';
import { estimateRequestTokens } from '@agent/budget';
import { expandRepeats, wireSchema } from '@agent/wire-schema';

const ORIGIN = 'http://127.0.0.1:9999';
const enc = new TextEncoder();

/** A streamed answer, cut into the given pieces (bytes may split anywhere, a multi-byte character included). */
function sse(pieces: Array<string | Uint8Array>, init: ResponseInit = {}): Response {
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      for (const p of pieces) c.enqueue(typeof p === 'string' ? enc.encode(p) : p);
      c.close();
    }
  });
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' }, ...init });
}
const frame = (v: unknown) => `data: ${JSON.stringify(v)}\n\n`;
const delta = (d: Record<string, unknown>, finish: string | null = null) => frame({ choices: [{ delta: d, finish_reason: finish }] });
const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

function auth(tokens = ['tok-aaaaaaaaaaaaaaaa', 'tok-bbbbbbbbbbbbbbbb']): SiteOriginAuth & { rejectedTokens: string[]; asked: number } {
  let i = 0;
  const a = {
    rejectedTokens: [] as string[],
    asked: 0,
    async token() {
      a.asked++;
      return tokens[Math.min(i, tokens.length - 1)];
    },
    rejected(t: string) {
      a.rejectedTokens.push(t);
      i++;
    }
  };
  return a;
}

const request = (over: Partial<CanonicalModelRequest> = {}): CanonicalModelRequest => ({
  model: SITEORIGIN_AI_MODEL.id,
  system: 'You edit websites.',
  items: [{ kind: 'user', text: 'Make the heading blue.' }],
  tools: [{ name: 'apply_edit', description: 'Apply an edit.', parameters: { type: 'object', properties: { id: { type: 'string' } } } }],
  maxOutputTokens: 32000,
  ...over
});

async function run(adapter: SiteOriginAdapter, req = request(), signal = new AbortController().signal): Promise<ModelEvent[]> {
  const out: ModelEvent[] = [];
  for await (const ev of adapter.streamTurn(req, signal)) out.push(ev);
  return out;
}

describe('the SiteOrigin AI tier’s contract (#3865)', () => {
  it('declares a million-token context with the minimal prompt and progressive tools, with no vision', () => {
    const caps = new SiteOriginAdapter({ origin: ORIGIN, auth: auth() }).capabilities();
    expect(caps.contextWindowTokens).toBe(1_048_576);
    expect(caps.maxOutputTokens).toBe(131_072);
    expect(caps).toMatchObject({
      toolCalling: 'native',
      streaming: true,
      vision: false,
      prompt: 'minimal',
      toolSelection: 'progressive',
      contextWindowTokens: SITEORIGIN_AI_MODEL.contextWindow,
      maxOutputTokens: SITEORIGIN_AI_MODEL.maxOutput,
      contextWindowKnown: true,
      sharedSchemas: true
    });
    expect(modelProfile('openai')).toEqual({ prompt: 'full', toolSelection: 'progressive' });
    expect(modelSees('siteorigin', SITEORIGIN_AI_MODEL.id)).toBe(false);
    expect(modelSees('openai', 'gpt-6.2-sol')).toBe(true);
  });

  it('sends each tool schema with its repeats shared, byte for byte the same on every turn, as the budget counts it (#5497)', async () => {
    const owner = {
      type: 'object',
      properties: { kind: { type: 'string', enum: ['page', 'section', 'component'] }, id: { type: 'string', minLength: 1 } },
      required: ['kind', 'id'],
      additionalProperties: false
    };
    // A schema with definitions of its own already (the page tool's) still has its repeats shared.
    const parameters = {
      type: 'object',
      properties: { from: owner, to: owner, also: { type: 'array', items: owner }, note: { $ref: '#/$defs/note' } },
      required: ['from', 'to'],
      additionalProperties: false,
      $defs: { note: { type: 'string', maxLength: 200 } }
    };
    const tools = [{ name: 'move_item', description: 'Move an item.', parameters }];
    const bodies: Array<{ tools: Array<{ function: { parameters: Record<string, unknown> } }> }> = [];
    const fetch = vi.fn(async (_url: string, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)));
      return sse([delta({ content: 'Done.' }), delta({}, 'stop'), 'data: [DONE]\n\n']);
    });
    const adapter = new SiteOriginAdapter({ origin: ORIGIN, auth: auth(), fetch: fetch as unknown as typeof globalThis.fetch });
    await run(adapter, request({ tools }));
    await run(adapter, request({ tools: structuredClone(tools) }));
    const sent = bodies[0].tools[0].function.parameters;
    expect(Object.keys(sent.$defs as object).length).toBeGreaterThan(1);
    expect(JSON.stringify(sent).length).toBeLessThan(JSON.stringify(parameters).length);
    expect(sent).toEqual(wireSchema(parameters));
    expect(expandRepeats(sent)).toEqual(expandRepeats(parameters));
    expect(JSON.stringify(bodies[1].tools)).toBe(JSON.stringify(bodies[0].tools));
    const caps = adapter.capabilities();
    expect(estimateRequestTokens('', tools, [], false, !!caps.sharedSchemas)).toBeLessThan(
      estimateRequestTokens('', tools, [], false, false)
    );
  });

  it('accepts only an https origin, or http on a loopback address, with nothing after it', () => {
    expect(serviceOrigin('https://ai.example.com')).toBe('https://ai.example.com');
    expect(serviceOrigin('http://127.0.0.1:8787/')).toBe('http://127.0.0.1:8787');
    expect(serviceOrigin('http://ai.example.com')).toBeNull();
    expect(serviceOrigin('https://ai.example.com/v1')).toBeNull();
    expect(serviceOrigin('https://user:pw@ai.example.com')).toBeNull();
    expect(serviceOrigin('https://ai.example.com?x=1')).toBeNull();
    expect(serviceOrigin('')).toBeNull();
  });
});

describe('a streamed turn', () => {
  it('marks only hosted theme choices for the finder adapter, including tool-free final replies', async () => {
    const requests: RequestInit[] = [];
    const fetch = vi.fn(async (_: unknown, init?: RequestInit) => {
      requests.push(init!);
      return sse([delta({ content: 'Done' }, 'stop'), 'data: [DONE]\n\n']);
    });
    const adapter = new SiteOriginAdapter({ origin: ORIGIN, auth: auth(), fetch });
    await run(adapter, request({ themeFinder: true, tools: [] }));
    await run(adapter, request({ tools: [] }));
    expect(new Headers(requests[0].headers).get('x-siteorigin-task')).toBe('theme-finder');
    expect(new Headers(requests[1].headers).has('x-siteorigin-task')).toBe(false);
    expect(requests[0].body).toBe(requests[1].body);
  });

  it('streams text, split across chunks and inside a character, and ends with the reply and its usage', async () => {
    const bytes = enc.encode(delta({ content: 'Héllo' }));
    const cut = bytes.indexOf(0xc3) + 1;
    const fetch = vi.fn(async () =>
      sse([
        bytes.slice(0, cut),
        bytes.slice(cut),
        delta({ content: ' there' }, 'stop').replace(/\n\n$/, '\r\n\r\n'),
        frame({ choices: [], usage: { prompt_tokens: 120, completion_tokens: 7 } }),
        'data: [DONE]\n\n'
      ])
    );
    const checks: ServiceCheck[] = [];
    const a = auth();
    const events = await run(new SiteOriginAdapter({ origin: ORIGIN, auth: a, fetch, onCheck: (c) => checks.push(c) }));
    expect(events.filter((e) => e.type === 'text').map((e) => (e as { delta: string }).delta)).toEqual(['Héllo', ' there']);
    expect(events.at(-1)).toEqual({
      type: 'done',
      stopReason: 'end',
      text: 'Héllo there',
      toolCalls: [],
      usage: { inputTokens: 120, outputTokens: 7 }
    });
    expect(checks).toEqual([{ ok: true }]);
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`${ORIGIN}/v1/chat/completions`);
    expect((init.headers as Record<string, string>).authorization).toBe('Bearer tok-aaaaaaaaaaaaaaaa');
    expect(init.redirect).toBe('error');
    const body = JSON.parse(String(init.body));
    expect(body).toMatchObject({
      model: SITEORIGIN_AI_MODEL.id,
      stream: true,
      max_tokens: 32_000,
      messages: [
        { role: 'system', content: 'You edit websites.' },
        { role: 'user', content: 'Make the heading blue.' }
      ]
    });
    expect(body.tools[0]).toEqual({
      type: 'function',
      function: {
        name: 'apply_edit',
        description: 'Apply an edit.',
        parameters: { type: 'object', properties: { id: { type: 'string' } } }
      }
    });
  });

  it('assembles interleaved tool calls by index, keeping the service’s IDs, and sends their results back under them', async () => {
    const fetch = vi.fn(async () =>
      sse([
        delta({ tool_calls: [{ index: 0, id: 'call_A', function: { name: 'apply_edit', arguments: '{"id":' } }] }),
        delta({ tool_calls: [{ index: 1, id: 'call_B', function: { name: 'read_page', arguments: '' } }] }),
        delta({
          tool_calls: [
            { index: 1, function: { arguments: '{"page":"home"}' } },
            { index: 0, function: { arguments: '"hero"}' } }
          ]
        }),
        delta({}, 'tool_calls'),
        'data: [DONE]\n\n'
      ])
    );
    const events = await run(new SiteOriginAdapter({ origin: ORIGIN, auth: auth(), fetch }));
    const calls = [
      { id: 'call_A', name: 'apply_edit', arguments: '{"id":"hero"}' },
      { id: 'call_B', name: 'read_page', arguments: '{"page":"home"}' }
    ];
    expect(events.filter((e) => e.type === 'tool_call').map((e) => (e as { call: unknown }).call)).toEqual(calls);
    expect(events.at(-1)).toMatchObject({ type: 'done', stopReason: 'tool_use', toolCalls: calls });

    // The next request carries the calls and their results, correlated by the same IDs.
    const next = vi.fn(async () => sse([delta({ content: 'Done.' }, 'stop')]));
    await run(
      new SiteOriginAdapter({ origin: ORIGIN, auth: auth(), fetch: next }),
      request({
        items: [
          { kind: 'user', text: 'Make the heading blue.' },
          { kind: 'assistant', text: '', toolCalls: calls },
          { kind: 'tool_result', callId: 'call_A', name: 'apply_edit', content: 'Applied.' },
          {
            kind: 'tool_result',
            callId: 'call_B',
            name: 'read_page',
            content: '<h1>Home</h1>',
            image: { mediaType: 'image/jpeg', data: 'AAAA', width: 1, height: 1, bytes: 3 }
          }
        ]
      })
    );
    const messages = JSON.parse(String((next.mock.calls[0] as unknown as [string, RequestInit])[1].body)).messages;
    expect(messages.slice(2)).toEqual([
      {
        role: 'assistant',
        content: '',
        tool_calls: calls.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: c.arguments } }))
      },
      { role: 'tool', tool_call_id: 'call_A', content: 'Applied.' },
      // Text only: the model doesn't see pictures.
      { role: 'tool', tool_call_id: 'call_B', content: '<h1>Home</h1>' }
    ]);
  });

  it.each([
    ['a call with no ID', [{ index: 0, function: { name: 'apply_edit', arguments: '{}' } }]],
    [
      'one ID on two calls',
      [
        { index: 0, id: 'dup', function: { name: 'a', arguments: '{}' } },
        { index: 1, id: 'dup', function: { name: 'b', arguments: '{}' } }
      ]
    ],
    [
      'a name that changes',
      [
        { index: 0, id: 'c1', function: { name: 'a', arguments: '{' } },
        { index: 0, function: { name: 'b', arguments: '}' } }
      ]
    ],
    ['arguments that aren’t JSON', [{ index: 0, id: 'c1', function: { name: 'a', arguments: '{"x":' } }]],
    ['arguments that are a JSON array', [{ index: 0, id: 'c1', function: { name: 'a', arguments: '[]' } }]],
    ['arguments that are a JSON number', [{ index: 0, id: 'c1', function: { name: 'a', arguments: '3' } }]],
    [
      'a call with no arguments at all, beside a good one',
      [
        { index: 0, id: 'c1', function: { name: 'a' } },
        { index: 1, id: 'c2', function: { name: 'b', arguments: '{"x":1}' } }
      ]
    ],
    ['arguments of only spaces', [{ index: 0, id: 'c1', function: { name: 'a', arguments: '  ' } }]],
    ['arguments that are JSON true', [{ index: 0, id: 'c1', function: { name: 'a', arguments: 'true' } }]]
  ])('runs no call from a turn with %s', async (_, fragments) => {
    const fetch = vi.fn(async () => sse([delta({ tool_calls: fragments }), delta({}, 'tool_calls')]));
    const events = await run(new SiteOriginAdapter({ origin: ORIGIN, auth: auth(), fetch }));
    expect(events.some((e) => e.type === 'tool_call' || e.type === 'done')).toBe(false);
    expect(events.at(-1)).toMatchObject({ type: 'error', code: 'unknown' });
  });

  it('runs no call from a reply cut off by its length inside one', async () => {
    const fetch = vi.fn(async () =>
      sse([delta({ tool_calls: [{ index: 0, id: 'c1', function: { name: 'apply_edit', arguments: '{"id":"he' } }] }), delta({}, 'length')])
    );
    const events = await run(new SiteOriginAdapter({ origin: ORIGIN, auth: auth(), fetch }));
    expect(events.at(-1)).toEqual({ type: 'done', stopReason: 'max_tokens', text: '', toolCalls: [] });
    expect(events.some((e) => e.type === 'tool_call')).toBe(false);
  });

  it('reports a stream that ends without a finish as cut off', async () => {
    const fetch = vi.fn(async () => sse([delta({ content: 'Half' })]));
    const events = await run(new SiteOriginAdapter({ origin: ORIGIN, auth: auth(), fetch }));
    expect(events.at(-1)).toMatchObject({ type: 'error', code: 'network', message: expect.stringMatching(/cut off/) });
  });

  it('refuses another model before asking for a session', async () => {
    const a = auth();
    const fetch = vi.fn();
    const events = await run(new SiteOriginAdapter({ origin: ORIGIN, auth: a, fetch }), request({ model: 'gpt-6.2-sol' }));
    expect(events).toEqual([{ type: 'error', code: 'invalid_request', message: expect.stringMatching(/serves Qwen 4 35B-A3B only/) }]);
    expect(a.asked).toBe(0);
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('a picture in a request of its own (#4261)', () => {
  const ask = { instruction: 'Describe this picture for its alt text.', image: { mediaType: 'image/png' as const, data: 'iVBORw0K' } };

  it('is refused as text-only before a session is asked for, through readImage or the adapter', async () => {
    const a = auth();
    const fetch = vi.fn();
    const adapter = new SiteOriginAdapter({ origin: ORIGIN, auth: a, fetch });
    expect(await readImage({ adapter, model: SITEORIGIN_AI_MODEL.id, provider: 'siteorigin' }, ask, new AbortController().signal)).toEqual({
      ok: false,
      reason: 'no-vision',
      message: expect.stringMatching(/free SiteOrigin AI model reads text only/)
    });
    const events = await run(
      adapter,
      request({
        system: '',
        tools: [],
        items: [
          { kind: 'user', text: 'Earlier words.' },
          { kind: 'user', text: ask.instruction, images: [ask.image] }
        ]
      })
    );
    expect(events).toEqual([{ type: 'error', code: 'invalid_request', message: expect.stringMatching(/reads text only/), noVision: true }]);
    expect(a.asked).toBe(0);
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('the tier’s failures', () => {
  const NOW = Date.parse('2026-12-06T12:00:00Z');

  it('reads a rate limit’s Retry-After in seconds or as a date, and ignores one it can’t read', async () => {
    expect(retryAfter('30', NOW)).toBe(30_000);
    expect(retryAfter('0', NOW)).toBe(0);
    expect(retryAfter('Sun, 06 Dec 2026 12:01:30 GMT', NOW)).toBe(90_000);
    expect(retryAfter('soon', NOW)).toBeUndefined();
    const checks: ServiceCheck[] = [];
    const fetch = vi.fn(async () => json(429, { error: { code: 'rate_limited' } }, { 'retry-after': 'Sun, 06 Dec 2026 12:01:30 GMT' }));
    const events = await run(
      new SiteOriginAdapter({ origin: ORIGIN, auth: auth(), fetch, now: () => NOW, onCheck: (c) => checks.push(c) })
    );
    expect(events).toEqual([
      { type: 'error', code: 'rate_limit', message: 'SiteOrigin AI is rate limiting requests.', retryAfterMs: 90_000 }
    ]);
    expect(checks).toEqual([{ ok: false, cause: 'rate_limit', message: 'SiteOrigin AI is rate limiting requests.', retryAfterMs: 90_000 }]);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('tells a used-up free allowance apart from a rate limit, with when it resets', async () => {
    const checks: ServiceCheck[] = [];
    const fetch = vi.fn(async () =>
      json(429, { error: { code: 'quota_exhausted', reset_at: '2026-12-07T00:00:00Z' } }, { 'retry-after': '43200' })
    );
    const events = await run(new SiteOriginAdapter({ origin: ORIGIN, auth: auth(), fetch, onCheck: (c) => checks.push(c) }));
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      type: 'error',
      code: 'quota_exhausted',
      resetAt: '2026-12-07T00:00:00.000Z',
      message: expect.stringMatching(/^Your free SiteOrigin AI allowance is used up until /)
    });
    expect(events[0]).not.toHaveProperty('billing');
    expect(checks[0]).toMatchObject({ ok: false, cause: 'quota', resetAt: '2026-12-07T00:00:00.000Z' });
    expect(serviceFailure(429, { error: { code: 'quota_exhausted' } })).toEqual({
      code: 'quota_exhausted',
      message: expect.stringMatching(/used up for now/)
    });
  });

  it('reports an overloaded service, and the same refusal inside the stream once text has come', async () => {
    const busy = vi.fn(async () => json(503, { error: { code: 'overloaded' } }, { 'retry-after': '5' }));
    expect(await run(new SiteOriginAdapter({ origin: ORIGIN, auth: auth(), fetch: busy }))).toEqual([
      { type: 'error', code: 'overloaded', message: 'SiteOrigin AI is busy right now.', retryAfterMs: 5000 }
    ]);
    const a = auth();
    const midway = vi.fn(async () =>
      sse([delta({ content: 'Starting' }), 'event: error\ndata: {"error":{"code":"rate_limited","retry_after_ms":2500}}\n\n'])
    );
    const events = await run(new SiteOriginAdapter({ origin: ORIGIN, auth: a, fetch: midway }));
    expect(events).toEqual([
      { type: 'text', delta: 'Starting' },
      { type: 'error', code: 'rate_limit', message: 'SiteOrigin AI is rate limiting requests.', retryAfterMs: 2500 }
    ]);
    expect(midway).toHaveBeenCalledTimes(1);
  });

  it('reports an offline service as unreachable, a dropped connection as a network failure, and a stop as cancelled', async () => {
    const checks: ServiceCheck[] = [];
    const refused = vi.fn(async () =>
      Promise.reject(Object.assign(new TypeError('fetch failed'), { cause: new Error('connect ECONNREFUSED 127.0.0.1:9999') }))
    );
    expect(await run(new SiteOriginAdapter({ origin: ORIGIN, auth: auth(), fetch: refused, onCheck: (c) => checks.push(c) }))).toEqual([
      { type: 'error', code: 'unreachable', message: 'Could not reach SiteOrigin AI. Check your network connection.' }
    ]);
    expect(checks).toEqual([{ ok: false, cause: 'offline', message: 'Could not reach SiteOrigin AI. Check your network connection.' }]);
    const dropped = vi.fn(async () => Promise.reject(new TypeError('fetch failed')));
    expect(await run(new SiteOriginAdapter({ origin: ORIGIN, auth: auth(), fetch: dropped }))).toMatchObject([
      { type: 'error', code: 'network' }
    ]);
    const stop = new AbortController();
    stop.abort();
    expect(await run(new SiteOriginAdapter({ origin: ORIGIN, auth: auth(), fetch: dropped }), request(), stop.signal)).toEqual([
      { type: 'error', code: 'cancelled', message: 'Canceled' }
    ]);
  });

  it('times out a stream that stalls before its first token', async () => {
    const fetch = vi.fn(
      (_: unknown, init?: RequestInit) =>
        new Promise<Response>((_, reject) =>
          init?.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })))
        )
    );
    const events = await run(new SiteOriginAdapter({ origin: ORIGIN, auth: auth(), fetch, timeouts: { firstTokenMs: 20 } }));
    expect(events).toEqual([{ type: 'error', code: 'network', message: 'The SiteOrigin AI reply was cut off before it finished.' }]);
  });

  it('renews a refused session once, then reports it, never sending more than twice', async () => {
    const a = auth();
    const notes: unknown[] = [];
    const fetch = vi.fn(async () => json(401, { error: { code: 'unauthenticated', message: 'token tok-bbbbbbbbbbbbbbbb expired' } }));
    const adapter = new SiteOriginAdapter({ origin: ORIGIN, auth: a, fetch });
    const events: ModelEvent[] = [];
    for await (const ev of adapter.streamTurn(request(), new AbortController().signal, (n) => notes.push(n))) events.push(ev);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(a.asked).toBe(2);
    expect(a.rejectedTokens).toEqual(['tok-aaaaaaaaaaaaaaaa', 'tok-bbbbbbbbbbbbbbbb']);
    expect(events).toEqual([{ type: 'error', code: 'auth', message: expect.stringMatching(/could not start a session/) }]);
    // The note says a session was renewed, and never carries a token.
    expect(notes).toEqual([{ kind: 'resend', reason: 'session renewed' }]);
    expect(JSON.stringify(events)).not.toContain('tok-');
  });

  it('sends with the renewed session when the service accepts it', async () => {
    const a = auth();
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(json(401, { error: { code: 'unauthenticated' } }))
      .mockResolvedValueOnce(sse([delta({ content: 'OK' }, 'stop')]));
    const events = await run(new SiteOriginAdapter({ origin: ORIGIN, auth: a, fetch }));
    expect(events.at(-1)).toMatchObject({ type: 'done', text: 'OK' });
    expect(((fetch.mock.calls[1] as unknown as [string, RequestInit])[1].headers as Record<string, string>).authorization).toBe(
      'Bearer tok-bbbbbbbbbbbbbbbb'
    );
  });

  it('never resends after a refusal inside an accepted stream', async () => {
    const a = auth();
    const fetch = vi.fn(async () =>
      sse([
        delta({ tool_calls: [{ index: 0, id: 'c1', function: { name: 'apply_edit', arguments: '{}' } }] }),
        'data: {"error":{"code":"unauthenticated"}}\n\n'
      ])
    );
    const events = await run(new SiteOriginAdapter({ origin: ORIGIN, auth: a, fetch }));
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(events).toEqual([{ type: 'error', code: 'auth', message: expect.any(String) }]);
    // The refused token is still forgotten, so the next turn doesn't present it again.
    expect(a.rejectedTokens).toEqual(['tok-aaaaaaaaaaaaaaaa']);
  });

  it('reports a session that could not be had, without sending the request', async () => {
    const fetch = vi.fn();
    const failing: SiteOriginAuth = {
      token: async () => Promise.reject(new SiteOriginAuthError({ code: 'quota_exhausted', message: 'Used up.' })),
      rejected: () => undefined
    };
    expect(await run(new SiteOriginAdapter({ origin: ORIGIN, auth: failing, fetch }))).toEqual([
      { type: 'error', code: 'quota_exhausted', message: 'Used up.' }
    ]);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('tests the connection with one short message and no tools or project content', async () => {
    const fetch = vi.fn(async () => sse([delta({ content: 'OK' }, 'stop')]));
    const r = await testSiteOrigin({ origin: ORIGIN, auth: auth(), fetch }, new AbortController().signal);
    expect(r).toEqual({ ok: true, message: 'Connected to SiteOrigin AI (Qwen 4 35B-A3B).' });
    const body = JSON.parse(String((fetch.mock.calls[0] as unknown as [string, RequestInit])[1].body));
    expect(body.tools).toBeUndefined();
    expect(body.messages).toEqual([{ role: 'user', content: 'Reply with the word OK.' }]);
    const offline = await testSiteOrigin(
      { origin: ORIGIN, auth: auth(), fetch: vi.fn(async () => Promise.reject(new TypeError('fetch failed'))) },
      new AbortController().signal
    );
    expect(offline).toMatchObject({ ok: false, reason: 'offline' });
  });
});

describe('the stream’s edges (#3865 review)', () => {
  it('reads nothing after [DONE], and nothing but usage after the finish', async () => {
    const late = delta({ tool_calls: [{ index: 0, id: 'c9', function: { name: 'apply_edit', arguments: '{}' } }] });
    // [DONE] and a call after it, in one read.
    const one = vi.fn(async () => sse([delta({ content: 'Hi' }, 'stop') + 'data: [DONE]\n\n' + late]));
    expect((await run(new SiteOriginAdapter({ origin: ORIGIN, auth: auth(), fetch: one }))).at(-1)).toEqual({
      type: 'done',
      stopReason: 'end',
      text: 'Hi',
      toolCalls: []
    });
    // A reply cut off by its length stays cut off, whatever a later frame says.
    const relabelled = vi.fn(async () =>
      sse([
        delta({ tool_calls: [{ index: 0, id: 'c1', function: { name: 'apply_edit', arguments: '{"id":"x"}' } }] }),
        delta({}, 'length'),
        delta({ content: 'more' }, 'tool_calls'),
        frame({ choices: [], usage: { prompt_tokens: 3, completion_tokens: 4 } })
      ])
    );
    const events = await run(new SiteOriginAdapter({ origin: ORIGIN, auth: auth(), fetch: relabelled }));
    expect(events.some((e) => e.type === 'tool_call' || e.type === 'text')).toBe(false);
    expect(events.at(-1)).toEqual({
      type: 'done',
      stopReason: 'max_tokens',
      text: '',
      toolCalls: [],
      usage: { inputTokens: 3, outputTokens: 4 }
    });
    // A refusal or a garbled frame after the finish doesn't undo a finished reply, nor cost its session.
    const a = auth();
    const call = delta({ tool_calls: [{ index: 0, id: 'c1', function: { name: 'apply_edit', arguments: '{"id":"x"}' } }] });
    const after = vi.fn(async () =>
      sse([call, delta({}, 'tool_calls'), frame({ error: { code: 'unauthenticated' } }), 'data: {not json\n\n', 'data: [DONE]\n\n'])
    );
    expect((await run(new SiteOriginAdapter({ origin: ORIGIN, auth: a, fetch: after }))).at(-1)).toMatchObject({
      type: 'done',
      stopReason: 'tool_use',
      toolCalls: [{ id: 'c1' }]
    });
    expect(a.rejectedTokens).toEqual([]);
    // Nothing after [DONE] is read, an error included.
    const done = vi.fn(async () => sse([delta({ content: 'Hi' }), 'data: [DONE]\n\n' + frame({ error: { code: 'internal' } })]));
    expect((await run(new SiteOriginAdapter({ origin: ORIGIN, auth: auth(), fetch: done }))).at(-1)).toMatchObject({
      type: 'error',
      code: 'network',
      message: expect.stringMatching(/cut off/)
    });
    // A finish that isn't one of the contract's four, even one every object has, is a reply cut off.
    const odd = vi.fn(async () => sse([delta({ content: 'Hi' }, 'constructor')]));
    expect((await run(new SiteOriginAdapter({ origin: ORIGIN, auth: auth(), fetch: odd }))).at(-1)).toMatchObject({
      type: 'error',
      code: 'network',
      message: expect.stringMatching(/cut off/)
    });
  });

  it('resends only a 401 that is an authentication refusal, never one the envelope says is something else', async () => {
    const a = auth();
    const fetch = vi.fn(async () => json(401, { error: { code: 'quota_exhausted' } }));
    const events = await run(new SiteOriginAdapter({ origin: ORIGIN, auth: a, fetch }));
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(events).toEqual([{ type: 'error', code: 'quota_exhausted', message: expect.stringMatching(/allowance is used up/) }]);
  });

  it('fails a frame past the size limit, complete in one read or still growing, but reads nothing after [DONE]', async () => {
    const huge = 'data: {"choices":[{"delta":{"content":"' + 'x'.repeat(1_000_001);
    const unusable = { type: 'error', code: 'unknown', message: 'SiteOrigin AI sent a reply that could not be read.' };
    // Complete, in one read.
    const whole = vi.fn(async () => sse([delta({ role: 'assistant' }) + huge + '"}}]}\n\n', delta({}, 'stop')]));
    expect((await run(new SiteOriginAdapter({ origin: ORIGIN, auth: auth(), fetch: whole }))).at(-1)).toMatchObject(unusable);
    // Still growing, on a stream that stays open: it fails at once rather than at a timeout.
    const growing = vi.fn(
      async () =>
        new Response(new ReadableStream<Uint8Array>({ start: (c) => c.enqueue(enc.encode(delta({ content: 'Hi' }) + huge)) }), {
          status: 200
        })
    );
    expect(
      (
        await run(
          new SiteOriginAdapter({ origin: ORIGIN, auth: auth(), fetch: growing, timeouts: { firstTokenMs: 60_000, idleMs: 60_000 } })
        )
      ).at(-1)
    ).toMatchObject(unusable);
    // After [DONE], in the same read, it isn't read at all.
    const after = vi.fn(async () => sse([delta({ content: 'Hi' }, 'stop') + 'data: [DONE]\n\n' + huge]));
    expect((await run(new SiteOriginAdapter({ origin: ORIGIN, auth: auth(), fetch: after }))).at(-1)).toMatchObject({
      type: 'done',
      text: 'Hi'
    });
  });

  it('counts an empty text frame as the reply going on once the model has started', async () => {
    const fetch = vi.fn(
      async () =>
        new Response(
          new ReadableStream<Uint8Array>({
            async start(c) {
              c.enqueue(enc.encode(delta({ content: 'Hi' })));
              for (let i = 0; i < 4; i++) {
                await new Promise((r) => setTimeout(r, 40));
                c.enqueue(enc.encode(delta({ content: '' })));
              }
              c.enqueue(enc.encode(delta({}, 'stop')));
              c.close();
            }
          }),
          { status: 200 }
        )
    );
    // 160ms of empty frames, each well inside the 100ms idle limit.
    expect(
      (await run(new SiteOriginAdapter({ origin: ORIGIN, auth: auth(), fetch, timeouts: { firstTokenMs: 60_000, idleMs: 100 } }))).at(-1)
    ).toMatchObject({ type: 'done', text: 'Hi' });
  });

  it('reads an unknown error code by its HTTP status, keeping the wait', async () => {
    const maintenance = vi.fn(async () => json(500, { error: { code: 'maintenance' } }, { 'retry-after': '7' }));
    expect(await run(new SiteOriginAdapter({ origin: ORIGIN, auth: auth(), fetch: maintenance }))).toEqual([
      { type: 'error', code: 'overloaded', message: 'SiteOrigin AI is busy right now.', retryAfterMs: 7000 }
    ]);
    const limited = vi.fn(async () =>
      json(429, { error: { code: 'too_many_tokens', message: 'too many tokens' } }, { 'retry-after': '3' })
    );
    expect(await run(new SiteOriginAdapter({ origin: ORIGIN, auth: auth(), fetch: limited }))).toEqual([
      { type: 'error', code: 'rate_limit', message: 'SiteOrigin AI is rate limiting requests.', retryAfterMs: 3000 }
    ]);
  });

  it('never repeats the service’s own words, so an echoed token never reaches a message', async () => {
    const token = 'tok-aaaaaaaaaaaaaaaa';
    const echoed = `${'x'.repeat(290)} Authorization: Bearer ${token}`;
    const http = vi.fn(async () => json(400, { error: { code: 'bad_request', message: echoed } }));
    const inStream = vi.fn(async () => sse([delta({ content: 'Hi' }), frame({ error: { code: 'internal', message: echoed } })]));
    for (const [fetch, code] of [
      [http, 'invalid_request'],
      [inStream, 'unknown']
    ] as const) {
      const checks: ServiceCheck[] = [];
      const events = await run(new SiteOriginAdapter({ origin: ORIGIN, auth: auth(), fetch, onCheck: (c) => checks.push(c) }));
      expect(events.at(-1)).toMatchObject({
        type: 'error',
        code,
        message: expect.stringMatching(/^SiteOrigin AI could not answer this request/)
      });
      expect(JSON.stringify([events, checks])).not.toMatch(/tok-a|xxxx/);
    }
  });

  it('holds the first token’s deadline through a frame cut in two and a role-only opening', async () => {
    const started = Date.now();
    const fetch = vi.fn((_: unknown, init?: RequestInit) =>
      Promise.resolve(
        new Response(
          new ReadableStream<Uint8Array>({
            start(c) {
              c.enqueue(enc.encode(delta({ role: 'assistant' }) + delta({ tool_calls: [] }) + 'data: {"cho'));
              init?.signal?.addEventListener('abort', () => c.error(Object.assign(new Error('aborted'), { name: 'AbortError' })));
            }
          }),
          { status: 200 }
        )
      )
    );
    const events = await run(
      new SiteOriginAdapter({ origin: ORIGIN, auth: auth(), fetch, timeouts: { firstTokenMs: 50, idleMs: 60_000 } })
    );
    expect(events).toEqual([{ type: 'error', code: 'network', message: 'The SiteOrigin AI reply was cut off before it finished.' }]);
    expect(Date.now() - started).toBeLessThan(10_000);
  });

  it('times out a stream that only sends keep-alive comments once the model has started', async () => {
    let ping: ReturnType<typeof setInterval> | undefined;
    const fetch = vi.fn((_: unknown, init?: RequestInit) =>
      Promise.resolve(
        new Response(
          new ReadableStream<Uint8Array>({
            start(c) {
              c.enqueue(enc.encode(delta({ content: 'Thinking' })));
              let n = 0;
              // Comments and complete role-only frames, neither of which is the reply going on.
              ping = setInterval(() => c.enqueue(enc.encode(n++ % 2 ? ': ping\n\n' : delta({ role: 'assistant' }))), 5);
              init?.signal?.addEventListener('abort', () => {
                clearInterval(ping);
                c.error(Object.assign(new Error('aborted'), { name: 'AbortError' }));
              });
            },
            cancel: () => clearInterval(ping)
          }),
          { status: 200 }
        )
      )
    );
    const events = await run(
      new SiteOriginAdapter({ origin: ORIGIN, auth: auth(), fetch, timeouts: { firstTokenMs: 60_000, idleMs: 60 } })
    );
    clearInterval(ping);
    expect(events).toEqual([
      { type: 'text', delta: 'Thinking' },
      { type: 'error', code: 'network', message: 'The SiteOrigin AI reply was cut off before it finished.' }
    ]);
  });
});
