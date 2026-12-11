/**
 * The free SiteOrigin AI tier's adapter (#3865): OpenAI-compatible chat completions over fetch, streamed as server-sent
 * events with native tool calls, authenticated with a short-lived session token instead of an API key. The wire
 * contract is docs/hosted-ai.md. The session itself (getting a token, renewing it) belongs to the caller, through
 * `SiteOriginAuth`, so this module has no Electron or file access and is tested with an injected fetch.
 */
import type { ProviderTestResult, TokenUsage } from '@shared/api';
import { SITEORIGIN_AI_MODEL, type ServiceCheck, type ServiceCheckCause } from '@shared/siteorigin-ai';
import { modelProfile, noVisionMessage } from './models';
import { safeJson, SseParser } from './sse';
import {
  isAbort,
  type AdapterNote,
  type AgentModelAdapter,
  type CanonicalItem,
  type CanonicalModelRequest,
  type ModelCapabilities,
  type ModelErrorCode,
  type ModelEvent,
  type StopReason,
  type ToolCall,
  type ToolDefinition
} from './types';
import { wireSchema } from './wire-schema';

/** The service is held to a first token within this, however long the prompt. */
export const FIRST_TOKEN_TIMEOUT_MS = 60_000;
/** A stream that sends nothing for this long has stalled. */
export const IDLE_TIMEOUT_MS = 30_000;
/** How long a refusal's body is read for before it is classified without one. */
const ERROR_BODY_MS = 5_000;
/** The most a stream may send without completing a frame: past this it isn't the service's stream. */
const MAX_PENDING_CHARS = 1_000_000;

/** What a failure is, in the terms the orchestrator acts on. */
export interface ServiceFailure {
  code: ModelErrorCode;
  message: string;
  retryAfterMs?: number;
  resetAt?: string;
}

/** A session the service refused or could not issue, thrown by `SiteOriginAuth.token`. */
export class SiteOriginAuthError extends Error {
  constructor(readonly failure: ServiceFailure) {
    super(failure.message);
    this.name = 'SiteOriginAuthError';
  }
}

/** The session a request is sent with, owned by the main process (main/siteorigin-session.ts). */
export interface SiteOriginAuth {
  /** A bearer token, shared by requests at the same time. Rejects with a SiteOriginAuthError, or as `signal` aborts. */
  token(signal: AbortSignal): Promise<string>;
  /** The service refused `token`: forget it, unless a newer one has replaced it already. */
  rejected(token: string): void;
}

export interface SiteOriginAdapterOptions {
  /** The service's origin, such as https://ai.siteorigin.com. */
  origin: string;
  auth: SiteOriginAuth;
  fetch?: typeof globalThis.fetch;
  /** The clock a Retry-After date is measured against. */
  now?: () => number;
  /** Told what each request showed about the service, for Settings and Chat. */
  onCheck?: (check: ServiceCheck) => void;
  /** Overrides the stream's timeouts, for tests. */
  timeouts?: { firstTokenMs?: number; idleMs?: number };
}

const MESSAGES = {
  auth: 'SiteOrigin AI could not start a session for this app. Test the connection in Settings › AI assistant, or try again later.',
  rate_limit: 'SiteOrigin AI is rate limiting requests.',
  overloaded: 'SiteOrigin AI is busy right now.',
  network: 'Could not reach SiteOrigin AI. Check your network connection.',
  unreachable: 'Could not reach SiteOrigin AI. Check your network connection.',
  cutOff: 'The SiteOrigin AI reply was cut off before it finished.',
  unusable: 'SiteOrigin AI sent a reply that could not be read.',
  tooLong: 'The request is too long for SiteOrigin AI.'
} as const;

/** When an allowance resets, in words, or null for a time that can't be read. */
function resetWords(resetAt: string): string | null {
  const at = new Date(resetAt);
  if (Number.isNaN(at.getTime())) return null;
  return new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'short' }).format(at);
}

export function quotaMessage(resetAt?: string): string {
  const when = resetAt ? resetWords(resetAt) : null;
  return `Your free SiteOrigin AI allowance is used up${when ? ` until ${when}` : ' for now'}. Connect another provider in Settings › AI assistant to keep going.`;
}

