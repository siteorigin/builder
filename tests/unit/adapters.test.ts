/**
 * Wire-level tests for the provider adapters: each test replays the HTTP and server-sent-event traffic of
 * the OpenAI Responses API or the Anthropic Messages API through an injected fetch, so the adapters' own
 * request building and stream parsing are exercised without a provider.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { OpenAIAdapter, openAstraConsultant, testOpenAI } from '@agent/openai';
import { TeacherLimits } from '@shared/teacher-limits';
import { ASTRA } from '@shared/frontier-endpoint';
import { CONSULT_SYSTEM, askConsultant, consultItems } from '@agent/frontier-consult';
import { expandRepeats } from '@agent/wire-schema';
import { AnthropicAdapter, testAnthropic } from '@agent/anthropic';
import { fixComponentSource } from '@agent/fixer';
import type { CanonicalModelRequest, ModelEvent, ToolDefinition } from '@agent/types';
import { readImage } from '@agent/read-image';
import { noVisionMessage } from '@agent/models';
import { MockOpenAIServer } from './mock-openai-server';

type Sse = { event?: string; data: unknown };

function sse(events: Sse[], status = 200): Response {
  const body = events.map((e) => `${e.event ? `event: ${e.event}\n` : ''}data: ${JSON.stringify(e.data)}\n\n`).join('');
  return new Response(body, { status, headers: { 'content-type': 'text/event-stream' } });
}

function json(status: number, data: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', ...headers } });
}

/** A fetch that answers each request with the next scripted response and records the request bodies. */
function scripted(responses: Array<Response | (() => Response)>) {
  const bodies: Array<Record<string, unknown>> = [];
  const urls: string[] = [];
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    urls.push(String(input instanceof Request ? input.url : input));
    const raw = init?.body ?? (input instanceof Request ? await input.text() : undefined);
    bodies.push(raw ? JSON.parse(String(raw)) : {});
    const next = responses.shift();
    if (!next) throw new Error('No scripted response left');
    return typeof next === 'function' ? next() : next;
  }) as typeof globalThis.fetch;
  return { fetch, bodies, urls };
}

async function collect(stream: AsyncIterable<ModelEvent>): Promise<ModelEvent[]> {
  const out: ModelEvent[] = [];
  for await (const ev of stream) out.push(ev);
  return out;
}

const doneOf = (events: ModelEvent[]) => events.find((e) => e.type === 'done') as Extract<ModelEvent, { type: 'done' }> | undefined;
const errorOf = (events: ModelEvent[]) => events.find((e) => e.type === 'error') as Extract<ModelEvent, { type: 'error' }> | undefined;

const TOOLS: ToolDefinition[] = [
  {
    name: 'read_page',
    description: 'Read a page',
    parameters: { type: 'object', properties: { pageId: { type: 'string' } }, required: ['pageId'] }
  },
  { name: 'read_project', description: 'Read the project', parameters: { type: 'object', properties: {} } }
];

const request = (over: Partial<CanonicalModelRequest> = {}): CanonicalModelRequest => ({
  model: 'gpt-6.2-sol',
  system: 'You edit websites.',
  items: [{ kind: 'user', text: 'Add a page' }],
  tools: TOOLS,
  maxOutputTokens: 32000,
  ...over
});

// ---------------------------------------------------------------------------
// OpenAI Responses API
// ---------------------------------------------------------------------------

const reasoning = { type: 'reasoning', id: 'rs_1', summary: [], encrypted_content: 'enc-abc' };
const fnCall = (callId: string, name: string, args: string, status = 'completed') => ({
  type: 'function_call',
  id: `fc_${callId}`,
  call_id: callId,
  name,
  arguments: args,
  status
});
const message = (text: string) => ({
  type: 'message',
  id: 'msg_1',
  role: 'assistant',
  status: 'completed',
  content: [{ type: 'output_text', text, annotations: [] }]
});
const usage = { input_tokens: 120, output_tokens: 30, total_tokens: 150 };

function openaiTurn(output: unknown[], opts: { text?: string; incomplete?: string } = {}): Response {
  const events: Sse[] = [
    { event: 'response.created', data: { type: 'response.created', response: { id: 'resp_1', status: 'in_progress', output: [] } } }
  ];
  if (opts.text)
    for (const delta of opts.text.match(/[\s\S]{1,6}/g) ?? [])
      events.push({
        event: 'response.output_text.delta',
        data: { type: 'response.output_text.delta', delta, item_id: 'msg_1', output_index: 0, content_index: 0 }
      });
  if (opts.incomplete)
    events.push({
      event: 'response.incomplete',
      data: {
        type: 'response.incomplete',
        response: { id: 'resp_1', status: 'incomplete', incomplete_details: { reason: opts.incomplete }, output, usage }
      }
    });
  else
    events.push({
      event: 'response.completed',
      data: { type: 'response.completed', response: { id: 'resp_1', status: 'completed', output, usage } }
    });
  return sse(events);
}

describe('the one-question Astra adviser', () => {
  const signal = new AbortController().signal;
  it('sends only the broad system message, question and selected files, with no replay state', async () => {
    const { fetch, urls, bodies } = scripted([openaiTurn([reasoning, message('Try a grid.')])]);
    const adviser = openAstraConsultant('sk-test', new TeacherLimits(), fetch);
    const items = consultItems('Choose a layout.', [{ path: 'siteorigin/site.json', text: '{}' }]);
    const events = await collect(
      adviser.streamTurn(
        request({ model: ASTRA.model, once: true, system: CONSULT_SYSTEM, items, tools: [], maxOutputTokens: 16000 }),
        signal
      )
    );
    expect(doneOf(events)).toMatchObject({ text: 'Try a grid.', usage: { inputTokens: 120, outputTokens: 30 } });
    expect(doneOf(events)).not.toHaveProperty('providerData');
    expect(urls).toEqual(['https://api.openai.com/v1/responses']);
    expect(bodies).toEqual([
      {
        model: ASTRA.model,
        store: false,
        stream: true,
        text: { verbosity: 'low' },
        max_output_tokens: 16000,
        input: [
          { role: 'developer', content: CONSULT_SYSTEM },
          { role: 'user', content: 'Choose a layout.\n\n<file path="siteorigin/site.json">\n{}\n</file>' }
        ]
      }
    ]);
    expect((await collect(adviser.streamTurn(request(), signal)))[0].type).toBe('error');
    expect(urls).toHaveLength(1);
  });

  it('blocks more paid calls on a refusal and never relays the host body', async () => {
    for (const response of [
      json(429, { error: { message: 'sk-secret' } }),
      sse([{ data: { type: 'response.failed', response: { error: { code: 'rate_limit_exceeded', message: 'sk-secret' } } } }])
    ]) {
      const { fetch, urls } = scripted([response]);
      const limits = new TeacherLimits();
      const adviser = openAstraConsultant('sk-test', limits, fetch);
      const answer = await askConsultant(adviser, ASTRA.model, 'Layout?', [], signal);
      expect(answer).toMatchObject({ ok: false, message: expect.stringContaining('429') });
      expect(JSON.stringify(answer)).not.toContain('sk-secret');
      expect(limits.stopped?.code).toBe('rate_limit');
      expect(await askConsultant(adviser, ASTRA.model, 'Again?', [], signal)).toEqual(answer);
      expect(urls).toHaveLength(1);
    }
  });

  it('cannot resend the question under another budget or model', async () => {
    const { fetch, urls } = scripted([json(400, { error: { param: 'max_output_tokens', message: 'max_output_tokens' } })]);
    const adviser = openAstraConsultant('sk-test', new TeacherLimits(), fetch);
    expect((await askConsultant(adviser, 'gpt-6.2-sol', 'Layout?', [], signal)).ok).toBe(false);
    expect(urls).toHaveLength(0);
    expect((await askConsultant(adviser, ASTRA.model, 'Layout?', [], signal)).ok).toBe(false);
    expect(urls).toHaveLength(1);
  });
});

