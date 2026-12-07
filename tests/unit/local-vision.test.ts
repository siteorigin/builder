/**
 * Pictures for local models that take them (#3864): what the server reports about the loaded model, or else its
 * profile, decides; a tool result's picture goes as a Chat Completions image part, after the whole batch of native
 * results or inside a constrained-JSON result, and a model that takes none gets text alone, through the adapter and
 * through a real run of inspect_website.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AiEvent, ChatContext } from '@shared/api';
import { createStarterState } from '@catalogue/starters';
import { Orchestrator } from '@agent/orchestrator';
import { discoverLocalContext, LocalAdapter, openLocalAdapter, type LocalAdapterOptions, type LocalEndpoint } from '@agent/local';
import { localModelProfile } from '@agent/models';
import { readImage } from '@agent/read-image';
import type { CanonicalItem, CanonicalModelRequest, ModelEvent, ToolDefinition, ToolImage } from '@agent/types';
import type { WebsiteDesign, WebsitePageResult } from '@shared/website-design';
import { ProjectSession } from '../../src/main/project/session';
import { createWebPageHost } from '../../src/main/web-page/host';
import { envelopeReply, MockOpenAIServer, renderStrictTemplate, textReply, toolCallReply } from './mock-openai-server';

const TOOLS: ToolDefinition[] = [
  {
    name: 'read_page',
    description: 'Read a page',
    parameters: { type: 'object', properties: { pageId: { type: 'string' } }, required: ['pageId'] }
  }
];
const IMAGE: ToolImage = { mediaType: 'image/jpeg', data: '/9j/AAEC', width: 768, height: 1558, bytes: 6 };
const DATA_URI = 'data:image/jpeg;base64,/9j/AAEC';

let server: MockOpenAIServer;
const dirs: string[] = [];
beforeEach(async () => {
  server = await new MockOpenAIServer().start();
});
afterEach(async () => {
  await server.stop();
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

const chats = () => server.requests.filter((r) => r.method === 'POST' && r.url.endsWith('/chat/completions'));
const adapter = (endpoint: Partial<LocalEndpoint> = {}, opts: LocalAdapterOptions = {}) =>
  new LocalAdapter({ baseURL: server.baseURL, model: 'test-model', ...endpoint }, opts);
async function send(a: LocalAdapter, items: CanonicalItem[]) {
  const req: CanonicalModelRequest = { model: 'test-model', system: 'You edit websites.', items, tools: TOOLS, maxOutputTokens: 4000 };
  const out: ModelEvent[] = [];
  for await (const ev of a.streamTurn(req, new AbortController().signal)) out.push(ev);
  return out;
}
/** Every image part anywhere in a chat request's messages. */
const imageParts = (body: Record<string, any>): unknown[] =>
  (body.messages as Array<{ content: unknown }>).flatMap((m) =>
    Array.isArray(m.content) ? m.content.filter((p: { type: string }) => p.type === 'image_url') : []
  );

