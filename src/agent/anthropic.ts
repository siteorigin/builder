import Anthropic from '@anthropic-ai/sdk';
import type { TokenUsage } from '@shared/api';
import type {
  AdapterNote,
  AdapterOptions,
  AgentModelAdapter,
  CanonicalModelRequest,
  ModelCapabilities,
  ModelEvent,
  ToolCall
} from './types';
import { checkFailure, classifyHttpError, stableToolCount, systemParts, withoutEnv } from './types';
import type { ProviderTestResult } from '@shared/api';
import { wireSchema } from './wire-schema';
import { modelInfo, modelProfile, modelSees, noVisionMessage } from './models';

/** A prompt cache breakpoint, kept for five minutes from its last read: a run's turns are seconds apart. */
const CACHED = { cache_control: { type: 'ephemeral' as const } };

/** The API's own address, always passed: the SDK would otherwise send the key wherever `ANTHROPIC_BASE_URL` points. */
export const ANTHROPIC_API_URL = 'https://api.anthropic.com';

/**
 * A client configured only by the app, never by the environment. A key passed in code already keeps the SDK from
 * reading `ANTHROPIC_AUTH_TOKEN`; the address has to be passed too, and `ANTHROPIC_CUSTOM_HEADERS` (a gateway's
 * credentials, say, that would now go to Anthropic) kept out of sight while the client is built.
 */
function client(apiKey: string, timeout: number, opts: AdapterOptions): Anthropic {
  return withoutEnv(
    ['ANTHROPIC_CUSTOM_HEADERS'],
    () =>
      new Anthropic({
        apiKey,
        authToken: null,
        baseURL: opts.baseURL ?? ANTHROPIC_API_URL,
        webhookKey: null,
        maxRetries: 0,
        timeout,
        ...(opts.fetch ? { fetch: opts.fetch } : {})
      })
  );
}

/** Anthropic Messages API adapter with client-executed tools. */
export class AnthropicAdapter implements AgentModelAdapter {
  private client: Anthropic;
  /** Lowered when a custom model rejects the requested output budget. */
  private outputCap: number | null = null;
  constructor(
    apiKey: string,
    private model: string,
    opts: AdapterOptions = {}
  ) {
    this.client = client(apiKey, 120_000, opts);
  }

  capabilities(): ModelCapabilities {
    const info = modelInfo('anthropic', this.model);
    return {
      ...modelProfile('anthropic'),
      toolCalling: 'native',
      streaming: true,
      strictSchemas: false,
      sharedSchemas: true,
      parallelToolCalls: true,
      contextWindowTokens: info.contextWindow,
      maxOutputTokens: this.outputCap ?? info.maxOutput,
      vision: modelSees('anthropic', this.model)
    };
  }

  private buildMessages(req: CanonicalModelRequest) {
    // A picture goes only to a model the app knows can see it, whoever put it in the request (#3273).
    const sees = modelSees('anthropic', req.model);
    const messages: Array<{ role: 'user' | 'assistant'; content: unknown }> = [];
    for (const it of req.items) {
      if (it.kind === 'user') {
        // The pictures the message shows (#4261, #4538) lead it, in order, then its text, as Anthropic advises;
        // streamTurn refuses them for a model that can't see.
        const blocks = [
          ...(sees ? (it.images ?? []) : []).map((img) => ({
            type: 'image',
            source: { type: 'base64', media_type: img.mediaType, data: img.data }
          })),
          { type: 'text', text: it.text }
        ];
        const last = messages[messages.length - 1];
        if (last?.role === 'user' && Array.isArray(last.content)) (last.content as unknown[]).push(...blocks);
        else messages.push({ role: 'user', content: blocks });
      } else if (it.kind === 'assistant') {
        const content = Array.isArray(it.providerData)
          ? it.providerData
          : [
              ...(it.text ? [{ type: 'text', text: it.text }] : []),
              ...it.toolCalls.map((c) => ({ type: 'tool_use', id: c.id, name: c.name, input: safeParse(c.arguments) }))
            ];
        messages.push({ role: 'assistant', content });
      } else {
        // A picture the result carries (#3273) goes beside its text, in the same block.
        const content =
          it.image && sees
            ? [
                { type: 'text', text: it.content },
                { type: 'image', source: { type: 'base64', media_type: it.image.mediaType, data: it.image.data } }
              ]
            : it.content;
        const block = { type: 'tool_result', tool_use_id: it.callId, content, ...(it.isError ? { is_error: true } : {}) };
        const last = messages[messages.length - 1];
        if (
          last?.role === 'user' &&
          Array.isArray(last.content) &&
          (last.content as Array<{ type: string }>).every((b) => b.type === 'tool_result')
        )
          (last.content as unknown[]).push(block);
        else messages.push({ role: 'user', content: [block] });
      }
    }
    return messages;
  }