describe('OpenAI adapter (Responses API wire format)', () => {
  it('runs a multi-turn tool loop, replaying encrypted reasoning and tool results', async () => {
    const { fetch, bodies, urls } = scripted([
      openaiTurn([reasoning, fnCall('call_1', 'read_project', '{}')]),
      openaiTurn([message('Added the page.')], { text: 'Added the page.' })
    ]);
    const adapter = new OpenAIAdapter('sk-test', 'gpt-6.2-sol', { fetch });

    const first = await collect(adapter.streamTurn(request(), new AbortController().signal));
    const d1 = doneOf(first)!;
    expect(d1.stopReason).toBe('tool_use');
    expect(d1.toolCalls).toEqual([{ id: 'call_1', name: 'read_project', arguments: '{}' }]);
    expect(d1.usage).toEqual({ inputTokens: 120, outputTokens: 30 });
    expect(urls[0]).toMatch(/\/responses$/);
    expect(bodies[0]).toMatchObject({
      model: 'gpt-6.2-sol',
      store: false,
      stream: true,
      parallel_tool_calls: true,
      include: ['reasoning.encrypted_content'],
      max_output_tokens: 32000
    });
    // The instructions lead the input, where a cached prefix holds them (#2072): never top-level, which GPT-6.2 takes
    // after the input.
    expect(bodies[0]).not.toHaveProperty('instructions');
    expect((bodies[0].input as unknown[])[0]).toEqual({ role: 'developer', content: 'You edit websites.' });
    expect((bodies[0].tools as unknown[]).length).toBe(2);

    const second = await collect(
      adapter.streamTurn(
        request({
          items: [
            { kind: 'user', text: 'Add a page' },
            { kind: 'assistant', text: '', toolCalls: d1.toolCalls, providerData: d1.providerData },
            { kind: 'tool_result', callId: 'call_1', name: 'read_project', content: '{"revision":0}' }
          ]
        }),
        new AbortController().signal
      )
    );
    expect(
      second
        .filter((e) => e.type === 'text')
        .map((e) => (e as { delta: string }).delta)
        .join('')
    ).toBe('Added the page.');
    expect(doneOf(second)).toMatchObject({ stopReason: 'end', text: 'Added the page.', toolCalls: [] });
    const input = bodies[1].input as Array<Record<string, unknown>>;
    expect(input.map((i) => i.type ?? i.role)).toEqual(['developer', 'user', 'reasoning', 'function_call', 'function_call_output']);
    expect(input[2].encrypted_content).toBe('enc-abc');
    expect(input[4]).toEqual({ type: 'function_call_output', call_id: 'call_1', output: '{"revision":0}' });
  });

  it('sends the instructions as developer messages, their own part apart from what they say about the project now (#2072)', async () => {
    const { fetch, bodies } = scripted([
      openaiTurn([message('Done.')], { text: 'Done.' }),
      openaiTurn([message('Done.')], { text: 'Done.' })
    ]);
    const adapter = new OpenAIAdapter('sk-test', 'gpt-6.2-sol', { fetch });
    const send = (fonts: string) =>
      collect(
        adapter.streamTurn(
          request({ system: `You edit websites.\n\nFonts: ${fonts}.`, stableSystem: 'You edit websites.'.length }),
          new AbortController().signal
        )
      );
    await send('Inter');
    await send('Inter, Work Sans');
    for (const body of bodies) expect(body).not.toHaveProperty('instructions');
    const lead = (i: number) => (bodies[i].input as unknown[]).slice(0, 3);
    expect(lead(0)).toEqual([
      { role: 'developer', content: 'You edit websites.' },
      { role: 'developer', content: '\n\nFonts: Inter.' },
      { role: 'user', content: 'Add a page' }
    ]);
    expect(lead(1)).toEqual([
      { role: 'developer', content: 'You edit websites.' },
      { role: 'developer', content: '\n\nFonts: Inter, Work Sans.' },
      { role: 'user', content: 'Add a page' }
    ]);
  });

  it('reports the input tokens OpenAI served from its cache (#977)', async () => {
    const { fetch } = scripted([
      sse([
        {
          event: 'response.completed',
          data: {
            type: 'response.completed',
            response: {
              id: 'resp_1',
              status: 'completed',
              output: [message('Done.')],
              usage: { input_tokens: 52_000, input_tokens_details: { cached_tokens: 49_152 }, output_tokens: 12, total_tokens: 52_012 }
            }
          }
        }
      ])
    ]);
    expect(
      doneOf(await collect(new OpenAIAdapter('sk-test', 'gpt-6.2-sol', { fetch }).streamTurn(request(), new AbortController().signal)))
        ?.usage
    ).toEqual({ inputTokens: 52_000, outputTokens: 12, cachedInputTokens: 49_152 });
  });

  it('returns every call of a parallel tool turn, in order', async () => {
    const { fetch } = scripted([
      openaiTurn([
        reasoning,
        fnCall('a', 'read_page', '{"pageId":"pg_1"}'),
        fnCall('b', 'read_page', '{"pageId":"pg_2"}'),
        fnCall('c', 'read_project', '{}')
      ])
    ]);
    const events = await collect(
      new OpenAIAdapter('sk-test', 'gpt-6.2-sol', { fetch }).streamTurn(request(), new AbortController().signal)
    );
    const expected = [
      { id: 'a', name: 'read_page', arguments: '{"pageId":"pg_1"}' },
      { id: 'b', name: 'read_page', arguments: '{"pageId":"pg_2"}' },
      { id: 'c', name: 'read_project', arguments: '{}' }
    ];
    expect(events.filter((e) => e.type === 'tool_call').map((e) => (e as { call: unknown }).call)).toEqual(expected);
    expect(doneOf(events)!.toolCalls).toEqual(expected);
  });

  it('drops a half-written function call and its provider data when the output budget runs out', async () => {
    const { fetch } = scripted([
      openaiTurn(
        [
          reasoning,
          message('Working on it.'),
          fnCall('ok', 'read_project', '{}'),
          fnCall('big', 'apply_operations', '{"expectedRevision":3,"operations":[{"type":"node.ins', 'incomplete')
        ],
        { text: 'Working on it.', incomplete: 'max_output_tokens' }
      )
    ]);
    const events = await collect(
      new OpenAIAdapter('sk-test', 'gpt-6.2-sol', { fetch }).streamTurn(request(), new AbortController().signal)
    );
    const done = doneOf(events)!;
    expect(done.stopReason).toBe('max_tokens');
    // Even the finished sibling call is held back: the whole turn is retried in smaller steps.
    expect(done.toolCalls).toEqual([]);
    expect(done.text).toBe('Working on it.');
    expect(done.usage).toEqual({ inputTokens: 120, outputTokens: 30 });
    expect(done.providerData).toBeUndefined();
    expect(events.some((e) => e.type === 'tool_call')).toBe(false);
  });

  it('classifies failures reported inside a 200 stream so the caller can retry them', async () => {
    const failed = sse([
      {
        event: 'response.failed',
        data: {
          type: 'response.failed',
          response: { id: 'r', status: 'failed', output: [], error: { code: 'rate_limit_exceeded', message: 'Rate limit reached' } }
        }
      }
    ]);
    const serverError = sse([
      {
        event: 'response.failed',
        data: {
          type: 'response.failed',
          response: { id: 'r', status: 'failed', output: [], error: { code: 'server_error', message: 'Something went wrong' } }
        }
      }
    ]);
    const errorEvent = sse([
      { event: 'error', data: { type: 'error', code: 'rate_limit_exceeded', message: 'Too many tokens per minute', param: null } }
    ]);
    // An unnamed frame reaches the adapter's own error arm rather than the SDK's.
    const unnamed = sse([{ data: { type: 'error', code: 'server_error', message: 'Upstream failed', param: null, sequence_number: 1 } }]);
    const quota = sse([
      {
        event: 'response.failed',
        data: {
          type: 'response.failed',
          response: {
            id: 'r',
            status: 'failed',
            output: [],
            error: { code: null, type: 'insufficient_quota', message: 'You exceeded your current quota' }
          }
        }
      }
    ]);
    const permanent = sse([
      {
        event: 'response.failed',
        data: {
          type: 'response.failed',
          response: { id: 'r', status: 'failed', output: [], error: { code: 'invalid_prompt', message: 'Your prompt was flagged.' } }
        }
      }
    ]);
    const { fetch } = scripted([failed, serverError, errorEvent, unnamed, quota, permanent]);
    const adapter = new OpenAIAdapter('sk-test', 'gpt-6.2-sol', { fetch });
    const next = async () => errorOf(await collect(adapter.streamTurn(request(), new AbortController().signal)));
    expect((await next())?.code).toBe('rate_limit');
    expect((await next())?.code).toBe('overloaded');
    expect((await next())?.code).toBe('rate_limit');
    expect((await next())?.code).toBe('overloaded');
    expect(await next()).toMatchObject({ code: 'invalid_request', message: expect.stringMatching(/quota/) });
    expect(await next()).toMatchObject({ code: 'invalid_request', message: 'Your prompt was flagged.' });
  });

  it('classifies HTTP errors, including retry-after and exhausted quota', async () => {
    const { fetch } = scripted([
      json(429, { error: { message: 'Rate limit', type: 'requests', code: 'rate_limit_exceeded' } }, { 'retry-after': '2' }),
      json(429, { error: { message: 'You exceeded your current quota', type: 'insufficient_quota', code: null } }),
      json(401, { error: { message: 'Incorrect API key provided: sk-abcdefghijkl', code: 'invalid_api_key' } })
    ]);
    const adapter = new OpenAIAdapter('sk-test', 'gpt-6.2-sol', { fetch });
    expect(errorOf(await collect(adapter.streamTurn(request(), new AbortController().signal)))).toMatchObject({
      code: 'rate_limit',
      retryAfterMs: 2000
    });
    expect(errorOf(await collect(adapter.streamTurn(request(), new AbortController().signal)))).toMatchObject({
      code: 'invalid_request',
      message: expect.stringMatching(/quota/)
    });
    const auth = errorOf(await collect(adapter.streamTurn(request(), new AbortController().signal)))!;
    expect(auth.code).toBe('auth');
    expect(auth.message).not.toContain('sk-abcdefghijkl');
  });

  it('sends no tool options when there are no tools (the code fixer)', async () => {
    const { fetch, bodies } = scripted([openaiTurn([message('Fixed it.')], { text: 'Fixed it.' })]);
    const events = await collect(
      new OpenAIAdapter('sk-test', 'gpt-6.2-sol', { fetch }).streamTurn(request({ tools: [] }), new AbortController().signal)
    );
    expect(doneOf(events)?.stopReason).toBe('end');
    expect(bodies[0]).not.toHaveProperty('tools');
    expect(bodies[0]).not.toHaveProperty('parallel_tool_calls');
  });

  it('retries without encrypted reasoning when a custom model rejects it, and stops replaying reasoning items', async () => {
    const { fetch, bodies } = scripted([
      openaiTurn([message('Hi.')], { text: 'Hi.' }),
      json(400, {
        error: {
          message: "Encrypted content is not supported with this model. Remove 'reasoning.encrypted_content' from include.",
          type: 'invalid_request_error',
          param: 'include',
          code: null
        }
      }),
      openaiTurn([fnCall('x', 'read_project', '{}')]),
      openaiTurn([message('Done.')], { text: 'Done.' })
    ]);
    const adapter = new OpenAIAdapter('sk-test', 'gpt-4.1', { fetch });
    // While encrypted reasoning is on, a reasoning item without its encrypted content still cannot be replayed.
    await collect(
      adapter.streamTurn(
        request({
          model: 'gpt-4.1',
          items: [
            { kind: 'user', text: 'Hi' },
            {
              kind: 'assistant',
              text: '',
              toolCalls: [],
              providerData: [{ type: 'reasoning', id: 'rs_plain', summary: [] }, reasoning, message('Hello')]
            },
            { kind: 'user', text: 'Again' }
          ]
        }),
        new AbortController().signal
      )
    );
    const replayed = (bodies.shift()!.input as Array<{ type?: string; id?: string }>)
      .filter((i) => i.type === 'reasoning')
      .map((i) => i.id);
    expect(replayed).toEqual(['rs_1']);
    const d1 = doneOf(await collect(adapter.streamTurn(request({ model: 'gpt-4.1' }), new AbortController().signal)))!;
    expect(d1.toolCalls).toHaveLength(1);
    expect(bodies[0]).toHaveProperty('include');
    expect(bodies[1]).not.toHaveProperty('include');
    await collect(
      adapter.streamTurn(
        request({
          model: 'gpt-4.1',
          items: [
            { kind: 'user', text: 'Hi' },
            { kind: 'assistant', text: '', toolCalls: d1.toolCalls, providerData: [reasoning, ...(d1.providerData as unknown[])] },
            { kind: 'tool_result', callId: 'x', name: 'read_project', content: '{}' }
          ]
        }),
        new AbortController().signal
      )
    );
    expect((bodies[2].input as Array<{ type?: string }>).some((i) => i.type === 'reasoning')).toBe(false);
    expect(bodies[2]).not.toHaveProperty('include');
  });

  it('lowers the output budget when a custom model rejects it', async () => {
    const { fetch, bodies } = scripted([
      json(400, {
        error: {
          message: 'max_output_tokens is too large: 32000. This model supports at most 16384 completion tokens.',
          type: 'invalid_request_error',
          param: 'max_output_tokens'
        }
      }),
      openaiTurn([message('Hi')], { text: 'Hi' })
    ]);
    const adapter = new OpenAIAdapter('sk-test', 'gpt-4o', { fetch });
    expect(adapter.capabilities().maxOutputTokens).toBe(32000);
    const events = await collect(adapter.streamTurn(request({ model: 'gpt-4o' }), new AbortController().signal));
    expect(doneOf(events)?.stopReason).toBe('end');
    // The ceiling the API reports is used, and kept for later requests.
    expect(bodies[1].max_output_tokens).toBe(16384);
    expect(adapter.capabilities().maxOutputTokens).toBe(16384);
  });

  it('retries without parallel_tool_calls when a model rejects it, keeping the tools', async () => {
    const { fetch, bodies } = scripted([
      json(400, {
        error: {
          message: "Unsupported parameter: 'parallel_tool_calls' is not supported with this model.",
          type: 'invalid_request_error',
          param: 'parallel_tool_calls'
        }
      }),
      openaiTurn([fnCall('x', 'read_project', '{}')])
    ]);
    const adapter = new OpenAIAdapter('sk-test', 'o-old', { fetch });
    const events = await collect(adapter.streamTurn(request({ model: 'o-old' }), new AbortController().signal));
    expect(doneOf(events)?.toolCalls).toHaveLength(1);
    expect(bodies[1]).not.toHaveProperty('parallel_tool_calls');
    expect((bodies[1].tools as unknown[]).length).toBe(2);
    expect(adapter.capabilities().parallelToolCalls).toBe(false);
  });

  it('does not treat an unrelated 400 as a feature to drop', async () => {
    const { fetch, bodies } = scripted([
      json(400, {
        error: {
          message: 'input[4]: reasoning item is missing its required following item.',
          type: 'invalid_request_error',
          param: 'input'
        }
      })
    ]);
    const events = await collect(
      new OpenAIAdapter('sk-test', 'gpt-6.2-sol', { fetch }).streamTurn(request(), new AbortController().signal)
    );
    expect(errorOf(events)?.code).toBe('invalid_request');
    expect(bodies).toHaveLength(1);
  });

  it('reports a cancelled request as cancelled', async () => {
    const abort = new AbortController();
    const fetch = (async () => {
      abort.abort();
      const err = new Error('This operation was aborted');
      err.name = 'AbortError';
      throw err;
    }) as typeof globalThis.fetch;
    const events = await collect(new OpenAIAdapter('sk-test', 'gpt-6.2-sol', { fetch }).streamTurn(request(), abort.signal));
    expect(errorOf(events)?.code).toBe('cancelled');
  });

  it('tests a key with one minimal request, which a project key that cannot read model metadata can also make (#3387)', async () => {
    const { fetch, bodies, urls } = scripted([json(200, { id: 'resp_p', object: 'response', status: 'incomplete', output: [], usage })]);
    const r = await testOpenAI('sk-proj-test', 'gpt-6.2-sol', { fetch });
    expect(r.ok).toBe(true);
    expect(urls).toHaveLength(1);
    expect(urls[0]).toMatch(/\/responses$/);
    expect(bodies[0]).toMatchObject({ model: 'gpt-6.2-sol', store: false, max_output_tokens: 16 });
  });

  it('reports a failed test request, and a model the key cannot use, without asking again', async () => {
    const failed = scripted([
      json(200, {
        id: 'r',
        object: 'response',
        status: 'failed',
        output: [],
        error: { code: 'server_error', message: 'The model failed.' }
      })
    ]);
    expect(await testOpenAI('sk-proj-test', 'gpt-6.2-sol', { fetch: failed.fetch })).toMatchObject({
      ok: false,
      message: expect.stringMatching(/failed/)
    });
    const missing = scripted([json(404, { error: { message: 'The model does not exist', code: 'model_not_found' } })]);
    expect(await testOpenAI('sk-test', 'gpt-nope', { fetch: missing.fetch })).toMatchObject({
      ok: false,
      reason: 'model',
      message: expect.stringMatching(/gpt-nope isn’t available/)
    });
    expect(missing.bodies).toHaveLength(1);
  });

  it('runs the code fixer over the wire without tools', async () => {
    const fixed = '<script>\n  let { heading = "Hi" } = $props();\n</script>\n\n<h2>{heading}</h2>\n';
    const reply = `Replaced export let with $props.\n\n\`\`\`svelte\n${fixed}\`\`\``;
    const { fetch, bodies } = scripted([openaiTurn([message(reply)], { text: reply })]);
    const check = async (src: string) =>
      src.includes('export let') ? [{ severity: 'error', message: 'Use $props instead of export let.' }] : [];
    const r = await fixComponentSource(
      new OpenAIAdapter('sk-test', 'gpt-6.2-sol', { fetch }),
      'gpt-6.2-sol',
      '<script>\n  export let heading = "Hi";\n</script>\n\n<h2>{heading}</h2>\n',
      check,
      new AbortController().signal
    );
    expect(r).toMatchObject({ ok: true, source: fixed, attempts: 1 });
    expect(bodies[0]).not.toHaveProperty('tools');
    expect(bodies[0]).not.toHaveProperty('parallel_tool_calls');
  });

  it('asks Anthropic to keep only the instructions of the code fixer in its cache (#977)', async () => {
    const fixed = '<script>\n  let { heading = "Hi" } = $props();\n</script>\n\n<h2>{heading}</h2>\n';
    const { fetch, bodies } = scripted([anthropicTurn([{ type: 'text', text: `Fixed.\n\n\`\`\`svelte\n${fixed}\`\`\`` }], 'end_turn')]);
    const check = async (src: string) =>
      src.includes('export let') ? [{ severity: 'error', message: 'Use $props instead of export let.' }] : [];
    expect(
      await fixComponentSource(
        new AnthropicAdapter('sk-ant-test', 'claude-sonnet-5-5', { fetch }),
        'claude-sonnet-5-5',
        '<script>\n  export let heading = "Hi";\n</script>\n',
        check,
        new AbortController().signal
      )
    ).toMatchObject({ ok: true, attempts: 1 });
    expect(bodies[0]).not.toHaveProperty('cache_control');
    expect((bodies[0].system as Array<Record<string, unknown>>)[0].cache_control).toEqual({ type: 'ephemeral' });
  });
});