describe('whether a local model takes pictures', () => {
  it('follows the profile when the server says nothing, and what the server says when it does', () => {
    for (const id of ['qwen3.5:4b', 'Qwen3.5-2B-Q4_K_M.gguf', 'qwen3.5:0.8b']) expect(localModelProfile(id).vision).toBe(true);
    expect(localModelProfile('some-model-q4.gguf').vision).toBeUndefined();
    expect(adapter({ model: 'Qwen3.5-4B-Q4_K_M.gguf' }).capabilities().vision).toBe(true);
    expect(adapter().capabilities().vision).toBe(false);
    // The same weights served without their vision part take none.
    expect(adapter({ model: 'qwen3.5:4b' }, { context: { vision: false } }).capabilities().vision).toBe(false);
    expect(adapter({}, { context: { vision: true } }).capabilities().vision).toBe(true);
  });

  it("reads llama.cpp's /props for its one model, and a listed model's input modalities", async () => {
    server.routes['/props'] = { body: { default_generation_settings: { n_ctx: 4096 }, modalities: { vision: true, audio: false } } };
    expect(await discoverLocalContext({ baseURL: server.baseURL, model: 'test-model' })).toEqual({
      windowTokens: 4096,
      server: 'llama.cpp',
      vision: true
    });
    server.routes['/props'] = { body: { default_generation_settings: { n_ctx: 4096 }, modalities: { vision: false } } };
    expect(await discoverLocalContext({ baseURL: server.baseURL, model: 'test-model' })).toEqual({
      windowTokens: 4096,
      server: 'llama.cpp',
      vision: false
    });
    // /props describes another model when the server lists several.
    server.models = { data: [{ id: 'test-model' }, { id: 'other' }] };
    expect(await discoverLocalContext({ baseURL: server.baseURL, model: 'test-model' })).toEqual({});
    server.models = {
      data: [
        { id: 'test-model', architecture: { input_modalities: ['text', 'image'] } },
        { id: 'other', architecture: { input_modalities: ['text'] } }
      ]
    };
    expect(await discoverLocalContext({ baseURL: server.baseURL, model: 'test-model' })).toEqual({ vision: true });
    expect(await discoverLocalContext({ baseURL: server.baseURL, model: 'other' })).toEqual({ vision: false });
  });

  it('takes no word from a malformed report, so the profile still decides', async () => {
    server.routes['/props'] = { body: { default_generation_settings: { n_ctx: 4096 }, modalities: { vision: 'false' } } };
    expect(await discoverLocalContext({ baseURL: server.baseURL, model: 'test-model' })).toEqual({
      windowTokens: 4096,
      server: 'llama.cpp'
    });
    server.routes = { '/api/ps': { body: { models: [] } }, '/api/show': { body: { capabilities: [null] } } };
    expect(await discoverLocalContext({ baseURL: server.baseURL, model: 'test-model' })).toEqual({});
    server.routes = {};
    server.models = { data: [{ id: 'test-model', architecture: { input_modalities: 'text, image' } }] };
    expect(await discoverLocalContext({ baseURL: server.baseURL, model: 'test-model' })).toEqual({});
    server.routes['/api/v0/models/test-model'] = { body: { id: 'test-model', type: 'embeddings' } };
    expect(await discoverLocalContext({ baseURL: server.baseURL, model: 'test-model' })).toEqual({});
  });

  it('opens a profiled model text-only when the server says it takes no pictures', async () => {
    server.models = { data: [{ id: 'qwen3.5:4b' }] };
    server.routes['/props'] = { body: { default_generation_settings: { n_ctx: 32768 }, modalities: { vision: false } } };
    const opened = await openLocalAdapter({ baseURL: server.baseURL, model: 'qwen3.5:4b' });
    expect('adapter' in opened && opened.adapter.capabilities()).toMatchObject({ contextWindowTokens: 32768, vision: false });
  });

  it("asks Ollama straight away, without waiting on another server's report", async () => {
    server.routes['/props'] = { body: {}, delayMs: 2000 };
    server.routes['/api/ps'] = { body: { models: [] } };
    server.routes['/api/show'] = { body: { capabilities: ['completion', 'vision'] } };
    expect(await discoverLocalContext({ baseURL: server.baseURL, model: 'test-model' }, { timeoutMs: 300 })).toEqual({ vision: true });
  });

  it("reads LM Studio's model type", async () => {
    server.models = { data: [{ id: 'org/model' }] };
    server.routes['/api/v0/models/org%2Fmodel'] = { body: { id: 'org/model', type: 'vlm', loaded_context_length: 8192 } };
    expect(await discoverLocalContext({ baseURL: server.baseURL, model: 'org/model' })).toEqual({
      windowTokens: 8192,
      server: 'lm-studio',
      vision: true
    });
    server.routes['/api/v0/models/org%2Fmodel'] = { body: { id: 'org/model', type: 'llm', loaded_context_length: 8192 } };
    expect(await discoverLocalContext({ baseURL: server.baseURL, model: 'org/model' })).toEqual({
      windowTokens: 8192,
      server: 'lm-studio',
      vision: false
    });
  });

  it("asks Ollama for the chosen model's capabilities, by name, and never sends that as a chat", async () => {
    server.routes['/api/ps'] = { body: { models: [{ name: 'test-model', model: 'test-model', context_length: 4096 }] } };
    server.routes['/api/show'] = { body: { capabilities: ['completion', 'vision', 'tools'] } };
    expect(await discoverLocalContext({ baseURL: server.baseURL, model: 'test-model' })).toEqual({
      windowTokens: 4096,
      server: 'ollama',
      vision: true
    });
    const shown = server.requests.find((r) => r.url === '/api/show')!;
    expect(shown).toMatchObject({ method: 'POST', body: { model: 'test-model' } });
    server.routes['/api/show'] = { body: { capabilities: ['completion', 'tools'] } };
    expect(await discoverLocalContext({ baseURL: server.baseURL, model: 'test-model' })).toEqual({
      windowTokens: 4096,
      server: 'ollama',
      vision: false
    });
    // A model Ollama has not loaded yet still says what it takes.
    server.routes['/api/ps'] = { body: { models: [] } };
    server.routes['/api/show'] = { body: { capabilities: ['completion', 'vision'] } };
    expect(await discoverLocalContext({ baseURL: server.baseURL, model: 'test-model' })).toEqual({ vision: true });
    expect(chats()).toHaveLength(0);
  });

  it('asks nothing of a server that is not Ollama, and opens the adapter with what was found', async () => {
    server.routes['/props'] = { body: { default_generation_settings: { n_ctx: 4096 }, modalities: { vision: true } } };
    const opened = await openLocalAdapter({ baseURL: server.baseURL, model: '' });
    expect('adapter' in opened && opened.adapter.capabilities()).toMatchObject({ contextWindowTokens: 4096, vision: true });
    expect(server.requests.some((r) => r.url === '/api/show')).toBe(false);
  });
});

