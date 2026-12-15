import OpenAI from 'openai';
import { ASTRA } from '@shared/frontier-endpoint';
import type { TeacherLimits } from '@shared/teacher-limits';
import { CONSULT_SYSTEM, CONSULT_TIMEOUT_MS } from './frontier-consult';
import type {
  AdapterNote,
  AdapterOptions,
  AgentModelAdapter,
  CanonicalModelRequest,
  ModelCapabilities,
  ModelEvent,
  StopReason,
  ToolCall
} from './types';
import { checkFailure, classifyHttpError, classifyProviderCode, errorCodes, systemParts, withoutEnv } from './types';
import type { ProviderTestResult } from '@shared/api';
import { wireSchema } from './wire-schema';
import { modelInfo, modelProfile, modelSees, noVisionMessage } from './models';

/** Smallest output budget the Responses API accepts; used by the connection ping. */
const PING_TOKENS = 16;
/** The API's own address, always passed: the SDK would otherwise send the key wherever `OPENAI_BASE_URL` points. */
export const OPENAI_API_URL = 'https://api.openai.com/v1';

/**
 * A client configured only by the app, never by the environment: the SDK reads `OPENAI_BASE_URL`, `OPENAI_ORG_ID`
 * and `OPENAI_PROJECT_ID` for anything not given, and adds `OPENAI_CUSTOM_HEADERS` (a gateway's credentials, say,
 * that would now go to OpenAI) to every request.
 */
function client(apiKey: string, timeout: number, opts: AdapterOptions): OpenAI {
  return withoutEnv(
    ['OPENAI_CUSTOM_HEADERS'],
    () =>
      new OpenAI({
        apiKey,
        baseURL: opts.baseURL ?? OPENAI_API_URL,
        organization: null,
        project: null,
        adminAPIKey: null,
        webhookSecret: null,
        maxRetries: 0,
        timeout,
        ...(opts.fetch ? { fetch: opts.fetch } : {})
      })
  );
}

/**
 * A consultant can only take the question and its files. The SDK gets the official API address, never a
 * teacher's base URL, no replay state and no adapter retries. A billing stop ends the teacher's run too.
 */
export function openAstraConsultant(apiKey: string, limits: TeacherLimits, fetch?: typeof globalThis.fetch): AgentModelAdapter {
  return new OpenAIAdapter(apiKey, ASTRA.model, { fetch }, limits);
}

/**
 * OpenAI Responses API adapter. Stateless (store: false); reasoning items are carried forward encrypted.
 *
 * Some request features are not accepted by every model a user can type in as a custom ID (encrypted
 * reasoning, parallel tool calls, a large output budget). When the API rejects one of them before the
 * stream starts, the adapter drops that feature for the rest of its life and sends the request again.
 */
export class OpenAIAdapter implements AgentModelAdapter {
  private client: OpenAI;
  private encryptedReasoning = true;
  private parallelCalls = true;
  private outputCap: number | null = null;

  constructor(
    apiKey: string,
    private model: string,
    opts: AdapterOptions = {},
    private readonly adviserLimits?: TeacherLimits
  ) {
    this.client = adviserLimits ? client(apiKey, CONSULT_TIMEOUT_MS, { fetch: opts.fetch }) : client(apiKey, 120_000, opts);
    if (adviserLimits) this.encryptedReasoning = false;
  }

  private failure(e: unknown, signal: AbortSignal): ModelEvent {
    if (signal.aborted) return { type: 'error', code: 'cancelled', message: 'Canceled' };
    if (!this.adviserLimits) return { type: 'error', ...classifyHttpError(e) };
    const err = e as { status?: number; code?: string; message?: string };
    const stop = this.adviserLimits.refusal(err?.status ?? 0, [err?.code, err?.message].join(' '));
    if (stop) return { type: 'error', ...stop };
    return { type: 'error', code: 'unknown', message: 'The frontier adviser could not answer this question.' };
  }

  capabilities(): ModelCapabilities {
    const info = modelInfo('openai', this.model);
    return {
      ...modelProfile('openai'),
      toolCalling: 'native',
      streaming: true,
      strictSchemas: false,
      sharedSchemas: true,
      parallelToolCalls: this.parallelCalls,
      contextWindowTokens: info.contextWindow,
      maxOutputTokens: this.outputCap ?? info.maxOutput,
      vision: modelSees('openai', this.model)
    };
  }