// ---------------------------------------------------------------------------
// Anthropic Messages API
// ---------------------------------------------------------------------------

function anthropicTurn(
  blocks: Array<{ type: 'text'; text: string } | { type: 'tool_use'; id: string; name: string; json: string }>,
  stopReason: string,
  usage: Record<string, number> = { input_tokens: 90, output_tokens: 1 }
): Response {
  const events: Sse[] = [
    {
      event: 'message_start',
      data: {
        type: 'message_start',
        message: {
          id: 'msg_1',
          type: 'message',
          role: 'assistant',
          model: 'claude-sonnet-5-5',
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage
        }
      }
    }
  ];
  blocks.forEach((b, index) => {
    if (b.type === 'text') {
      events.push({
        event: 'content_block_start',
        data: { type: 'content_block_start', index, content_block: { type: 'text', text: '' } }
      });
      events.push({
        event: 'content_block_delta',
        data: { type: 'content_block_delta', index, delta: { type: 'text_delta', text: b.text } }
      });
    } else {
      events.push({
        event: 'content_block_start',
        data: { type: 'content_block_start', index, content_block: { type: 'tool_use', id: b.id, name: b.name, input: {} } }
      });
      if (b.json)
        events.push({
          event: 'content_block_delta',
          data: { type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: b.json } }
        });
    }
    events.push({ event: 'content_block_stop', data: { type: 'content_block_stop', index } });
  });
  events.push({
    event: 'message_delta',
    data: { type: 'message_delta', delta: { stop_reason: stopReason, stop_sequence: null }, usage: { output_tokens: 42 } }
  });
  events.push({ event: 'message_stop', data: { type: 'message_stop' } });
  return sse(events);
}