describe('a picture on the wire', () => {
  const calls = [
    { id: 'aaaaaaaa1', name: 'read_page', arguments: '{"pageId":"one"}' },
    { id: 'aaaaaaaa2', name: 'read_page', arguments: '{"pageId":"two"}' }
  ];
  const batch = (note?: string): CanonicalItem[] => [
    { kind: 'user', text: 'Match the site' },
    { kind: 'assistant', text: '', toolCalls: calls },
    { kind: 'tool_result', callId: 'aaaaaaaa1', name: 'read_page', content: '{"page":"one"}', image: IMAGE },
    { kind: 'tool_result', callId: 'aaaaaaaa2', name: 'read_page', content: '{"page":"two"}' },
    ...(note ? [{ kind: 'user' as const, text: note }] : [])
  ];

  it('follows the whole batch of native results, which keep their text and order', async () => {
    server.script(textReply('Seen.'));
    await send(adapter({ toolMode: 'native' }, { context: { vision: true } }), batch());
    const messages = chats()[0].body.messages;
    expect(messages.map((m: { role: string }) => m.role)).toEqual(['system', 'user', 'assistant', 'tool', 'tool', 'assistant', 'user']);
    expect(messages.slice(3, 5)).toEqual([
      { role: 'tool', tool_call_id: 'aaaaaaaa1', name: 'read_page', content: '{"page":"one"}' },
      { role: 'tool', tool_call_id: 'aaaaaaaa2', name: 'read_page', content: '{"page":"two"}' }
    ]);
    expect(messages.at(-1)).toEqual({
      role: 'user',
      content: [
        { type: 'text', text: 'The picture that result describes:' },
        { type: 'image_url', image_url: { url: DATA_URI } }
      ]
    });
    // A strict template takes it: no result is left without its call, and the roles alternate.
    expect(() => renderStrictTemplate(messages)).not.toThrow();
  });

  it('merges a note that follows into the picture message without losing either', async () => {
    server.script(textReply('Seen.'));
    await send(adapter({ toolMode: 'native' }, { context: { vision: true } }), batch('Go on with the hero.'));
    const last = chats()[0].body.messages.at(-1);
    expect(last).toEqual({
      role: 'user',
      content: [
        { type: 'text', text: 'The picture that result describes:' },
        { type: 'image_url', image_url: { url: DATA_URI } },
        { type: 'text', text: 'Go on with the hero.' }
      ]
    });
  });

  it('goes inside a constrained-JSON result, with the grammar still in place', async () => {
    server.script(envelopeReply('finish', { message: 'Seen.' }));
    await send(adapter({}, { context: { vision: true } }), [
      { kind: 'user', text: 'Match the site' },
      { kind: 'assistant', text: 'Inspecting', toolCalls: [calls[0]] },
      { kind: 'tool_result', callId: 'aaaaaaaa1', name: 'read_page', content: '{"page":"one"}', image: IMAGE }
    ]);
    const body = chats()[0].body;
    expect(body.response_format).toMatchObject({ type: 'json_schema' });
    expect(body.messages.at(-1)).toEqual({
      role: 'user',
      content: [
        { type: 'text', text: 'Result of read_page:\n{"page":"one"}' },
        { type: 'image_url', image_url: { url: DATA_URI } }
      ]
    });
  });

  it('is never sent to a model that takes none, in either mode', async () => {
    server.script(textReply('Read.'), envelopeReply('finish', { message: 'Read.' }));
    await send(adapter({ toolMode: 'native' }), batch());
    await send(adapter(), batch());
    expect(chats()).toHaveLength(2);
    for (const req of chats()) {
      expect(imageParts(req.body)).toEqual([]);
      expect(req.body.messages.every((m: { content: unknown }) => typeof m.content === 'string')).toBe(true);
      expect(JSON.stringify(req.body)).not.toContain('/9j/AAEC');
    }
    const [nativeReq, constrainedReq] = chats().map((r) => r.body.messages as Array<{ role: string; content: string }>);
    expect(nativeReq.filter((m) => m.role === 'tool').map((m) => m.content)).toEqual(['{"page":"one"}', '{"page":"two"}']);
    expect(constrainedReq.some((m) => m.role === 'user' && m.content.includes('Result of read_page:\n{"page":"one"}'))).toBe(true);
  });
});