/** A Retry-After header, in seconds or as an HTTP date, in milliseconds from `now`. Undefined when it can't be read. */
export function retryAfter(value: string | null | undefined, now: number): number | undefined {
  const v = value?.trim();
  if (!v) return undefined;
  if (/^\d+(\.\d+)?$/.test(v)) return Math.round(Number(v) * 1000);
  const at = Date.parse(v);
  return Number.isNaN(at) ? undefined : Math.max(0, at - now);
}

/** The envelope codes the contract defines. Any other is read by its HTTP status, as one with no code is. */
const CODES = new Set(['unauthenticated', 'rate_limited', 'quota_exhausted', 'overloaded', 'context_length_exceeded']);

/**
 * A refusal in the contract's envelope (`{"error":{"code":…}}`), by HTTP status or inside the stream, as the orchestrator
 * acts on it. A known code wins over the status; any other body falls back to the status. The service's own message is
 * never repeated: it could echo the request's credentials, so every message here is the app's.
 */
export function serviceFailure(status: number | null, body: unknown, retryAfterMs?: number): ServiceFailure {
  const env = body && typeof body === 'object' && 'error' in body ? (body as { error: unknown }).error : null;
  const e = env && typeof env === 'object' ? (env as { code?: unknown; reset_at?: unknown; retry_after_ms?: unknown }) : {};
  const code = typeof e.code === 'string' && CODES.has(e.code) ? e.code : '';
  const wait =
    retryAfterMs ??
    (typeof e.retry_after_ms === 'number' && Number.isFinite(e.retry_after_ms) && e.retry_after_ms >= 0
      ? Math.round(e.retry_after_ms)
      : undefined);
  const timing = wait !== undefined ? { retryAfterMs: wait } : {};
  if (code === 'quota_exhausted') {
    const resetAt =
      typeof e.reset_at === 'string' && !Number.isNaN(Date.parse(e.reset_at)) ? new Date(e.reset_at).toISOString() : undefined;
    return { code: 'quota_exhausted', message: quotaMessage(resetAt), ...(resetAt ? { resetAt } : {}) };
  }
  if (code === 'rate_limited' || (!code && status === 429)) return { code: 'rate_limit', message: MESSAGES.rate_limit, ...timing };
  if (code === 'unauthenticated' || (!code && (status === 401 || status === 403))) return { code: 'auth', message: MESSAGES.auth };
  if (code === 'overloaded' || (!code && status !== null && status >= 500))
    return { code: 'overloaded', message: MESSAGES.overloaded, ...timing };
  if (code === 'context_length_exceeded') return { code: 'invalid_request', message: MESSAGES.tooLong };
  return {
    code: status !== null && status >= 400 && status < 500 ? 'invalid_request' : 'unknown',
    message: `SiteOrigin AI could not answer this request${status ? ` (HTTP ${status})` : ''}.`
  };
}

/** A fetch that failed before any answer, as the orchestrator acts on it. */
export function transportFailure(e: unknown): ServiceFailure {
  if (isAbort(e)) return { code: 'cancelled', message: 'Canceled' };
  const text = `${String((e as { message?: unknown } | null)?.message ?? e)} ${String((e as { cause?: unknown } | null)?.cause ?? '')}`;
  return /ENOTFOUND|ECONNREFUSED|EAI_AGAIN|EHOSTUNREACH|ENETUNREACH/i.test(text)
    ? { code: 'unreachable', message: MESSAGES.unreachable }
    : { code: 'network', message: MESSAGES.network };
}

/** What a failure tells Settings and Chat about the service. A cancelled request tells them nothing. */
export function checkOf(f: ServiceFailure): ServiceCheck | null {
  const cause: ServiceCheckCause | null =
    f.code === 'cancelled'
      ? null
      : f.code === 'network' || f.code === 'unreachable'
        ? 'offline'
        : f.code === 'auth'
          ? 'auth'
          : f.code === 'rate_limit'
            ? 'rate_limit'
            : f.code === 'quota_exhausted'
              ? 'quota'
              : f.code === 'overloaded'
                ? 'busy'
                : null;
  if (f.code === 'cancelled') return null;
  return {
    ok: false,
    cause: cause ?? 'other',
    message: f.message,
    ...(f.retryAfterMs !== undefined ? { retryAfterMs: f.retryAfterMs } : {}),
    ...(f.resetAt ? { resetAt: f.resetAt } : {})
  };
}