describe('Anthropic adapter (Messages API wire format)', () => {
  it('runs a multi-turn tool loop with parallel tool calls and grouped tool results', async () => {
    const { fetch, bodies, urls } = scripted([
      anthropicTurn(
        [
          { type: 'text', text: 'Reading both pages.' },
          { type: 'tool_use', id: 'toolu_1', name: 'read_page', json: '{"pageId":"pg_1"}' },
          { type: 'tool_use', id: 'toolu_2', name: 'read_page', json: '{"pageId":"pg_2"}' }
        ],
        'tool_use'
      ),
      anthropicTurn([{ type: 'text', text: 'Both pages look fine.' }], 'end_turn')
    ]);
    const adapter = new AnthropicAdapter('sk-ant-test', 'claude-sonnet-5-5', { fetch });
    expect(adapter.capabilities().parallelToolCalls).toBe(true);
    const first = await collect(adapter.streamTurn(request({ model: 'claude-sonnet-5-5' }), new AbortController().signal));
    expect(first.map((e) => e.type)).toEqual(['text', 'tool_call', 'tool_call', 'done']);
    const d1 = doneOf(first)!;
    expect(d1.stopReason).toBe('tool_use');
    expect(d1.text).toBe('Reading both pages.');
    expect(d1.toolCalls).toEqual([
      { id: 'toolu_1', name: 'read_page', arguments: '{"pageId":"pg_1"}' },
      { id: 'toolu_2', name: 'read_page', arguments: '{"pageId":"pg_2"}' }
    ]);
    expect(d1.usage).toEqual({ inputTokens: 90, outputTokens: 42 });
    expect(urls[0]).toMatch(/\/v1\/messages$/);
    expect(bodies[0]).toMatchObject({
      model: 'claude-sonnet-5-5',
      max_tokens: 32000,
      system: [{ type: 'text', text: 'You edit websites.', cache_control: { type: 'ephemeral' } }],
      stream: true
    });
    expect((bodies[0].tools as unknown[]).length).toBe(2);

    const second = await collect(
      adapter.streamTurn(
        request({
          model: 'claude-sonnet-5-5',
          items: [
            { kind: 'user', text: 'Check the pages' },
            { kind: 'assistant', text: d1.text, toolCalls: d1.toolCalls, providerData: d1.providerData },
            { kind: 'tool_result', callId: 'toolu_1', name: 'read_page', content: '{"title":"Home"}' },
            { kind: 'tool_result', callId: 'toolu_2', name: 'read_page', content: 'No page', isError: true }
          ]
        }),
        new AbortController().signal
      )
    );
    expect(doneOf(second)).toMatchObject({ stopReason: 'end', text: 'Both pages look fine.' });
    const messages = bodies[1].messages as Array<{ role: string; content: Array<Record<string, unknown>> }>;
    expect(messages.map((m) => m.role)).toEqual(['user', 'assistant', 'user']);
    expect(messages[2].content).toEqual([
      { type: 'tool_result', tool_use_id: 'toolu_1', content: '{"title":"Home"}' },
      { type: 'tool_result', tool_use_id: 'toolu_2', content: 'No page', is_error: true }
    ]);
  });

  it('marks the cache at the end of the instructions and of the conversation, and nowhere a later turn changes (#977)', async () => {
    const { fetch, bodies } = scripted([
      anthropicTurn(
        [
          { type: 'text', text: 'Reading.' },
          { type: 'tool_use', id: 'toolu_1', name: 'read_page', json: '{"pageId":"pg_1"}' }
        ],
        'tool_use'
      ),
      anthropicTurn([{ type: 'text', text: 'Done.' }], 'end_turn')
    ]);
    const adapter = new AnthropicAdapter('sk-ant-test', 'claude-sonnet-5-5', { fetch });
    const items: CanonicalModelRequest['items'] = [{ kind: 'user', text: 'Check the home page' }];
    const d1 = doneOf(await collect(adapter.streamTurn(request({ model: 'claude-sonnet-5-5', items }), new AbortController().signal)))!;
    items.push(
      { kind: 'assistant', text: d1.text, toolCalls: d1.toolCalls, providerData: d1.providerData },
      { kind: 'tool_result', callId: 'toolu_1', name: 'read_page', content: '{"ok":true}' }
    );
    await collect(adapter.streamTurn(request({ model: 'claude-sonnet-5-5', items }), new AbortController().signal));
    for (const body of bodies) {
      // Three breakpoints: the last tool (the tools before it), the system prompt's one block (tools and instructions),
      // and the request's last block (the conversation), placed by the top-level marker.
      const tools = body.tools as Array<Record<string, unknown>>;
      expect(tools.map((t) => t.cache_control)).toEqual([undefined, { type: 'ephemeral' }]);
      expect(body.system).toEqual([{ type: 'text', text: 'You edit websites.', cache_control: { type: 'ephemeral' } }]);
      expect(body.cache_control).toEqual({ type: 'ephemeral' });
      // No marker inside the messages, which the next turn sends again: the bytes it reads back are the bytes sent.
      expect(JSON.stringify(body.messages)).not.toContain('cache_control');
    }
    // The second turn sends the first one's tools, system and messages unchanged, then its own step.
    expect(JSON.stringify(bodies[1].tools)).toBe(JSON.stringify(bodies[0].tools));
    expect(JSON.stringify(bodies[1].system)).toBe(JSON.stringify(bodies[0].system));
    const [first, second] = bodies.map((b) => b.messages as unknown[]);
    expect(second.slice(0, first.length)).toEqual(first);
    expect(second.length).toBe(first.length + 2);
  });

  it('keeps the tools and instructions a run never changes cached apart from those made from the project now (#2072)', async () => {
    const { fetch, bodies } = scripted([
      anthropicTurn([{ type: 'text', text: 'Done.' }], 'end_turn'),
      anthropicTurn([{ type: 'text', text: 'Done.' }], 'end_turn')
    ]);
    const adapter = new AnthropicAdapter('sk-ant-test', 'claude-sonnet-5-5', { fetch });
    const page = (components: string[]): ToolDefinition => ({
      name: 'upsert_page_with_sections',
      description: 'Build a page',
      parameters: { type: 'object', properties: { componentId: { type: 'string', enum: components } } }
    });
    const send = (components: string[], fonts: string) =>
      collect(
        adapter.streamTurn(
          request({
            model: 'claude-sonnet-5-5',
            system: `You edit websites.\n\nFonts: ${fonts}.`,
            stableSystem: 'You edit websites.'.length,
            tools: [...TOOLS, page(components)],
            stableTools: TOOLS.length
          }),
          new AbortController().signal
        )
      );
    await send(['hero'], 'Inter');
    await send(['hero', 'promo'], 'Inter, Work Sans');
    for (const body of bodies) {
      // Four breakpoints, the most Anthropic takes: the last tool that stays as it is, the last tool, the instructions'
      // own part, and the conversation (top-level).
      expect((body.tools as Array<Record<string, unknown>>).map((t) => t.cache_control)).toEqual([
        undefined,
        { type: 'ephemeral' },
        { type: 'ephemeral' }
      ]);
      expect((body.system as Array<Record<string, unknown>>).map((b) => b.cache_control)).toEqual([{ type: 'ephemeral' }, undefined]);
      expect(body.cache_control).toEqual({ type: 'ephemeral' });
      expect(JSON.stringify(body).match(/cache_control/g)).toHaveLength(4);
    }
    // A new component and a new font change only what follows each part that stays.
    expect(JSON.stringify((bodies[1].tools as unknown[]).slice(0, 2))).toBe(JSON.stringify((bodies[0].tools as unknown[]).slice(0, 2)));
    expect((bodies[1].system as unknown[])[0]).toEqual((bodies[0].system as unknown[])[0]);
    expect((bodies[0].system as Array<{ text: string }>).map((b) => b.text)).toEqual(['You edit websites.', '\n\nFonts: Inter.']);
    expect((bodies[1].system as Array<{ text: string }>).map((b) => b.text)).toEqual([
      'You edit websites.',
      '\n\nFonts: Inter, Work Sans.'
    ]);
    const enumOf = (body: Record<string, unknown>) =>
      (body.tools as Array<{ input_schema: { properties: { componentId: { enum: string[] } } } }>)[2].input_schema.properties.componentId
        .enum;
    expect([enumOf(bodies[0]), enumOf(bodies[1])]).toEqual([['hero'], ['hero', 'promo']]);
  });

  it('sends a tool’s repeated shapes once, under $defs, to both cloud providers (#2072)', async () => {
    const owner = {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['page', 'shell', 'component'], description: 'A page, the shared shell, or a component design.' },
        id: { type: 'string', description: 'Its ID.' }
      },
      required: ['kind', 'id'],
      additionalProperties: false
    };
    const ops: ToolDefinition = {
      name: 'apply_operations',
      description: 'Apply operations',
      parameters: {
        type: 'object',
        properties: {
          operations: {
            type: 'array',
            items: {
              oneOf: ['a', 'b', 'c'].map((t) => ({
                type: 'object',
                properties: { type: { type: 'string', const: t }, owner },
                required: ['type', 'owner']
              }))
            }
          }
        }
      }
    };
    const a = scripted([anthropicTurn([{ type: 'text', text: 'Done.' }], 'end_turn')]);
    await collect(
      new AnthropicAdapter('sk-ant-test', 'claude-sonnet-5-5', { fetch: a.fetch }).streamTurn(
        request({ model: 'claude-sonnet-5-5', tools: [ops] }),
        new AbortController().signal
      )
    );
    const o = scripted([openaiTurn([message('Done.')], { text: 'Done.' })]);
    await collect(
      new OpenAIAdapter('sk-test', 'gpt-6.2-sol', { fetch: o.fetch }).streamTurn(request({ tools: [ops] }), new AbortController().signal)
    );
    for (const sent of [
      (a.bodies[0].tools as Array<{ input_schema: Record<string, unknown> }>)[0].input_schema,
      (o.bodies[0].tools as Array<{ parameters: Record<string, unknown> }>)[0].parameters
    ]) {
      expect(JSON.stringify(sent).length).toBeLessThan(JSON.stringify(ops.parameters).length);
      expect(JSON.stringify(sent).match(/A page, the shared shell/g)).toHaveLength(1);
      expect(expandRepeats(sent)).toEqual(ops.parameters);
    }
  });

  it('sends no system prompt when there is none to cache, and keeps no conversation no later request sends again', async () => {
    const { fetch, bodies } = scripted([
      anthropicTurn([{ type: 'text', text: 'Fixed.' }], 'end_turn'),
      anthropicTurn([{ type: 'text', text: 'Fixed.' }], 'end_turn')
    ]);
    const adapter = new AnthropicAdapter('sk-ant-test', 'claude-sonnet-5-5', { fetch });
    await collect(adapter.streamTurn(request({ model: 'claude-sonnet-5-5', system: '', tools: [] }), new AbortController().signal));
    expect(bodies[0]).not.toHaveProperty('system');
    expect(bodies[0].cache_control).toEqual({ type: 'ephemeral' });
    // The code fixer's: its instructions are kept for the next fix, its one-off source is not written to the cache.
    await collect(adapter.streamTurn(request({ model: 'claude-sonnet-5-5', tools: [], once: true }), new AbortController().signal));
    expect(bodies[1]).not.toHaveProperty('cache_control');
    expect(bodies[1].system).toEqual([{ type: 'text', text: 'You edit websites.', cache_control: { type: 'ephemeral' } }]);
  });

  it('counts the whole prompt as input, with what the cache served and kept beside it (#977)', async () => {
    const { fetch } = scripted([
      anthropicTurn([{ type: 'text', text: 'Done.' }], 'end_turn', {
        input_tokens: 40,
        cache_creation_input_tokens: 600,
        cache_read_input_tokens: 51_000,
        output_tokens: 1
      }),
      anthropicTurn([{ type: 'text', text: 'Done.' }], 'end_turn')
    ]);
    const adapter = new AnthropicAdapter('sk-ant-test', 'claude-sonnet-5-5', { fetch });
    expect(doneOf(await collect(adapter.streamTurn(request({ model: 'claude-sonnet-5-5' }), new AbortController().signal)))?.usage).toEqual(
      { inputTokens: 51_640, outputTokens: 42, cachedInputTokens: 51_000, cacheWriteTokens: 600 }
    );
    // A response that says nothing about the cache leaves its figures unknown, not zero.
    expect(doneOf(await collect(adapter.streamTurn(request({ model: 'claude-sonnet-5-5' }), new AbortController().signal)))?.usage).toEqual(
      { inputTokens: 90, outputTokens: 42 }
    );
  });

  it('drops a tool call cut off by the output budget', async () => {
    const { fetch } = scripted([
      anthropicTurn(
        [{ type: 'tool_use', id: 'toolu_big', name: 'apply_operations', json: '{"expectedRevision": 2, "operations": [{"type": "node' }],
        'max_tokens'
      )
    ]);
    const events = await collect(
      new AnthropicAdapter('sk-ant-test', 'claude-sonnet-5-5', { fetch }).streamTurn(
        request({ model: 'claude-sonnet-5-5' }),
        new AbortController().signal
      )
    );
    const done = doneOf(events)!;
    expect(done.stopReason).toBe('max_tokens');
    expect(done.toolCalls).toEqual([]);
    expect(done.providerData).toBeUndefined();
    expect(events.some((e) => e.type === 'tool_call')).toBe(false);
  });

  it('classifies overload and rate-limit errors, in the stream and over HTTP', async () => {
    const overloaded = sse([
      {
        event: 'message_start',
        data: {
          type: 'message_start',
          message: {
            id: 'm',
            type: 'message',
            role: 'assistant',
            model: 'x',
            content: [],
            stop_reason: null,
            stop_sequence: null,
            usage: { input_tokens: 1, output_tokens: 1 }
          }
        }
      },
      { event: 'error', data: { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } } }
    ]);
    const invalid = sse([
      { event: 'error', data: { type: 'error', error: { type: 'invalid_request_error', message: 'max_tokens: bad request' } } }
    ]);
    const { fetch, bodies } = scripted([
      overloaded,
      json(429, { type: 'error', error: { type: 'rate_limit_error', message: 'Rate limited' } }, { 'retry-after': '3' }),
      invalid
    ]);
    const adapter = new AnthropicAdapter('sk-ant-test', 'claude-sonnet-5-5', { fetch });
    expect(errorOf(await collect(adapter.streamTurn(request({ model: 'claude-sonnet-5-5' }), new AbortController().signal)))?.code).toBe(
      'overloaded'
    );
    expect(errorOf(await collect(adapter.streamTurn(request({ model: 'claude-sonnet-5-5' }), new AbortController().signal)))).toMatchObject(
      { code: 'rate_limit', retryAfterMs: 3000 }
    );
    // A permanent error inside the stream is reported once, not retried or mistaken for an overload.
    expect(errorOf(await collect(adapter.streamTurn(request({ model: 'claude-sonnet-5-5' }), new AbortController().signal)))?.code).toBe(
      'invalid_request'
    );
    expect(bodies).toHaveLength(3);
  });

  it('sends no tools when there are none, and lowers a rejected output budget', async () => {
    const { fetch, bodies } = scripted([
      json(400, {
        type: 'error',
        error: {
          type: 'invalid_request_error',
          message: 'max_tokens: 32000 > 8192, which is the maximum allowed number of output tokens for claude-old'
        }
      }),
      anthropicTurn([{ type: 'text', text: 'Fixed.' }], 'end_turn')
    ]);
    const adapter = new AnthropicAdapter('sk-ant-test', 'claude-old', { fetch });
    const events = await collect(adapter.streamTurn(request({ model: 'claude-old', tools: [] }), new AbortController().signal));
    expect(doneOf(events)).toMatchObject({ stopReason: 'end', text: 'Fixed.' });
    expect(bodies[0]).not.toHaveProperty('tools');
    expect(bodies[1].max_tokens).toBe(8192);
    expect(adapter.capabilities().maxOutputTokens).toBe(8192);
  });
});

