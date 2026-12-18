/** Provider-independent model contract. Adapters translate to and from provider protocols. */
import type { ProviderTestResult, TokenUsage } from '@shared/api';
import type { ToolSelection } from '@shared/ai-routing';
import type { PromptProfile } from '@shared/local-models';

export interface ModelCapabilities {
  toolCalling: 'native' | 'constrained-json';
  streaming: boolean;
  strictSchemas: boolean;
  parallelToolCalls: boolean;
  contextWindowTokens: number;
  maxOutputTokens: number;
  /** The window was reported by the server or set by the author, rather than assumed from the model's profile. */
  contextWindowKnown?: boolean;
  /** Tool schemas go out with their repeated shapes written once (wire-schema.ts), so they are measured that way. */
  sharedSchemas?: boolean;
  /** The model takes a picture beside a tool's result and can see it (#3273): a tool asks for none otherwise. */
  vision?: boolean;
  /** `minimal`: the model was fine-tuned for SiteOrigin Studio and gets the short system message (PromptProfile, #3862). */
  prompt?: PromptProfile;
  /**
   * Which tools start open. A compact model gets single-field edits even with a large context window.
   * The hosted and frontier models can open full operation groups on demand.
   */
  toolSelection?: ToolSelection;
  /** Allow a single field or list edit using the last page read. */
  sectionEdits?: boolean;
  /** Offer a separate insert action that cannot overwrite a matching placement. */
  sectionInserts?: boolean;
  /** Answer page questions with measured HTML alongside the saved content. */
  pageEvidence?: boolean;
}

/**
 * A picture for a model that can see it, as base64 (#4261): JPEG, or PNG to keep transparency. Never written to a
 * record of the run.
 */
export interface ModelImage {
  mediaType: 'image/jpeg' | 'image/png';
  data: string;
  /** Its size in pixels, when known: what it costs the request is counted from it (budget.ts). */
  width?: number;
  height?: number;
}

/**
 * A picture a tool's result carries for a model that can see it (#3273): a small JPEG of a website inspect_website
 * opened. Sent beside the result's text, never inside it.
 */
export interface ToolImage extends ModelImage {
  mediaType: 'image/jpeg';
  width: number;
  height: number;
  bytes: number;
}

export interface ToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  /**
   * What a grammar-constrained local model reads beside the tool's signature, which already shows every field: the
   * description's rules in fewer words, or nothing when the name and signature say it all. Absent: the description.
   */
  brief?: string;
}

export interface ToolCall {
  id: string;
  name: string;
  /** Raw JSON arguments exactly as produced by the model. */
  arguments: string;
}

export type CanonicalItem =
  /**
   * `images`: the pictures the message shows beside its text, in order (#4261, #4538), for a model that can see them;
   * refused by one that can't.
   */
  | { kind: 'user'; text: string; images?: ModelImage[] }
  | { kind: 'assistant'; text: string; toolCalls: ToolCall[]; providerData?: unknown }
  | { kind: 'tool_result'; callId: string; name: string; content: string; isError?: boolean; image?: ToolImage };

export interface CanonicalModelRequest {
  /** Request the hosted Welcome adapter. Never part of the prompt, including on the final tool-free turn. */
  themeFinder?: true;
  model: string;
  system: string;
  items: CanonicalItem[];
  tools: ToolDefinition[];
  maxOutputTokens: number;
  /**
   * How many of `tools`, from the first, are the run's own and stay as they are while it works: the rest are made from
   * the project as it is now and may change, or come and go, from one turn to the next. A provider's cache can then
   * keep the first ones apart, so a change to the others leaves them cached. Unset: all of them may change.
   */
  stableTools?: number;
  /**
   * How much of `system`, in characters from its start, stays as it is while the run works: the rest says what the
   * project has now (its fonts, its collections, the brief and to-do list) and may change from one turn to the next.
   * Unset: all of it may change.
   */
  stableSystem?: number;
  /**
   * No later request sends this one's conversation again (the code fixer's, each with its own copy of the source): a
   * provider's cache keeps only the instructions, not the rest at a price no request reads back.
   */
  once?: boolean;
  /**
   * The request is an edit's, which may change the site, not a question's (#5810): a grammar-held local model that has
   * just read Studio Help is told to answer only if that covers everything asked (constrained.ts finishHint). Set by
   * the orchestrator only on the request it sends, never the one learning mode records. Unset: a question's.
   */
  edits?: boolean;
}