export type WireMessage =
  | { role: 'system' | 'user'; content: string }
  | {
      role: 'assistant';
      content: string;
      tool_calls?: Array<{ id: string; type: 'function'; function: { name: string; arguments: string } }>;
    }
  | { role: 'tool'; tool_call_id: string; content: string };

/** The canonical conversation as the service reads it. Pictures are left out: the model is text only. */
export function wireMessages(system: string, items: CanonicalItem[]): WireMessage[] {
  const out: WireMessage[] = system ? [{ role: 'system', content: system }] : [];
  for (const it of items) {
    if (it.kind === 'user') out.push({ role: 'user', content: it.text });
    else if (it.kind === 'assistant')
      out.push({
        role: 'assistant',
        content: it.text,
        ...(it.toolCalls.length
          ? {
              tool_calls: it.toolCalls.map((c) => ({
                id: c.id,
                type: 'function' as const,
                function: { name: c.name, arguments: c.arguments }
              }))
            }
          : {})
      });
    else out.push({ role: 'tool', tool_call_id: it.callId, content: it.content });
  }
  return out;
}

/**
 * The tools as the service reads them: OpenAI-style functions, in the order offered, each schema with its repeated
 * shapes written once under `$defs` as the cloud adapters send them (wire-schema.ts, #5497). A schema that changes
 * nothing between turns goes out byte for byte the same, so the server's prefix cache reads it back.
 */
export function wireTools(tools: readonly ToolDefinition[]): WireTool[] {
  return tools.map((t) => ({
    type: 'function',
    function: { name: t.name, description: t.description, parameters: wireSchema(t.parameters) }
  }));
}

export type WireTool = { type: 'function'; function: { name: string; description: string; parameters: unknown } };

const FINISH: Record<string, StopReason> = { stop: 'end', tool_calls: 'tool_use', length: 'max_tokens', content_filter: 'refusal' };

/**
 * Rebuilds the stream's tool calls, strictly: the service names each call by `index`, opens it with its ID and full
 * name, and sends only argument text after that. Anything else (a call with no ID or name, an ID or name that changes,
 * one ID on two calls, arguments that aren't a JSON object) makes the whole turn's calls unusable, so none run.
 */
export class StrictToolCalls {
  private calls = new Map<number, { id: string; name: string; args: string }>();
  private broken = false;

  push(fragments: unknown) {
    if (!Array.isArray(fragments)) {
      this.broken = true;
      return;
    }
    for (const f of fragments as Array<{ index?: unknown; id?: unknown; function?: { name?: unknown; arguments?: unknown } } | null>) {
      if (!f || typeof f !== 'object' || typeof f.index !== 'number') {
        this.broken = true;
        continue;
      }
      const id = typeof f.id === 'string' && f.id ? f.id : undefined;
      const name = typeof f.function?.name === 'string' && f.function.name ? f.function.name : undefined;
      const args = f.function?.arguments;
      if (args !== undefined && typeof args !== 'string') this.broken = true;
      const call = this.calls.get(f.index);
      if (!call) {
        if (!id || !name || [...this.calls.values()].some((c) => c.id === id)) this.broken = true;
        this.calls.set(f.index, { id: id ?? '', name: name ?? '', args: typeof args === 'string' ? args : '' });
        continue;
      }
      if ((id && id !== call.id) || (name && name !== call.name)) this.broken = true;
      if (typeof args === 'string') call.args += args;
    }
  }

  get any(): boolean {
    return this.calls.size > 0;
  }