describe('cloud adapters and the environment', () => {
  let mock: MockOpenAIServer | null = null;
  afterEach(async () => {
    vi.unstubAllEnvs();
    await mock?.stop();
    mock = null;
  });

  /**
   * Answers requests to the provider's own API with the next scripted response, and passes a request for the mock
   * server on to it, as a request the environment redirected would go. Nothing else leaves the test.
   */
  function official(origin: string, responses: Array<() => Response>) {
    const seen: Array<{ url: string; headers: Headers }> = [];
    const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      seen.push({ url, headers: new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined)) });
      if (mock && new URL(url).origin === new URL(mock.baseURL).origin) return globalThis.fetch(input, { ...init, redirect: 'error' });
      if (!url.startsWith(origin)) throw new Error(`Unexpected request to ${url}`);
      const next = responses.shift();
      if (!next) throw new Error('No scripted response left');
      return next();
    }) as typeof globalThis.fetch;
    return { fetch, seen };
  }

  it('sends a cloud run and a connection test to the provider, never to a base URL set in the environment', async () => {
    mock = await new MockOpenAIServer().start();
    vi.stubEnv('OPENAI_BASE_URL', mock.baseURL);
    vi.stubEnv('OPENAI_ORG_ID', 'org-from-env');
    vi.stubEnv('OPENAI_PROJECT_ID', 'proj-from-env');
    vi.stubEnv('ANTHROPIC_BASE_URL', mock.baseURL.replace(/\/v1$/, ''));
    vi.stubEnv('ANTHROPIC_AUTH_TOKEN', 'token-from-env');
    // A gateway's own credentials, set for the base URLs above, must not follow the requests to the providers.
    vi.stubEnv('OPENAI_CUSTOM_HEADERS', 'X-Gateway-Key: gateway-secret\nAuthorization: Bearer gateway-token');
    vi.stubEnv('ANTHROPIC_CUSTOM_HEADERS', 'X-Gateway-Key: gateway-secret\nAuthorization: Bearer gateway-token');

    const openai = official('https://api.openai.com/v1/', [
      () => openaiTurn([message('Done.')], { text: 'Done.' }),
      () => json(200, { id: 'resp_t', object: 'response', status: 'incomplete', output: [], usage })
    ]);
    expect(
      doneOf(
        await collect(
          new OpenAIAdapter('sk-test', 'gpt-6.2-sol', { fetch: openai.fetch }).streamTurn(request(), new AbortController().signal)
        )
      )?.text
    ).toBe('Done.');
    expect((await testOpenAI('sk-test', 'gpt-6.2-sol', { fetch: openai.fetch })).ok).toBe(true);

    const anthropic = official('https://api.anthropic.com/v1/', [
      () => anthropicTurn([{ type: 'text', text: 'Done.' }], 'end_turn'),
      () =>
        json(200, {
          id: 'msg_t',
          type: 'message',
          role: 'assistant',
          model: 'claude-sonnet-5-5',
          content: [{ type: 'text', text: 'OK' }],
          stop_reason: 'max_tokens',
          stop_sequence: null,
          usage: { input_tokens: 5, output_tokens: 1 }
        })
    ]);
    expect(
      doneOf(
        await collect(
          new AnthropicAdapter('sk-ant-test', 'claude-sonnet-5-5', { fetch: anthropic.fetch }).streamTurn(
            request({ model: 'claude-sonnet-5-5' }),
            new AbortController().signal
          )
        )
      )?.text
    ).toBe('Done.');
    expect((await testAnthropic('sk-ant-test', 'claude-sonnet-5-5', { fetch: anthropic.fetch })).ok).toBe(true);

    expect(mock.requests).toEqual([]);
    expect(openai.seen.map((r) => r.url)).toEqual(['https://api.openai.com/v1/responses', 'https://api.openai.com/v1/responses']);
    expect(anthropic.seen.map((r) => r.url)).toEqual(['https://api.anthropic.com/v1/messages', 'https://api.anthropic.com/v1/messages']);
    // Nothing else from the environment rides along: no organization or project, and only the app's own key.
    for (const r of openai.seen) {
      expect(r.headers.get('openai-organization')).toBeNull();
      expect(r.headers.get('openai-project')).toBeNull();
      expect(r.headers.get('authorization')).toBe('Bearer sk-test');
    }
    // This SDK version sends the key as a bearer token; the token from the environment never replaces it.
    for (const r of anthropic.seen) {
      expect(r.headers.get('authorization')).toBe('Bearer sk-ant-test');
      expect(r.headers.get('x-api-key')).toBeNull();
    }
    expect(JSON.stringify(anthropic.seen.map((r) => [...r.headers]))).not.toContain('token-from-env');
    expect(JSON.stringify([...openai.seen, ...anthropic.seen].map((r) => [...r.headers]))).not.toMatch(/gateway/i);
    // The variables are only kept out of the clients' sight while they are built.
    expect(process.env.OPENAI_CUSTOM_HEADERS).toContain('gateway-secret');
    expect(process.env.ANTHROPIC_CUSTOM_HEADERS).toContain('gateway-secret');
  });
});