export type StopReason = 'end' | 'tool_use' | 'max_tokens' | 'refusal' | 'other';

/** What a context error says about the loaded window and the request, in tokens, when it says anything. */
export interface ContextOverflow {
  windowTokens?: number;
  promptTokens?: number;
  /** The refused request carried the adapter's own correction, so it is not the request the caller sent. */
  retried?: boolean;
}

/**
 * `unreachable`: nothing answered at the server's address, so retrying at once will not help. `quota_exhausted`: a free
 * allowance is used up until it resets (the SiteOrigin AI tier), so retrying before then will not help either.
 */
export type ModelErrorCode =
  'auth' | 'rate_limit' | 'quota_exhausted' | 'overloaded' | 'network' | 'unreachable' | 'invalid_request' | 'cancelled' | 'unknown';

export type ModelEvent =
  | { type: 'text'; delta: string }
  | { type: 'tool_call'; call: ToolCall }
  | { type: 'done'; stopReason: StopReason; text: string; toolCalls: ToolCall[]; providerData?: unknown; usage?: TokenUsage }
  /** `setup`: the server or model is not usable as set up (not this request's fault), so the fix is in AI settings. */
  /** `billing`: the provider account has no credit or quota left, so the fix is on the provider's billing page. */
  /** `resetAt`: with `quota_exhausted`, when the allowance resets (an ISO 8601 time), when the service said. */
  /**
   * `stalled`: the model stopped answering (no first token, or a long gap in the reply); `malformed`: its replies were
   * not actions the app could use, however it was corrected. Either is the model's, which a stronger tier may not do (#3866).
   */
  /**
   * `noVision`: the model can't see the picture the request carried (#4261), so the request was not sent, or a local
   * server would not take it. Sending the same request again will not help.
   */
  | {
      type: 'error';
      code: ModelErrorCode;
      message: string;
      retryAfterMs?: number;
      context?: ContextOverflow;
      setup?: 'server' | 'chat';
      billing?: true;
      resetAt?: string;
      stalled?: true;
      malformed?: true;
      noVision?: true;
    };

/**
 * Something an adapter did within one request that its events do not show (#1566): the request sent to the server
 * again, changed (a correction after a reply it could not use, a fallback the server needed, a smaller reply budget).
 * `reason` names it; the rest says what changed, and a correction keeps the reply that could not be used.
 */
export type AdapterNote =
  | ({ kind: 'resend'; reason: string } & Record<string, unknown>)
  | { kind: 'reasoning'; trace: import('./open-reasoning').OpenReasoning; finish: string | null };

export interface AgentModelAdapter {
  capabilities(): ModelCapabilities;
  /** `note`: told of resends and of open teacher reasoning for the recorder alone. */
  streamTurn(request: CanonicalModelRequest, signal: AbortSignal, note?: (n: AdapterNote) => void): AsyncIterable<ModelEvent>;
  /** How the author gives the model a context of at least `tokens` tokens, when the adapter knows its server. */
  contextHelp?(tokens: number): string;
}

/** Options shared by the provider adapters. Tests inject `fetch` to replay recorded wire traffic. */
export interface AdapterOptions {
  fetch?: typeof globalThis.fetch;
  baseURL?: string;
}

/** Never says "API key": the key is fine, and the account behind it is what needs credit (#3388). */
const NO_CREDIT =
  'The provider account has no remaining credit or quota, or has reached a spending limit. Check its billing page: a new account needs prepaid credit before its key can be used.';
const noCredit = () => ({ code: 'invalid_request' as const, message: NO_CREDIT, billing: true as const });
/** OpenAI says it with a code; Anthropic with an ordinary `invalid_request_error` that only its words tell apart. */
const NO_CREDIT_CODES = /insufficient_quota|billing|credit_balance|spend_limit/i;
const NO_CREDIT_WORDS = /credit balance is too low|specified (workspace )?API usage limits/i;
const KEY_LIKE = /sk-[A-Za-z0-9_-]{8,}/g;
export const redact = (s: string) => s.replace(KEY_LIKE, 'sk-…');