  async *streamTurn(req: CanonicalModelRequest, signal: AbortSignal, note?: (n: AdapterNote) => void): AsyncIterable<ModelEvent> {
    // A picture the message shows is refused, never sent as its text alone, to a model the app can't tell sees it (#4261).
    if (req.items.some((it) => it.kind === 'user' && it.images?.length) && !modelSees('anthropic', req.model)) {
      yield { type: 'error', code: 'invalid_request', message: noVisionMessage('anthropic', req.model), noVision: true };
      return;
    }
    for (let attempt = 0; ; attempt++) {
      let text = '';
      let yielded = false;
      let settled = false;
      const queue: ModelEvent[] = [];
      const maxTokens = this.outputCap ? Math.min(this.outputCap, req.maxOutputTokens) : req.maxOutputTokens;
      let stream: ReturnType<Anthropic['messages']['stream']> | null = null;
      try {
        stream = this.client.messages.stream(
          {
            model: req.model,
            max_tokens: maxTokens,
            // Anthropic caches only at a breakpoint (#977), where the next request can read back everything before it,
            // and takes four at most. The tools the run keeps as they are, when some others are made from the project
            // as it is now (#2072): a new component or collection changes those, and the first ones are still read
            // back. All the tools, which every turn sends unchanged (and still do when only the instructions change,
            // the brief dropped to fit the window, say). The instructions' own part, before what they say about the
            // project now (its fonts, its collections), which a change to the project leaves cached. And the
            // conversation so far, at its last block, by the top-level marker, which the next turn reads back before
            // the step it adds.
            ...(req.system
              ? { system: systemParts(req).map((text, i) => ({ type: 'text' as const, text, ...(i === 0 ? CACHED : {}) })) }
              : {}),
            ...(req.once ? {} : CACHED),
            messages: this.buildMessages(req) as never,
            // Tool options are only sent with tools (the code fixer sends none).
            ...(req.tools.length
              ? {
                  tools: req.tools.map((t, i) => ({
                    name: t.name,
                    description: t.description,
                    input_schema: wireSchema(t.parameters) as never,
                    ...(i === req.tools.length - 1 || i === stableToolCount(req) - 1 ? CACHED : {})
                  }))
                }
              : {})
          },
          { signal }
        );
        let resolveWait: (() => void) | null = null;
        let finished = false;
        stream.on('text', (delta: string) => {
          text += delta;
          queue.push({ type: 'text', delta });
          resolveWait?.();
        });
        const final = stream.finalMessage().finally(() => {
          finished = true;
          resolveWait?.();
        });
        // Observed here so a consumer that stops early never leaves an unhandled rejection behind.
        final.catch(() => undefined);
        while (!finished || queue.length) {
          if (queue.length) {
            yielded = true;
            yield queue.shift()!;
            continue;
          }
          await new Promise<void>((r) => (resolveWait = r));
          resolveWait = null;
        }
        const msg = await final;
        settled = true;
        const sr = msg.stop_reason as string;
        const usage = usageOf(msg.usage);
        const blocks = msg.content as Array<{ type: string; id?: string; name?: string; input?: unknown; text?: string }>;
        // The finished message is the record; streamed deltas are only for live display.
        const finalText = blocks
          .filter((b) => b.type === 'text')
          .map((b) => b.text ?? '')
          .join('');
        if (finalText) text = finalText;
        if (sr === 'max_tokens') {
          // A cut-off turn may end inside a tool call whose input is incomplete. Nothing from it is
          // executed or replayed: the caller retries the turn and asks for smaller steps.
          yield { type: 'done', stopReason: 'max_tokens', text, toolCalls: [], usage };
          return;
        }
        const calls: ToolCall[] = [];
        for (const b of blocks)
          if (b.type === 'tool_use') calls.push({ id: b.id!, name: b.name!, arguments: JSON.stringify(b.input ?? {}) });
        for (const c of calls) yield { type: 'tool_call', call: c };
        yield {
          type: 'done',
          stopReason:
            sr === 'tool_use'
              ? 'tool_use'
              : sr === 'refusal'
                ? 'refusal'
                : sr === 'end_turn' || sr === 'stop_sequence'
                  ? calls.length
                    ? 'tool_use'
                    : 'end'
                  : calls.length
                    ? 'tool_use'
                    : 'other',
          text,
          toolCalls: calls,
          providerData: msg.content,
          usage
        };
        return;
      } catch (e) {
        settled = true;
        if (signal.aborted) {
          yield { type: 'error', code: 'cancelled', message: 'Canceled' };
          return;
        }
        // The SDK parses tool input as it streams; input it cannot parse means the turn was cut off.
        if (e instanceof SyntaxError) {
          yield { type: 'done', stopReason: 'max_tokens', text, toolCalls: [] };
          return;
        }
        const next = !yielded && attempt < 2 ? this.lowerBudget(e, maxTokens) : 0;
        if (next) {
          this.outputCap = next;
          note?.({ kind: 'resend', reason: 'shorter reply', maxTokens: next, error: classifyHttpError(e) });
          continue;
        }
        yield { type: 'error', ...classifyHttpError(e) };
        return;
      } finally {
        // A consumer that stops early (Stop, or an error upstream) must not leave the request running.
        if (!settled) stream?.abort();
      }
    }
  }