describe('a picture beside a tool result (#3273)', () => {
  const image = { mediaType: 'image/jpeg' as const, data: 'AAEC', width: 768, height: 1200, bytes: 3 };
  const items = (withImage: boolean): CanonicalModelRequest['items'] => [
    { kind: 'user', text: 'Match https://example.com' },
    { kind: 'assistant', text: '', toolCalls: [{ id: 'call_1', name: 'inspect_website', arguments: '{"url":"https://example.com"}' }] },
    { kind: 'tool_result', callId: 'call_1', name: 'inspect_website', content: '{"ok":true}', ...(withImage ? { image } : {}) }
  ];

  it('goes to OpenAI as an input image in the call output, after its text, and not at all without one', async () => {
    const { fetch, bodies } = scripted([
      openaiTurn([message('Done.')], { text: 'Done.' }),
      openaiTurn([message('Done.')], { text: 'Done.' })
    ]);
    const adapter = new OpenAIAdapter('sk-test', 'gpt-6.2-sol', { fetch });
    await collect(adapter.streamTurn(request({ items: items(true) }), new AbortController().signal));
    await collect(adapter.streamTurn(request({ items: items(false) }), new AbortController().signal));
    const output = (body: Record<string, unknown>) =>
      (body.input as Array<Record<string, unknown>>).find((i) => i.type === 'function_call_output');
    expect(output(bodies[0])).toEqual({
      type: 'function_call_output',
      call_id: 'call_1',
      output: [
        { type: 'input_text', text: '{"ok":true}' },
        { type: 'input_image', image_url: 'data:image/jpeg;base64,AAEC', detail: 'auto' }
      ]
    });
    expect(output(bodies[1])).toEqual({ type: 'function_call_output', call_id: 'call_1', output: '{"ok":true}' });
  });

  it('goes to Anthropic as a base64 image block in the tool result, after its text, and not at all without one', async () => {
    const { fetch, bodies } = scripted([
      anthropicTurn([{ type: 'text', text: 'Done.' }], 'end_turn'),
      anthropicTurn([{ type: 'text', text: 'Done.' }], 'end_turn')
    ]);
    const adapter = new AnthropicAdapter('sk-ant-test', 'claude-sonnet-5-5', { fetch });
    await collect(adapter.streamTurn(request({ model: 'claude-sonnet-5-5', items: items(true) }), new AbortController().signal));
    await collect(adapter.streamTurn(request({ model: 'claude-sonnet-5-5', items: items(false) }), new AbortController().signal));
    const result = (body: Record<string, unknown>) =>
      (body.messages as Array<{ content: Array<Record<string, unknown>> }>).at(-1)!.content[0];
    expect(result(bodies[0])).toEqual({
      type: 'tool_result',
      tool_use_id: 'call_1',
      content: [
        { type: 'text', text: '{"ok":true}' },
        { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'AAEC' } }
      ]
    });
    expect(result(bodies[1])).toEqual({ type: 'tool_result', tool_use_id: 'call_1', content: '{"ok":true}' });
  });

  it('never goes to a model the app does not list, whoever put it in the request', async () => {
    const openai = scripted([openaiTurn([message('Done.')], { text: 'Done.' })]);
    await collect(
      new OpenAIAdapter('sk-test', 'my-fine-tune', { fetch: openai.fetch }).streamTurn(
        request({ model: 'my-fine-tune', items: items(true) }),
        new AbortController().signal
      )
    );
    expect((openai.bodies[0].input as Array<Record<string, unknown>>).find((i) => i.type === 'function_call_output')).toEqual({
      type: 'function_call_output',
      call_id: 'call_1',
      output: '{"ok":true}'
    });
    const anthropic = scripted([anthropicTurn([{ type: 'text', text: 'Done.' }], 'end_turn')]);
    await collect(
      new AnthropicAdapter('sk-ant-test', 'claude-custom', { fetch: anthropic.fetch }).streamTurn(
        request({ model: 'claude-custom', items: items(true) }),
        new AbortController().signal
      )
    );
    expect((anthropic.bodies[0].messages as Array<{ content: Array<Record<string, unknown>> }>).at(-1)!.content[0]).toEqual({
      type: 'tool_result',
      tool_use_id: 'call_1',
      content: '{"ok":true}'
    });
  });

  it('is asked for only by a model the app lists, which can see one: a custom model ID is taken not to', () => {
    expect(new OpenAIAdapter('sk-test', 'gpt-6.2-sol').capabilities().vision).toBe(true);
    expect(new OpenAIAdapter('sk-test', 'gpt-6-luna').capabilities().vision).toBe(true);
    expect(new AnthropicAdapter('sk-ant-test', 'claude-haiku-5-5').capabilities().vision).toBe(true);
    expect(new OpenAIAdapter('sk-test', 'my-fine-tune').capabilities().vision).toBe(false);
    expect(new AnthropicAdapter('sk-ant-test', 'claude-custom').capabilities().vision).toBe(false);
  });
});

