/**
 * Reading a picture in a request of its own (#4261): what readImage sends any adapter, and how it reads the adapter's
 * answer. The providers' own wire formats are covered in adapters.test.ts, local-vision.test.ts and
 * siteorigin-adapter.test.ts.
 */
import { describe, expect, it } from 'vitest';
import { IMAGE_READING_TOKENS, readImage } from '@agent/read-image';
import type { AgentModelAdapter, CanonicalModelRequest, ModelCapabilities, ModelEvent } from '@agent/types';

const ask = { instruction: 'Describe this picture for its alt text.', image: { mediaType: 'image/jpeg' as const, data: '/9j/AAEC' } };

/** An adapter that answers every request with the given events, and keeps what it was sent. */
function fake(events: ModelEvent[], caps: Partial<ModelCapabilities> = {}) {
  const sent: CanonicalModelRequest[] = [];
  const adapter: AgentModelAdapter = {
    capabilities: () => ({
      toolCalling: 'native',
      streaming: true,
      strictSchemas: false,
      parallelToolCalls: true,
      contextWindowTokens: 100_000,
      maxOutputTokens: 32_000,
      vision: true,
      ...caps
    }),
    async *streamTurn(req) {
      sent.push(req);
      for (const ev of events) yield ev;
    }
  };
  return { adapter, sent };
}
const done = (text: string, stopReason: Extract<ModelEvent, { type: 'done' }>['stopReason'] = 'end'): ModelEvent => ({
  type: 'done',
  stopReason,
  text,
  toolCalls: []
});
const read = (adapter: AgentModelAdapter, signal = new AbortController().signal, maxOutputTokens?: number) =>
  readImage({ adapter, model: 'gpt-6-luna', provider: 'openai' }, { ...ask, ...(maxOutputTokens ? { maxOutputTokens } : {}) }, signal);