describe('a picture the server will not take', () => {
  const pictured: CanonicalItem[] = [
    { kind: 'user', text: 'Match the site' },
    { kind: 'assistant', text: 'Inspecting', toolCalls: [{ id: 'aaaaaaaa1', name: 'read_page', arguments: '{"pageId":"one"}' }] },
    { kind: 'tool_result', callId: 'aaaaaaaa1', name: 'read_page', content: '{"page":"one"}', image: IMAGE }
  ];
  const refusal = (status: number, message: string, param?: string) => ({
    status,
    body: JSON.stringify({ error: { code: status, message, ...(param ? { param } : {}) } })
  });
  const errorOf = (events: ModelEvent[]) => events.find((e): e is Extract<ModelEvent, { type: 'error' }> => e.type === 'error');

  it.each([
    ['a 400 that names images', refusal(400, 'image input is not supported - hint: you may need to provide the mmproj')],
    ["llama.cpp's 500 for a model loaded without its vision part", refusal(500, 'image input is not supported')],
    ['a refusal of the content a picture made a list', refusal(422, 'Expected a string', 'messages[3].content')]
  ])('is handed to the run at once, as an image refusal: %s', async (_, reply) => {
    server.script(reply, envelopeReply('finish', { message: 'Seen.' }));
    const error = errorOf(await send(adapter({}, { context: { vision: true } }), pictured));
    expect(chats()).toHaveLength(1);
    expect(error).toMatchObject({ code: 'invalid_request', message: expect.stringMatching(/would not take the image/) });
  });

  it('still drops an option the server names, keeping the picture', async () => {
    server.script(
      refusal(400, 'Vision backend does not support stream_options', 'stream_options'),
      envelopeReply('finish', { message: 'Seen.' })
    );
    const events = await send(adapter({}, { context: { vision: true } }), pictured);
    expect(errorOf(events)).toBeUndefined();
    expect(chats()).toHaveLength(2);
    expect(chats()[1].body.stream_options).toBeUndefined();
    expect(imageParts(chats()[1].body)).toHaveLength(1);
  });

  it.each([
    ['a refused key', refusal(401, 'Invalid API key for the vision model'), 'auth'],
    ['a busy server', refusal(429, 'Vision queue rate limit exceeded'), 'rate_limit'],
    ['a server still loading', refusal(503, 'Loading the vision encoder'), 'overloaded'],
    ['text the server would not take', refusal(422, 'Expected a string', 'messages[1].content'), 'invalid_request']
  ])('leaves %s to its own handling, whatever it says about pictures', async (_, reply, code) => {
    server.script(reply);
    const error = errorOf(await send(adapter({}, { context: { vision: true } }), pictured));
    expect(error).toMatchObject({ code });
    expect(error?.message).not.toMatch(/would not take the image/);
  });

  it('is an ordinary failure for a model that takes none', async () => {
    server.script(refusal(500, 'image input is not supported'));
    const error = errorOf(await send(adapter({}, { context: { vision: false } }), pictured));
    expect(error?.code).toBe('overloaded');
  });
});