  /** A smaller output budget when an HTTP 400 says the requested max_tokens is above the model's limit. */
  private lowerBudget(e: unknown, requested: number): number {
    const err = e as { status?: number; message?: string };
    const msg = String(err?.message ?? '');
    if (err?.status !== 400 || !/max_tokens/.test(msg) || !/maximum|> ?\d|exceeds|too (large|high)/i.test(msg)) return 0;
    const reported = [...msg.matchAll(/\d{3,6}/g)].map((m) => Number(m[0])).filter((n) => n >= 256 && n < requested);
    const next = reported.length ? Math.max(...reported) : requested > 8192 ? 8192 : requested > 4096 ? 4096 : 0;
    return next && next < requested ? next : 0;
  }
}

/**
 * The turn's tokens. Anthropic counts what it read from its cache and wrote to it apart from `input_tokens`, which is
 * only the rest: the prompt is all three.
 */
function usageOf(u: {
  input_tokens: number;
  output_tokens: number;
  cache_read_input_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
}): TokenUsage {
  const read = typeof u.cache_read_input_tokens === 'number' ? u.cache_read_input_tokens : undefined;
  const written = typeof u.cache_creation_input_tokens === 'number' ? u.cache_creation_input_tokens : undefined;
  return {
    inputTokens: u.input_tokens + (read ?? 0) + (written ?? 0),
    outputTokens: u.output_tokens,
    ...(read !== undefined ? { cachedInputTokens: read } : {}),
    ...(written !== undefined ? { cacheWriteTokens: written } : {})
  };
}

function safeParse(s: string): unknown {
  try {
    return JSON.parse(s);
  } catch {
    return {};
  }
}

/**
 * Checks a key by sending the model one message with a one-token answer: the smallest request an account with no
 * credit refuses, which a model lookup would not (#3387). One request, never retried, with nothing from a project.
 */
export async function testAnthropic(apiKey: string, model: string, opts: AdapterOptions = {}): Promise<ProviderTestResult> {
  try {
    const c = client(apiKey, 30_000, opts);
    await c.messages.create({ model, max_tokens: 1, messages: [{ role: 'user', content: 'Reply with OK.' }] });
    return { ok: true, message: `Connected. ${model} replied.` };
  } catch (e) {
    return checkFailure(e, model);
  }
}