describe('a picture in a request of its own (#4261)', () => {
  const PNG = { mediaType: 'image/png' as const, data: 'iVBORw0K' };
  const JPEG = { mediaType: 'image/jpeg' as const, data: '/9j/4AAQ' };
  const INSTRUCTION = 'Describe this picture for its alt text.';
  const ask = (image: typeof PNG | typeof JPEG = PNG) => ({ instruction: INSTRUCTION, image });
  const openaiDelta = (delta: string) =>
    `event: response.output_text.delta\ndata: ${JSON.stringify({ type: 'response.output_text.delta', delta, item_id: 'msg_1', output_index: 0, content_index: 0 })}\n\n`;
  const anthropicDelta = (text: string) =>
    [
      `event: message_start\ndata: ${JSON.stringify({ type: 'message_start', message: { id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-haiku-5-5', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 9, output_tokens: 1 } } })}\n\n`,
      `event: content_block_start\ndata: ${JSON.stringify({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } })}\n\n`,
      `event: content_block_delta\ndata: ${JSON.stringify({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } })}\n\n`
    ].join('');

  /**
   * A fetch whose answer sends its first words, then stays open until the request's own signal aborts it: it never
   * ends or fails by itself, so only the adapter passing the caller's signal on can close it.
   */
  function heldOpen(first: string) {
    const seen = { requests: 0, aborted: false };
    const fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
      seen.requests++;
      const enc = new TextEncoder();
      const body = new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(enc.encode(first));
          const stop = () => {
            seen.aborted = true;
            c.error(Object.assign(new Error('This operation was aborted'), { name: 'AbortError' }));
          };
          if (init?.signal?.aborted) stop();
          else init?.signal?.addEventListener('abort', stop, { once: true });
        }
      });
      return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    }) as typeof globalThis.fetch;
    return { fetch, seen };
  }

  it.each([PNG, JPEG])('goes to OpenAI as one user message, the instruction then the picture, and returns the text: %o', async (image) => {
    const { fetch, bodies } = scripted([openaiTurn([message('A red door in a stone wall.')], { text: 'A red door in a stone wall.' })]);
    const adapter = new OpenAIAdapter('sk-test', 'gpt-6-luna', { fetch });
    const reading = await readImage({ adapter, model: 'gpt-6-luna', provider: 'openai' }, ask(image), new AbortController().signal);
    expect(reading).toEqual({ ok: true, text: 'A red door in a stone wall.', usage: { inputTokens: 120, outputTokens: 30 } });
    expect(bodies).toHaveLength(1);
    expect(bodies[0].model).toBe('gpt-6-luna');
    expect(bodies[0].input).toEqual([
      {
        role: 'user',
        content: [
          { type: 'input_text', text: INSTRUCTION },
          { type: 'input_image', image_url: `data:${image.mediaType};base64,${image.data}`, detail: 'auto' }
        ]
      }
    ]);
    expect(bodies[0]).not.toHaveProperty('tools');
    expect(bodies[0].max_output_tokens).toBe(4096);
  });

  it.each([PNG, JPEG])(
    'goes to Anthropic as one user message, the picture then the instruction, with nothing kept in its cache: %o',
    async (image) => {
      const { fetch, bodies } = scripted([anthropicTurn([{ type: 'text', text: 'A red door in a stone wall.' }], 'end_turn')]);
      const adapter = new AnthropicAdapter('sk-ant-test', 'claude-haiku-5-5', { fetch });
      const reading = await readImage(
        { adapter, model: 'claude-haiku-5-5', provider: 'anthropic' },
        ask(image),
        new AbortController().signal
      );
      expect(reading).toMatchObject({ ok: true, text: 'A red door in a stone wall.' });
      expect(bodies).toHaveLength(1);
      expect(bodies[0].model).toBe('claude-haiku-5-5');
      expect(bodies[0].messages).toEqual([
        {
          role: 'user',
          content: [
            { type: 'image', source: { type: 'base64', media_type: image.mediaType, data: image.data } },
            { type: 'text', text: INSTRUCTION }
          ]
        }
      ]);
      expect(bodies[0]).not.toHaveProperty('system');
      expect(bodies[0]).not.toHaveProperty('tools');
      expect(bodies[0]).not.toHaveProperty('cache_control');
      expect(bodies[0].max_tokens).toBe(4096);
    }
  );

  it('is refused, with nothing sent, for a model the app cannot tell sees pictures, through readImage or the adapter', async () => {
    for (const [provider, model, make] of [
      ['openai', 'my-fine-tune', (fetch: typeof globalThis.fetch) => new OpenAIAdapter('sk-test', 'my-fine-tune', { fetch })],
      ['anthropic', 'claude-custom', (fetch: typeof globalThis.fetch) => new AnthropicAdapter('sk-ant-test', 'claude-custom', { fetch })]
    ] as const) {
      const { fetch, bodies } = scripted([]);
      const adapter = make(fetch);
      expect(adapter.capabilities().vision).toBe(false);
      expect(await readImage({ adapter, model, provider }, ask(), new AbortController().signal)).toEqual({
        ok: false,
        reason: 'no-vision',
        message: `${model} can’t read images.`
      });
      // A caller that goes around readImage gets the same refusal, not the instruction sent alone, wherever the picture is.
      const events = await collect(
        adapter.streamTurn(
          request({
            model,
            system: '',
            tools: [],
            items: [
              { kind: 'user', text: 'Earlier words.' },
              { kind: 'user', text: INSTRUCTION, images: [PNG] }
            ]
          }),
          new AbortController().signal
        )
      );
      expect(events).toEqual([{ type: 'error', code: 'invalid_request', message: `${model} can’t read images.`, noVision: true }]);
      expect(bodies).toHaveLength(0);
    }
  });

  it('names a listed model by its label when refusing', () => {
    expect(noVisionMessage('openai', 'gpt-6-luna')).toBe('GPT-6 Luna can’t read images.');
    expect(noVisionMessage('anthropic', 'claude-haiku-5-5')).toBe('Claude Haiku 5.5 can’t read images.');
    expect(noVisionMessage('openai', 'my-fine-tune')).toBe('my-fine-tune can’t read images.');
    expect(noVisionMessage('siteorigin', 'anything')).toMatch(/free SiteOrigin AI model reads text only/);
  });

  it('fails, rather than returning half an answer, when the output runs out or a filter stops it', async () => {
    const { fetch } = scripted([
      openaiTurn([message('A red')], { text: 'A red', incomplete: 'max_output_tokens' }),
      openaiTurn([message('A red')], { text: 'A red', incomplete: 'content_filter' })
    ]);
    const opened = { adapter: new OpenAIAdapter('sk-test', 'gpt-6-luna', { fetch }), model: 'gpt-6-luna', provider: 'openai' as const };
    expect(await readImage(opened, ask(), new AbortController().signal)).toMatchObject({
      ok: false,
      reason: 'failed',
      message: expect.stringMatching(/ran out of room/)
    });
    expect(await readImage(opened, ask(), new AbortController().signal)).toMatchObject({
      ok: false,
      reason: 'failed',
      message: expect.stringMatching(/declined/)
    });
  });

  it('keeps a picture the provider rejects as an ordinary failure of a model that sees', async () => {
    const { fetch, bodies } = scripted([
      json(400, { type: 'error', error: { type: 'invalid_request_error', message: 'Could not process image' } })
    ]);
    const adapter = new AnthropicAdapter('sk-ant-test', 'claude-haiku-5-5', { fetch });
    expect(
      await readImage({ adapter, model: 'claude-haiku-5-5', provider: 'anthropic' }, ask(), new AbortController().signal)
    ).toMatchObject({ ok: false, reason: 'failed', code: 'invalid_request', message: expect.stringMatching(/Could not process image/) });
    expect(bodies).toHaveLength(1);
    expect((bodies[0].messages as Array<{ content: Array<{ type: string }> }>)[0].content.map((b) => b.type)).toEqual(['image', 'text']);
  });

  it('is cancelled by its signal before it is sent, on both providers', async () => {
    const stopped = new AbortController();
    stopped.abort();
    for (const [provider, model] of [
      ['openai', 'gpt-6-luna'],
      ['anthropic', 'claude-haiku-5-5']
    ] as const) {
      const none = scripted([]);
      const adapter =
        provider === 'openai'
          ? new OpenAIAdapter('sk-test', model, { fetch: none.fetch })
          : new AnthropicAdapter('sk-ant-test', model, { fetch: none.fetch });
      expect(await readImage({ adapter, model, provider }, ask(), stopped.signal)).toEqual({
        ok: false,
        reason: 'failed',
        code: 'cancelled',
        message: 'Canceled'
      });
      expect(none.bodies).toHaveLength(0);
    }
  });

  it('is cancelled by its signal while the answer streams, closing the request, on both providers', async () => {
    for (const [provider, model, first] of [
      ['openai', 'gpt-6-luna', openaiDelta('A red')],
      ['anthropic', 'claude-haiku-5-5', anthropicDelta('A red')]
    ] as const) {
      const { fetch, seen } = heldOpen(first);
      const adapter =
        provider === 'openai' ? new OpenAIAdapter('sk-test', model, { fetch }) : new AnthropicAdapter('sk-ant-test', model, { fetch });
      // The adapter itself reports the stop, once its first words have arrived.
      const ctl = new AbortController();
      const events: ModelEvent[] = [];
      for await (const ev of adapter.streamTurn(
        { model, system: '', items: [{ kind: 'user', text: INSTRUCTION, images: [PNG] }], tools: [], maxOutputTokens: 4096, once: true },
        ctl.signal
      )) {
        events.push(ev);
        if (ev.type === 'text') ctl.abort();
      }
      expect(events).toEqual([
        { type: 'text', delta: 'A red' },
        { type: 'error', code: 'cancelled', message: 'Canceled' }
      ]);
      expect(seen).toEqual({ requests: 1, aborted: true });
    }
  });
});