  /** The calls in index order, or null when any is unusable. */
  result(): ToolCall[] | null {
    if (this.broken) return null;
    const out: ToolCall[] = [];
    for (const [, c] of [...this.calls].sort(([a], [b]) => a - b)) {
      // A call with no arguments sends `{}`: arguments missing altogether are a call cut short.
      const parsed = safeJson(c.args);
      if (!c.id || !c.name || !parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
      out.push({ id: c.id, name: c.name, arguments: c.args });
    }
    return out;
  }
}

/** One request's outcome before it is told to the caller. `retryable`: a 401 before anything streamed. */
type Attempt =
  { kind: 'done'; event: Extract<ModelEvent, { type: 'done' }> } | { kind: 'failed'; failure: ServiceFailure; retryable?: boolean };

/**
 * What the tier's model can do, as its adapter reports it and as a teacher run on a frontier model is held to (#4919,
 * teacher.ts): native tools, its window and output cap, no pictures, and its fine-tuned profile.
 */
export function siteOriginCapabilities(): ModelCapabilities {
  return {
    toolCalling: 'native',
    streaming: true,
    strictSchemas: false,
    parallelToolCalls: true,
    contextWindowTokens: SITEORIGIN_AI_MODEL.contextWindow,
    maxOutputTokens: SITEORIGIN_AI_MODEL.maxOutput,
    contextWindowKnown: true,
    vision: false,
    // Tool schemas go out shared (wireTools): the window is fitted to what is sent.
    sharedSchemas: true,
    ...modelProfile('siteorigin')
  };
}

export class SiteOriginAdapter implements AgentModelAdapter {
  private fetchImpl: typeof globalThis.fetch;
  private now: () => number;

  constructor(private opts: SiteOriginAdapterOptions) {
    this.fetchImpl = opts.fetch ?? globalThis.fetch;
    this.now = opts.now ?? Date.now;
  }

  capabilities(): ModelCapabilities {
    return siteOriginCapabilities();
  }

  private body(req: CanonicalModelRequest): Record<string, unknown> {
    return {
      model: SITEORIGIN_AI_MODEL.id,
      messages: wireMessages(req.system, req.items),
      stream: true,
      stream_options: { include_usage: true },
      max_tokens: Math.min(req.maxOutputTokens, SITEORIGIN_AI_MODEL.maxOutput),
      ...(req.tools.length ? { tools: wireTools(req.tools) } : {})
    };
  }

  async *streamTurn(req: CanonicalModelRequest, signal: AbortSignal, note?: (n: AdapterNote) => void): AsyncIterable<ModelEvent> {
    const fail = (f: ServiceFailure): ModelEvent => {
      const check = checkOf(f);
      if (check) this.opts.onCheck?.(check);
      return {
        type: 'error',
        code: f.code,
        message: f.message,
        ...(f.retryAfterMs !== undefined ? { retryAfterMs: f.retryAfterMs } : {}),
        ...(f.resetAt ? { resetAt: f.resetAt } : {})
      };
    };
    // Only the model the tier serves: anything else is refused before a session is asked for.
    if (req.model !== SITEORIGIN_AI_MODEL.id) {
      yield { type: 'error', code: 'invalid_request', message: `SiteOrigin AI serves ${SITEORIGIN_AI_MODEL.label} only.` };
      return;
    }
    // The tier's model reads text only: a picture the message shows is refused before a session is asked for (#4261),
    // never sent as its text alone.
    if (req.items.some((it) => it.kind === 'user' && it.images?.length)) {
      yield { type: 'error', code: 'invalid_request', message: noVisionMessage('siteorigin', req.model), noVision: true };
      return;
    }
    const body = JSON.stringify(this.body(req));
    // One transparent renewal: a token refused before anything streamed is replaced and the request sent once more.
    for (let attempt = 0; ; attempt++) {
      let token: string;
      try {
        token = await this.opts.auth.token(signal);
      } catch (e) {
        yield fail(e instanceof SiteOriginAuthError ? e.failure : transportFailure(e));
        return;
      }
      if (signal.aborted) {
        yield { type: 'error', code: 'cancelled', message: 'Canceled' };
        return;
      }
      const result: Attempt = yield* this.attempt(body, token, signal);
      if (result.kind === 'done') {
        this.opts.onCheck?.({ ok: true });
        yield result.event;
        return;
      }
      // A refused token is forgotten whether the refusal came as a 401 or inside the stream; only a 401 is sent again.
      if (result.failure.code === 'auth') this.opts.auth.rejected(token);
      if (result.retryable && result.failure.code === 'auth' && attempt === 0 && !signal.aborted) {
        // The token itself is never written down: only that one was replaced.
        note?.({ kind: 'resend', reason: 'session renewed' });
        continue;
      }
      yield fail(result.failure);
      return;
    }
  }