  private buildInput(req: CanonicalModelRequest): unknown[] {
    // A picture goes only to a model the app knows can see it, whoever put it in the request (#3273).
    const sees = modelSees('openai', req.model);
    const input: unknown[] = [];
    for (const it of req.items) {
      if (it.kind === 'user')
        // The pictures the message shows (#4261, #4538) follow its text, in order, as OpenAI's own examples send them;
        // streamTurn refuses them for a model that can't see.
        input.push({
          role: 'user',
          content:
            it.images?.length && sees
              ? [
                  { type: 'input_text', text: it.text },
                  ...it.images.map((img) => ({
                    type: 'input_image',
                    image_url: `data:${img.mediaType};base64,${img.data}`,
                    detail: 'auto'
                  }))
                ]
              : it.text
        });
      else if (it.kind === 'assistant') {
        if (Array.isArray(it.providerData)) {
          // Without encrypted content a reasoning item cannot be replayed statelessly, so it is left out.
          for (const item of it.providerData as Array<{ type?: string; encrypted_content?: unknown }>)
            if (item?.type !== 'reasoning' || (this.encryptedReasoning && item.encrypted_content)) input.push(item);
        } else {
          if (it.text) input.push({ role: 'assistant', content: it.text });
          for (const c of it.toolCalls) input.push({ type: 'function_call', call_id: c.id, name: c.name, arguments: c.arguments });
        }
      } else {
        // A picture the result carries (#3273) goes beside its text, in the same output.
        const output =
          it.image && sees
            ? [
                { type: 'input_text', text: it.content },
                { type: 'input_image', image_url: `data:${it.image.mediaType};base64,${it.image.data}`, detail: 'auto' }
              ]
            : it.content;
        input.push({ type: 'function_call_output', call_id: it.callId, output });
      }
    }
    return input;
  }

  private params(req: CanonicalModelRequest): Record<string, unknown> {
    const p: Record<string, unknown> = {
      model: req.model,
      // The instructions lead the input as developer messages, never as top-level `instructions`: GPT-6.2 and later
      // models take those after the input, so no cached prefix ever holds them and every turn pays for them in full
      // (#2072). Their own part comes first, then what they say about the project now, so a change to the project
      // leaves the first cached.
      input: [...systemParts(req).map((content) => ({ role: 'developer', content })), ...this.buildInput(req)],
      max_output_tokens: this.outputCap ? Math.min(this.outputCap, req.maxOutputTokens) : req.maxOutputTokens,
      store: false,
      stream: true
    };
    // Keep design advice short, leaving room for reasoning without cutting off the answer.
    if (this.adviserLimits) p.text = { verbosity: 'low' };
    // The API rejects tool options without tools (the code fixer sends none).
    if (req.tools.length) {
      p.tools = req.tools.map((t) => ({
        type: 'function' as const,
        name: t.name,
        description: t.description,
        parameters: wireSchema(t.parameters),
        strict: false
      }));
      // A model that rejects the option gets none at all (and so its own default).
      if (this.parallelCalls) p.parallel_tool_calls = true;
    }
    if (this.encryptedReasoning) p.include = ['reasoning.encrypted_content'];
    return p;
  }

  /**
   * Turn off a feature the model rejected. Only an HTTP 400 that names the feature (by the SDK's `param`,
   * or explicitly in its message) counts; anything else is a real error. Returns false when there is
   * nothing to fall back from.
   */
  private fallBack(e: unknown, requested: number): boolean {
    const err = e as { status?: number; param?: unknown; message?: string };
    if (err?.status !== 400) return false;
    const param = typeof err.param === 'string' ? err.param : '';
    const msg = String(err.message ?? '');
    if (this.encryptedReasoning && (param.startsWith('include') || /reasoning\.encrypted_content|encrypted.content/i.test(msg))) {
      this.encryptedReasoning = false;
      return true;
    }
    if (this.parallelCalls && (param === 'parallel_tool_calls' || /parallel_tool_calls/.test(msg))) {
      this.parallelCalls = false;
      return true;
    }
    if ((param === 'max_output_tokens' || /max_output_tokens/.test(msg)) && !/context.length|context window/i.test(msg)) {
      // Use the ceiling the API reports when it gives one; otherwise step down.
      const reported = [...msg.matchAll(/\d{3,6}/g)].map((m) => Number(m[0])).filter((n) => n >= 256 && n < requested);
      const next = reported.length ? Math.max(...reported) : requested > 16000 ? 16000 : requested > 4096 ? 4096 : 0;
      if (!next || next >= requested) return false;
      this.outputCap = next;
      return true;
    }
    return false;
  }