describe('readImage', () => {
  it('sends one user message with the picture, no tools and no instructions, kept out of the cache', async () => {
    const { adapter, sent } = fake([{ type: 'text', delta: 'A red ' }, done('  A red door.\n')]);
    expect(await read(adapter)).toEqual({ ok: true, text: 'A red door.' });
    expect(sent).toEqual([
      {
        model: 'gpt-6-luna',
        system: '',
        items: [{ kind: 'user', text: ask.instruction, images: [ask.image] }],
        tools: [],
        maxOutputTokens: 4096,
        once: true
      }
    ]);
  });

  it("keeps the reply's room within the model's own limit", async () => {
    expect(IMAGE_READING_TOKENS).toBe(4096);
    const small = fake([done('A door.')], { maxOutputTokens: 1000 });
    await read(small.adapter, undefined, 8000);
    await read(small.adapter);
    expect(small.sent.map((r) => r.maxOutputTokens)).toEqual([1000, 1000]);
    const asked = fake([done('A door.')]);
    await read(asked.adapter, undefined, 600);
    expect(asked.sent[0].maxOutputTokens).toBe(600);
  });

  it('refuses a model that cannot see pictures without sending anything', async () => {
    const { adapter, sent } = fake([done('A door.')], { vision: false });
    expect(await read(adapter)).toEqual({ ok: false, reason: 'no-vision', message: 'GPT-6 Luna can’t read images.' });
    // A model whose adapter says nothing about pictures is taken not to see them.
    const unset = fake([done('A door.')]);
    const { vision: _vision, ...silent } = unset.adapter.capabilities();
    unset.adapter.capabilities = () => silent;
    expect(await read(unset.adapter)).toMatchObject({ ok: false, reason: 'no-vision' });
    expect([...sent, ...unset.sent]).toHaveLength(0);
  });

  it("passes an adapter's refusal of the picture on as no-vision, and any other failure as it was classified", async () => {
    expect(
      await read(
        fake([{ type: 'error', code: 'invalid_request', message: 'The local server would not take the image: no mmproj', noVision: true }])
          .adapter
      )
    ).toEqual({ ok: false, reason: 'no-vision', message: 'The local server would not take the image: no mmproj' });
    expect(
      await read(
        fake([{ type: 'error', code: 'rate_limit', message: 'The provider is rate limiting requests.', retryAfterMs: 2000 }]).adapter
      )
    ).toEqual({ ok: false, reason: 'failed', code: 'rate_limit', message: 'The provider is rate limiting requests.', retryAfterMs: 2000 });
    expect(
      await read(
        fake([{ type: 'error', code: 'invalid_request', message: 'Too long.', context: { windowTokens: 4096, promptTokens: 5000 } }])
          .adapter
      )
    ).toEqual({
      ok: false,
      reason: 'failed',
      code: 'invalid_request',
      message: 'Too long.',
      context: { windowTokens: 4096, promptTokens: 5000 }
    });
    expect(await read(fake([{ type: 'error', code: 'invalid_request', message: 'No credit.', billing: true }]).adapter)).toEqual({
      ok: false,
      reason: 'failed',
      code: 'invalid_request',
      message: 'No credit.',
      billing: true
    });
  });

  it('fails a reply that is cut off, refused, empty or a tool call, rather than return part of an answer', async () => {
    expect(await read(fake([done('A red', 'max_tokens')]).adapter)).toMatchObject({
      ok: false,
      reason: 'failed',
      message: expect.stringMatching(/ran out of room/)
    });
    expect(await read(fake([done('', 'refusal')]).adapter)).toMatchObject({
      ok: false,
      reason: 'failed',
      message: expect.stringMatching(/declined/)
    });
    expect(await read(fake([done('   ')]).adapter)).toMatchObject({
      ok: false,
      reason: 'failed',
      message: expect.stringMatching(/nothing/)
    });
    expect(await read(fake([done('A red door.', 'other')]).adapter)).toMatchObject({ ok: false, reason: 'failed' });
    expect(
      await read(fake([{ type: 'done', stopReason: 'tool_use', text: '', toolCalls: [{ id: 'c1', name: 'x', arguments: '{}' }] }]).adapter)
    ).toMatchObject({ ok: false, reason: 'failed' });
    expect(
      await read(
        fake([{ type: 'done', stopReason: 'end', text: 'A red door.', toolCalls: [{ id: 'c1', name: 'x', arguments: '{}' }] }]).adapter
      )
    ).toMatchObject({ ok: false, reason: 'failed' });
    expect(await read(fake([{ type: 'text', delta: 'A red' }]).adapter)).toMatchObject({ ok: false, reason: 'failed', code: 'network' });
  });

  it('is cancelled before it is sent, and when the stop lands with the last event', async () => {
    const stopped = new AbortController();
    stopped.abort();
    const before = fake([done('A door.')]);
    expect(await read(before.adapter, stopped.signal)).toEqual({ ok: false, reason: 'failed', code: 'cancelled', message: 'Canceled' });
    expect(before.sent).toHaveLength(0);

    // The stop arrives as the reply finishes: the caller has moved on, so the reply is not used.
    const ctl = new AbortController();
    const racing: AgentModelAdapter = {
      capabilities: fake([]).adapter.capabilities,
      async *streamTurn() {
        ctl.abort();
        yield done('A door.');
      }
    };
    expect(await read(racing, ctl.signal)).toEqual({ ok: false, reason: 'failed', code: 'cancelled', message: 'Canceled' });

    // Or as readImage closes the stream behind the finished reply.
    const closing = new AbortController();
    const closed: AgentModelAdapter = {
      capabilities: fake([]).adapter.capabilities,
      async *streamTurn() {
        try {
          yield done('A door.');
          yield { type: 'text', delta: 'never read' };
        } finally {
          closing.abort();
        }
      }
    };
    expect(await read(closed, closing.signal)).toEqual({ ok: false, reason: 'failed', code: 'cancelled', message: 'Canceled' });
  });
});