  private async *attempt(body: string, token: string, signal: AbortSignal): AsyncGenerator<ModelEvent, Attempt> {
    const firstMs = this.opts.timeouts?.firstTokenMs ?? FIRST_TOKEN_TIMEOUT_MS;
    const idleMs = this.opts.timeouts?.idleMs ?? IDLE_TIMEOUT_MS;
    const stop = new AbortController();
    let stalled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const arm = (ms: number) => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        stalled = true;
        stop.abort();
      }, ms);
    };
    const forward = () => stop.abort();
    signal.addEventListener('abort', forward, { once: true });
    if (signal.aborted) stop.abort();
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    const ended = (): Attempt => ({
      kind: 'failed',
      failure: signal.aborted
        ? { code: 'cancelled', message: 'Canceled' }
        : stalled
          ? { code: 'network', message: MESSAGES.cutOff }
          : { code: 'network', message: MESSAGES.network }
    });
    try {
      arm(firstMs);
      let res: Response;
      try {
        res = await this.fetchImpl(`${this.opts.origin}/v1/chat/completions`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'text/event-stream', authorization: `Bearer ${token}` },
          body,
          signal: stop.signal,
          redirect: 'error'
        });
      } catch (e) {
        if (signal.aborted || stalled) return ended();
        return { kind: 'failed', failure: transportFailure(e) };
      }
      if (!res.ok) {
        const wait = retryAfter(res.headers.get('retry-after'), this.now());
        const text = await Promise.race([res.text().catch(() => ''), new Promise<string>((r) => setTimeout(() => r(''), ERROR_BODY_MS))]);
        if (signal.aborted) return ended();
        return { kind: 'failed', failure: serviceFailure(res.status, safeJson(text), wait), retryable: res.status === 401 };
      }
      if (!res.body) return { kind: 'failed', failure: { code: 'unknown', message: MESSAGES.unusable } };
      reader = res.body.getReader();
      const decoder = new TextDecoder();
      const sse = new SseParser();
      const calls = new StrictToolCalls();
      let text = '';
      let finish: string | null = null;
      let usage: TokenUsage | undefined;
      let finished = false;
      /** The model has started answering: from then on the stream is held to the idle limit, not the first token's. */
      let answering = false;
      /** This read brought the reply on: text, a tool call's fragment, its finish, or its usage. */
      let moved = false;
      /** One payload: the text it adds, or the failure it ends the request with. */
      const take = (payload: string): { failed: Attempt } | { delta: string } => {
        if (payload === '[DONE]') {
          finished = true;
          return { delta: '' };
        }
        const chunk = safeJson(payload) as
          | {
              error?: unknown;
              choices?: Array<{ delta?: { content?: unknown; tool_calls?: unknown }; finish_reason?: unknown }>;
              usage?: {
                prompt_tokens?: unknown;
                completion_tokens?: unknown;
                prompt_tokens_details?: { cached_tokens?: unknown } | null;
              } | null;
            }
          | undefined;
        // After the reply's finish only its usage is read: nothing, not even an error, can add to a finished reply or
        // change how it ended.
        const over = finish !== null;
        if (!chunk || typeof chunk !== 'object')
          return over ? { delta: '' } : { failed: { kind: 'failed', failure: { code: 'unknown', message: MESSAGES.unusable } } };
        if (chunk.error !== undefined) return over ? { delta: '' } : { failed: { kind: 'failed', failure: serviceFailure(null, chunk) } };
        const u = chunk.usage;
        if (u && typeof u.prompt_tokens === 'number' && typeof u.completion_tokens === 'number') {
          const cached = u.prompt_tokens_details?.cached_tokens;
          usage = {
            inputTokens: u.prompt_tokens,
            outputTokens: u.completion_tokens,
            ...(typeof cached === 'number' ? { cachedInputTokens: cached } : {})
          };
          moved = true;
        }
        const choice = over ? undefined : chunk.choices?.[0];
        if (!choice) return { delta: '' };
        const fragments = choice.delta?.tool_calls;
        if (fragments !== undefined) calls.push(fragments);
        if (typeof choice.finish_reason === 'string' && choice.finish_reason) finish = choice.finish_reason;
        const content = typeof choice.delta?.content === 'string' ? choice.delta.content : '';
        // A role-only frame, or an empty list of calls, isn't the model answering.
        if (content || (Array.isArray(fragments) && fragments.length) || finish !== null) answering = moved = true;
        // Once it has, any text frame keeps the reply going, an empty one included.
        else if (answering && typeof choice.delta?.content === 'string') moved = true;
        return { delta: content };
      };
      for (;;) {
        let read: Awaited<ReturnType<typeof reader.read>>;
        try {
          read = await reader.read();
        } catch {
          return ended();
        }
        const chunk = read.done ? decoder.decode() : decoder.decode(read.value, { stream: true });
        const payloads = read.done ? [...sse.push(chunk), ...sse.flush()] : sse.push(chunk);
        const tooBig: Attempt = { kind: 'failed', failure: { code: 'unknown', message: MESSAGES.unusable } };
        moved = false;
        for (const p of payloads) {
          if (p.length > MAX_PENDING_CHARS) return tooBig;
          const got = take(p);
          if ('failed' in got) return got.failed;
          if (got.delta) {
            text += got.delta;
            yield { type: 'text', delta: got.delta };
          }
          // Nothing after the end of the stream is read.
          if (finished) break;
        }
        if (read.done || finished) break;
        if (sse.pending > MAX_PENDING_CHARS) return tooBig;
        // Only a frame that brings the reply on resets the clock: a comment, a frame cut in two, or a role-only frame
        // leaves the deadline running, the first token's until the model has started answering.
        if (answering && moved) arm(idleMs);
      }
      if (!finish || !Object.hasOwn(FINISH, finish)) return { kind: 'failed', failure: { code: 'network', message: MESSAGES.cutOff } };
      const stopReason = FINISH[finish];
      // A reply cut off by its length inside a call, or with calls that can't be read, runs none of them.
      const toolCalls = stopReason === 'max_tokens' && calls.any ? [] : (calls.result() ?? null);
      if (toolCalls === null) return { kind: 'failed', failure: { code: 'unknown', message: MESSAGES.unusable } };
      for (const call of toolCalls) yield { type: 'tool_call', call };
      return {
        kind: 'done',
        event: {
          type: 'done',
          stopReason: toolCalls.length && stopReason === 'end' ? 'tool_use' : stopReason,
          text,
          toolCalls,
          ...(usage ? { usage } : {})
        }
      };
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', forward);
      if (reader) void reader.cancel().catch(() => undefined);
      stop.abort();
    }
  }
}