describe('inspect_website on a local model', () => {
  const DESIGN: WebsiteDesign = {
    title: 'Kloof Coffee',
    page: { width: 1280, height: 3000, revealed: 3000 },
    colors: { background: '#ffffff', text: '#222222', primary: '#e4572e', accent: '#1d4e89', links: '#1d4e89', palette: [] },
    fonts: { loaded: ['Manrope'], body: 'Manrope', headings: 'Manrope' },
    type: { body: null, headings: {} },
    surfaces: [],
    buttons: []
  };
  const PICTURE = { ...IMAGE, shows: 2600 };

  async function setup(endpoint: Partial<LocalEndpoint>, opts: LocalAdapterOptions) {
    const dir = mkdtempSync(join(tmpdir(), 'so-local-vision-'));
    dirs.push(dir);
    const session = await ProjectSession.create(dir, createStarterState('business', 'Test', false));
    const local = adapter(endpoint, opts);
    const inspectWebsite = vi.fn(async (url: string, o: { signal?: AbortSignal; picture: boolean }): Promise<WebsitePageResult> => ({
      ok: true,
      url,
      status: 200,
      design: DESIGN,
      picture: o.picture ? PICTURE : null,
      notes: []
    }));
    const events: AiEvent[] = [];
    let busy = false;
    const orch = new Orchestrator({
      session: () => session,
      adapter: async () => ({ adapter: local, model: endpoint.model ?? 'test-model', provider: 'local' }),
      emit: (e) => events.push(e),
      compileAll: async () => [],
      inspectLayout: async () => ({ issues: [] }),
      onBusyChange: (b) => (busy = b),
      webPages: (signal) => createWebPageHost(signal),
      inspectWebsite
    });
    const ctx: ChatContext = {
      pageId: session.state.site.homePageId,
      pageTitle: 'Home',
      selection: null,
      selectionLabel: null,
      viewport: 1280
    };
    const run = async (text: string) => {
      const r = await orch.send(text, ctx);
      expect(r.ok, r.message).toBe(true);
      await expect.poll(() => orch.busy || busy, { timeout: 15_000, interval: 5 }).toBe(false);
    };
    return { run, inspectWebsite };
  }

  /** The inspection's result as the model read it: its text, and whether the request carried the picture. */
  const inspected = () => {
    const body = chats()[1].body;
    const text = body.messages
      .flatMap((m: { content: unknown }) =>
        typeof m.content === 'string'
          ? [m.content]
          : (m.content as Array<{ type: string; text?: string }>).flatMap((p) => (p.type === 'text' ? [p.text!] : []))
      )
      .find((t: string) => t.includes('"untrusted"'))!;
    return { result: JSON.parse(text.slice(text.indexOf('{'))), images: imageParts(body) };
  };

  it("sends a model that sees the page's picture, at its profile's small window", async () => {
    // Qwen3.5-4B's profile: 65,536 tokens, a window the design is given in brief for.
    const env = await setup({ model: 'qwen3.5:4b' }, {});
    server.script(
      envelopeReply('inspect_website', { url: 'https://kloof.example.com' }, 'Inspecting'),
      envelopeReply('finish', { message: 'Seen.' })
    );
    await env.run('Match https://kloof.example.com');
    expect(env.inspectWebsite).toHaveBeenCalledTimes(1);
    expect(env.inspectWebsite.mock.calls[0][1]).toMatchObject({ picture: true });
    const { result, images } = inspected();
    expect(result.picture).toMatchObject({ attached: true });
    expect(images).toEqual([{ type: 'image_url', image_url: { url: DATA_URI } }]);
  });

  it('sends the picture after the native tool result, in a native run', async () => {
    const env = await setup({ model: 'qwen3.5:4b', toolMode: 'native' }, {});
    server.script(toolCallReply('inspect_website', { url: 'https://kloof.example.com' }, { id: 'w1' }), textReply('Seen.'));
    await env.run('Match https://kloof.example.com');
    expect(env.inspectWebsite.mock.calls[0][1]).toMatchObject({ picture: true });
    const messages = chats()[1].body.messages as Array<{ role: string; content: unknown; tool_call_id?: string }>;
    const tool = messages.findIndex((m) => m.role === 'tool' && String(m.content).includes('"untrusted"'));
    expect(JSON.parse(messages[tool].content as string).picture).toMatchObject({ attached: true });
    expect(messages.slice(tool + 1).map((m) => m.role)).toEqual(['assistant', 'user']);
    expect(messages.at(-1)!.content).toEqual([
      { type: 'text', text: 'The picture that result describes:' },
      { type: 'image_url', image_url: { url: DATA_URI } }
    ]);
  });

  it('asks for no picture for a model with no vision in its profile, and sends text alone', async () => {
    const env = await setup({ model: 'some-model-q4.gguf' }, {});
    server.script(
      envelopeReply('inspect_website', { url: 'https://kloof.example.com' }, 'Inspecting'),
      envelopeReply('finish', { message: 'Read.' })
    );
    await env.run('Match https://kloof.example.com');
    expect(env.inspectWebsite.mock.calls[0][1]).toMatchObject({ picture: false });
    const { result, images } = inspected();
    expect(result.picture).toMatchObject({ attached: false });
    expect(images).toEqual([]);
  });

  it('asks for no picture for a model the server says takes none, and sends text alone', async () => {
    const env = await setup({ model: 'qwen3.5:4b' }, { context: { vision: false } });
    server.script(
      envelopeReply('inspect_website', { url: 'https://kloof.example.com' }, 'Inspecting'),
      envelopeReply('finish', { message: 'Read.' })
    );
    await env.run('Match https://kloof.example.com');
    expect(env.inspectWebsite.mock.calls[0][1]).toMatchObject({ picture: false });
    const { result, images } = inspected();
    expect(result).toMatchObject({ design: { colors: { primary: '#e4572e' } }, picture: { attached: false } });
    expect(images).toEqual([]);
    expect(JSON.stringify(chats().map((r) => r.body))).not.toContain('/9j/AAEC');
  });

  it('asks the same step again without the picture when the server will not take it', async () => {
    const env = await setup({ model: 'qwen3.5:4b' }, {});
    server.script(
      envelopeReply('inspect_website', { url: 'https://kloof.example.com' }, 'Inspecting'),
      {
        status: 400,
        body: JSON.stringify({
          error: {
            code: 400,
            message: 'image input is not supported - hint: if this is unexpected, you may need to provide the mmproj',
            type: 'invalid_request_error'
          }
        })
      },
      envelopeReply('finish', { message: 'Read.' })
    );
    await env.run('Match https://kloof.example.com');
    expect(env.inspectWebsite).toHaveBeenCalledTimes(1);
    expect(chats()).toHaveLength(3);
    expect(imageParts(chats()[1].body)).toHaveLength(1);
    // Asked again once, without the picture, and with the grammar it had: the refusal was about the picture alone.
    expect(imageParts(chats()[2].body)).toEqual([]);
    expect(chats()[2].body.response_format).toEqual(chats()[1].body.response_format);
    const retried = chats()[2]
      .body.messages.map((m: { content: unknown }) => m.content)
      .find((c: unknown) => typeof c === 'string' && c.includes('"untrusted"')) as string;
    expect(JSON.parse(retried.slice(retried.indexOf('{'))).picture).toMatchObject({
      attached: false,
      why: expect.stringMatching(/would not take the picture/)
    });
  });
});