/** The recorder has already removed both configured keys. Preserve a word ending in
 * "sk" inside a lower-case slug like "ask-before-you-start". Still mask standalone
 * tokens, provider prefixes and opaque values, even alongside a slug in the same line. */
export function redactRecording(s: string) {
  return s.replace(KEY_LIKE, (token, index: number) => {
    const withinWord = index > 0 && /[a-z]/.test(s[index - 1]);
    const slug = /^sk-(?:[a-z]{1,16}-)+[a-z]{1,16}$/.test(token);
    const provider = /^sk-(?:proj|svcacct|admin|ant|or|live|test)-/.test(token);
    return withinWord && slug && !provider && !token.includes('sk-', 3) ? token : 'sk-…';
  });
}

/**
 * Build something with these environment variables out of sight, then put them back exactly as they were. The
 * provider SDKs read headers such as `ANTHROPIC_CUSTOM_HEADERS` only while a client is constructed, which is
 * synchronous, so nothing else can observe the gap.
 */
export function withoutEnv<T>(names: string[], make: () => T): T {
  const saved = names.map((name) => [name, process.env[name]] as const);
  for (const name of names) delete process.env[name];
  try {
    return make();
  } finally {
    for (const [name, value] of saved) if (value !== undefined) process.env[name] = value;
  }
}

/**
 * Classify a provider error code or type that arrived without an HTTP status, such as an SSE `error` or
 * `response.failed` event after a 200 response. Returns null when the code says nothing useful.
 */
export function classifyProviderCode(
  code: unknown,
  message?: string,
  retryAfterMs?: number
): { code: ModelErrorCode; message: string; retryAfterMs?: number; billing?: true } | null {
  const c = String(code ?? '').toLowerCase();
  const msg = redact(String(message ?? ''));
  if (NO_CREDIT_CODES.test(c) || NO_CREDIT_WORDS.test(msg)) return noCredit();
  if (!c) return null;
  if (/rate_limit|too_many_requests/.test(c))
    return { code: 'rate_limit', message: 'The provider is rate limiting requests.', retryAfterMs };
  if (/overloaded|server_error|internal_error|api_error|service_unavailable|timeout|unavailable/.test(c))
    return { code: 'overloaded', message: 'The provider is temporarily unavailable.', retryAfterMs };
  if (/authentication|permission|invalid_api_key|unauthorized/.test(c))
    return { code: 'auth', message: 'The API key was rejected. Check it in Settings.' };
  if (/invalid_request|invalid_prompt|not_found|context_length|bad_request|unsupported/.test(c))
    return { code: 'invalid_request', message: msg || c };
  return null;
}

/**
 * What a failed key check says (#3387): the provider's words, with the cause a person can act on named apart from
 * them, so Settings can say what to do (get a new key, add credit, try again) rather than repeat an error.
 */
export function checkFailure(e: unknown, model: string): ProviderTestResult {
  const err = classifyHttpError(e);
  if (err.billing) return { ok: false, message: err.message, billing: true };
  // A 403 is a key the provider knows but won't let do this (a restricted key, a project without the model, a region):
  // a new key of the same kind would fail the same way, so it isn't reported as a refused key.
  if (err.code === 'auth' && (e as { status?: number }).status === 403) return { ok: false, message: err.message, reason: 'access' };
  if (err.code === 'auth') return { ok: false, message: err.message, reason: 'key' };
  if (err.code === 'network' || err.code === 'unreachable') return { ok: false, message: err.message, reason: 'offline' };
  if (err.code === 'overloaded' || err.code === 'rate_limit') return { ok: false, message: err.message, reason: 'busy' };
  if (err.code === 'invalid_request' && (e as { status?: number }).status === 404)
    return { ok: false, message: `The model ${model} isn’t available to this key.`, reason: 'model' };
  if (err.code === 'invalid_request') return { ok: false, message: `${model}: ${err.message}` };
  return { ok: false, message: err.message };
}