/**
 * Settings' connection test (#3865): one short message with no tools and no project content, through the same session
 * and endpoint a chat uses, so it proves both. `onCheck` is told what it showed.
 */
export async function testSiteOrigin(opts: SiteOriginAdapterOptions, signal: AbortSignal): Promise<ProviderTestResult> {
  const adapter = new SiteOriginAdapter(opts);
  let failed: Extract<ModelEvent, { type: 'error' }> | null = null;
  let done = false;
  for await (const ev of adapter.streamTurn(
    {
      model: SITEORIGIN_AI_MODEL.id,
      system: '',
      items: [{ kind: 'user', text: 'Reply with the word OK.' }],
      tools: [],
      maxOutputTokens: 16
    },
    signal
  )) {
    if (ev.type === 'error') failed = ev;
    if (ev.type === 'done') done = true;
  }
  if (done) return { ok: true, message: `Connected to SiteOrigin AI (${SITEORIGIN_AI_MODEL.label}).` };
  const f = failed ?? { code: 'unknown' as const, message: MESSAGES.unusable };
  return {
    ok: false,
    message: f.message,
    ...(f.code === 'network' || f.code === 'unreachable'
      ? { reason: 'offline' as const }
      : f.code === 'rate_limit' || f.code === 'overloaded'
        ? { reason: 'busy' as const }
        : {})
  };
}