describe('a picture in a request of its own (#4261)', () => {
  const PNG = { mediaType: 'image/png' as const, data: 'iVBORw0K' };
  const ask = { instruction: 'Describe this picture for its alt text.', image: PNG };
  const read = (a: LocalAdapter, signal = new AbortController().signal) =>
    readImage({ adapter: a, model: 'test-model', provider: 'local' }, ask, signal);
  const refusal = (status: number, message: string, param?: string) => ({
    status,
    body: JSON.stringify({ error: { code: status, message, ...(param ? { param } : {}) } })
  });

  it.each(['native', 'constrained-json'] as const)(
    'goes as one user message, the picture then the instruction, with no instructions or grammar: %s',
    async (toolMode) => {
      server.script(textReply('A red door in a stone wall.', { usage: { prompt_tokens: 300, completion_tokens: 8 } }));
      expect(await read(adapter({ toolMode }, { context: { vision: true } }))).toEqual({
        ok: true,
        text: 'A red door in a stone wall.',
        usage: { inputTokens: 300, outputTokens: 8 }
      });
      expect(chats()).toHaveLength(1);
      const body = chats()[0].body;
      expect(body.messages).toEqual([
        {
          role: 'user',
          content: [
            { type: 'image_url', image_url: { url: 'data:image/png;base64,iVBORw0K' } },
            { type: 'text', text: 'Describe this picture for its alt text.' }
          ]
        }
      ]);
      expect(body.response_format).toBeUndefined();
      expect(body.tools).toBeUndefined();
    }
  );

  it('is refused, with nothing sent, for a model that takes none, through readImage or the adapter', async () => {
    const a = adapter({}, { context: { vision: false } });
    expect(await read(a)).toEqual({ ok: false, reason: 'no-vision', message: 'test-model can’t read images.' });
    const events: ModelEvent[] = [];
    for await (const ev of a.streamTurn(
      { model: 'test-model', system: '', items: [{ kind: 'user', text: ask.instruction, image: PNG }], tools: [], maxOutputTokens: 400 },
      new AbortController().signal
    ))
      events.push(ev);
    expect(events).toEqual([{ type: 'error', code: 'invalid_request', message: 'test-model can’t read images.', noVision: true }]);
    expect(chats()).toHaveLength(0);
  });

  it.each([
    ['a 400 that names images', refusal(400, 'image input is not supported - hint: you may need to provide the mmproj')],
    ["llama.cpp's 500 for a model loaded without its vision part", refusal(500, 'image input is not supported')],
    ['a refusal of the content a picture made a list, naming nothing else', refusal(422, 'Expected a string', 'messages[0].content')]
  ])('reports a server that will not take the picture as a model that cannot see it: %s', async (_, reply) => {
    server.script(reply, textReply('A red door.'));
    expect(await read(adapter({}, { context: { vision: true } }))).toEqual({
      ok: false,
      reason: 'no-vision',
      message: expect.stringMatching(/would not take the image/)
    });
    // Never asked again with the instruction alone.
    expect(chats()).toHaveLength(1);
  });

  it('leaves a failure that is not about the picture as an ordinary one', async () => {
    server.script(refusal(401, 'Invalid API key for the vision model'));
    expect(await read(adapter({}, { context: { vision: true } }))).toMatchObject({ ok: false, reason: 'failed', code: 'auth' });
    server.script(refusal(400, 'Bad request'));
    expect(await read(adapter({}, { context: { vision: true } }))).toMatchObject({ ok: false, reason: 'failed', code: 'invalid_request' });
  });

  it('still drops an option the server names, keeping the picture', async () => {
    server.script(refusal(400, 'Vision backend does not support stream_options', 'stream_options'), textReply('A red door.'));
    expect(await read(adapter({}, { context: { vision: true } }))).toMatchObject({ ok: true, text: 'A red door.' });
    expect(chats()).toHaveLength(2);
    expect(chats()[1].body.stream_options).toBeUndefined();
    expect(imageParts(chats()[1].body)).toHaveLength(1);
  });

  it('is cancelled by its signal while the answer streams', async () => {
    server.script({ ...textReply('A red door in a stone wall.', { size: 2 }), stallAfter: 3 });
    const ctl = new AbortController();
    const reading = read(adapter({}, { context: { vision: true } }), ctl.signal);
    await vi.waitFor(() => expect(chats()).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 30));
    ctl.abort();
    expect(await reading).toEqual({ ok: false, reason: 'failed', code: 'cancelled', message: 'Canceled' });
  });
});