/** Every structured code or type on an SDK error, joined, so a generic value never masks a specific one. */
export function errorCodes(e: unknown): string {
  const err = e as { code?: unknown; type?: unknown; error?: { type?: unknown; code?: unknown; error?: { type?: unknown } } } | null;
  return [err?.code, err?.type, err?.error?.code, err?.error?.type, err?.error?.error?.type]
    .filter((x) => typeof x === 'string' && x)
    .join(' ');
}

/** A request the caller aborted, as opposed to a provider error whose text happens to mention aborting. */
export function isAbort(e: unknown): boolean {
  const err = e as { name?: string; message?: string; status?: number } | null;
  if (err?.status) return false;
  return (
    err?.name === 'AbortError' ||
    err?.name === 'APIUserAbortError' ||
    /^(request was aborted|this operation was aborted|the operation was aborted)/i.test(String(err?.message ?? ''))
  );
}

export function classifyHttpError(e: unknown): { code: ModelErrorCode; message: string; retryAfterMs?: number; billing?: true } {
  const err = e as { status?: number; message?: string; name?: string; headers?: Record<string, string> | Headers };
  if (isAbort(e)) return { code: 'cancelled', message: 'Canceled' };
  const status = err?.status;
  const header = (k: string): string | undefined => {
    const h = err?.headers;
    if (!h) return undefined;
    if (typeof (h as Headers).get === 'function') return (h as Headers).get(k) ?? undefined;
    return (h as Record<string, string>)[k];
  };
  const retryAfter = Number(header('retry-after'));
  const retryAfterMs = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : undefined;
  const msg = redact(String(err?.message ?? e));
  const codes = errorCodes(e);
  // Ahead of the status: no credit arrives as a 400, 402, 403 or 429, or inside a stream with none.
  if (
    status === 402 ||
    NO_CREDIT_CODES.test(codes) ||
    ((!status || status === 400) && NO_CREDIT_WORDS.test(msg)) ||
    (status === 429 && /insufficient_quota|spend_limit_reached/.test(msg))
  )
    return noCredit();
  if (status === 401 || status === 403) return { code: 'auth', message: 'The API key was rejected. Check it in Settings.' };
  if (status === 429) return { code: 'rate_limit', message: 'The provider is rate limiting requests.', retryAfterMs };
  if (status === 529 || (status && status >= 500))
    return { code: 'overloaded', message: 'The provider is temporarily unavailable.', retryAfterMs };
  if (status === 400 || status === 404 || status === 413 || status === 422) return { code: 'invalid_request', message: msg };
  // Errors delivered inside a stream carry a code or type instead of a status.
  if (!status) {
    const byCode = classifyProviderCode(codes, msg, retryAfterMs);
    if (byCode) return byCode;
  }
  // The SDKs report a request that never reached the provider as "Connection error.", with the reason only in its cause.
  const cause = redact(String((e as { cause?: unknown } | null)?.cause ?? ''));
  if (
    /fetch failed|ENOTFOUND|ECONNRESET|ECONNREFUSED|ETIMEDOUT|socket hang up|network|terminated|timed out|^connection error/i.test(msg) ||
    /fetch failed|ENOTFOUND|ECONNRESET|ECONNREFUSED|ETIMEDOUT|socket hang up/i.test(cause)
  )
    return { code: 'network', message: 'Could not reach the provider. Check your network connection.' };
  return { code: 'unknown', message: msg };
}

/**
 * A request's instructions as a provider is sent them: the part that stays as it is while the run works, then the part
 * that says what the project has now, when there is one (see `stableSystem`). Neither is empty.
 */
export function systemParts(req: Pick<CanonicalModelRequest, 'system' | 'stableSystem'>): string[] {
  const at = req.stableSystem ?? 0;
  if (!req.system) return [];
  if (at <= 0 || at >= req.system.length) return [req.system];
  const [stable, live] = [req.system.slice(0, at), req.system.slice(at)];
  return stable.trim() && live.trim() ? [stable, live] : [req.system];
}

/** How many of a request's tools stay as they are while the run works, when some do and some may not; 0 otherwise. */
export function stableToolCount(req: Pick<CanonicalModelRequest, 'tools' | 'stableTools'>): number {
  const n = req.stableTools ?? 0;
  return n > 0 && n < req.tools.length ? n : 0;
}