  async *streamTurn(req: CanonicalModelRequest, signal: AbortSignal, note?: (n: AdapterNote) => void): AsyncIterable<ModelEvent> {
    if (this.adviserLimits) {
      if (this.adviserLimits.stopped) {
        yield { type: 'error', ...this.adviserLimits.stopped };
        return;
      }
      const [question] = req.items;
      if (
        req.model !== ASTRA.model ||
        !req.once ||
        req.system !== CONSULT_SYSTEM ||
        req.tools.length ||
        req.items.length !== 1 ||
        question?.kind !== 'user' ||
        question.images?.length
      ) {
        yield { type: 'error', code: 'invalid_request', message: 'The adviser accepts only one text question with no tools.' };
        return;
      }
    }
    // A picture the message shows is refused, never sent as its text alone, to a model the app can't tell sees it (#4261).
    if (req.items.some((it) => it.kind === 'user' && it.images?.length) && !modelSees('openai', req.model)) {
      yield { type: 'error', code: 'invalid_request', message: noVisionMessage('openai', req.model), noVision: true };
      return;
    }
    let stream: AsyncIterable<unknown> | undefined;
    for (let attempt = 0; !stream; attempt++) {
      const params = this.params(req);
      try {
        stream = (await this.client.responses.create(params as never, { signal })) as unknown as AsyncIterable<unknown>;
      } catch (e) {
        if (!this.adviserLimits && !signal.aborted && attempt < 5 && this.fallBack(e, Number(params.max_output_tokens))) {
          note?.({ kind: 'resend', reason: 'server fallback', error: classifyHttpError(e) });
          continue;
        }
        yield this.failure(e, signal);
        return;
      }
    }
    let text = '';
    try {
      for await (const ev of stream as AsyncIterable<{
        type: string;
        delta?: string;
        response?: Record<string, unknown>;
        message?: string;
        code?: string;
      }>) {
        if (signal.aborted) {
          yield { type: 'error', code: 'cancelled', message: 'Canceled' };
          return;
        }
        if (ev.type === 'response.output_text.delta' && ev.delta) {
          text += ev.delta;
          yield { type: 'text', delta: ev.delta };
        } else if (ev.type === 'response.completed' || ev.type === 'response.incomplete') {
          const resp = ev.response as {
            output: Array<Record<string, unknown>>;
            usage?: { input_tokens: number; output_tokens: number; input_tokens_details?: { cached_tokens?: number } };
            incomplete_details?: { reason?: string };
          };
          // OpenAI caches a repeated prompt prefix by itself; `input_tokens` counts what it read from the cache too.
          const cached = resp.usage?.input_tokens_details?.cached_tokens;
          const usage = resp.usage
            ? {
                inputTokens: resp.usage.input_tokens,
                outputTokens: resp.usage.output_tokens,
                ...(typeof cached === 'number' ? { cachedInputTokens: cached } : {})
              }
            : undefined;
          let refusal = false;
          let finalText = '';
          for (const item of resp.output ?? [])
            if (item.type === 'message')
              for (const c of (item.content as Array<{ type: string; text?: string }>) ?? []) {
                if (c.type === 'refusal') refusal = true;
                if (c.type === 'output_text' && c.text) finalText += c.text;
              }
          // The finished response is the record; streamed deltas are only for live display.
          if (finalText) text = finalText;
          if (ev.type === 'response.incomplete') {
            // A cut-off response may end in a half-written function call. Nothing from it is executed or
            // replayed: the caller retries the turn and asks for smaller steps.
            const reason = resp.incomplete_details?.reason;
            const stopReason: StopReason =
              refusal || reason === 'content_filter' ? 'refusal' : reason === 'max_output_tokens' ? 'max_tokens' : 'other';
            yield { type: 'done', stopReason, text, toolCalls: [], usage };
            return;
          }
          const calls: ToolCall[] = [];
          for (const item of resp.output ?? []) {
            if (item.type === 'function_call' && item.status !== 'incomplete')
              calls.push({ id: String(item.call_id), name: String(item.name), arguments: String(item.arguments ?? '{}') });
          }
          for (const c of calls) yield { type: 'tool_call', call: c };
          yield {
            type: 'done',
            stopReason: refusal ? 'refusal' : calls.length ? 'tool_use' : 'end',
            text,
            toolCalls: calls,
            ...(!this.adviserLimits ? { providerData: resp.output } : {}),
            usage
          };
          return;
        } else if (ev.type === 'response.failed' || ev.type === 'error') {
          const err = (ev.response as { error?: unknown } | undefined)?.error ?? ev;
          if (this.adviserLimits) {
            yield this.failure(err, signal);
            return;
          }
          const message = (err as { message?: string })?.message ?? 'The provider reported an error.';
          yield { type: 'error', ...(classifyProviderCode(errorCodes(err), message) ?? { code: 'unknown' as const, message }) };
          return;
        }
      }
      yield signal.aborted
        ? { type: 'error', code: 'cancelled', message: 'Canceled' }
        : { type: 'error', code: 'network', message: 'The response ended unexpectedly.' };
    } catch (e) {
      yield this.failure(e, signal);
    }
  }
}

/**
 * Checks a key by sending the model one message with the smallest answer the Responses API allows: the request an
 * account with no credit refuses, which a model lookup would not (#3387). It also works for project keys limited to the
 * Responses API, which cannot read model metadata. One request, never retried, with nothing from a project.
 */
export async function testOpenAI(apiKey: string, model: string, opts: AdapterOptions = {}): Promise<ProviderTestResult> {
  const c = client(apiKey, 30_000, opts);
  try {
    const r = await c.responses.create({ model, input: 'Reply with OK.', max_output_tokens: PING_TOKENS, store: false });
    // A tiny budget usually ends "incomplete", which still proves the key can use the model.
    if (r.status === 'completed' || r.status === 'incomplete') return { ok: true, message: `Connected. ${model} replied.` };
    const known = classifyProviderCode(errorCodes(r), r.error?.message);
    if (known?.billing) return { ok: false, message: known.message, billing: true };
    return { ok: false, message: r.error?.message ? `${model}: ${r.error.message}` : `${model} did not respond.` };
  } catch (e) {
    return checkFailure(e, model);
  }
}
