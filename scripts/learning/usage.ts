/** Numeric billing estimates for the teaching pipeline, never prompts, replies or keys. */
import { DEEPSEEK_FLASH_FIREWORKS, KIMI_FIREWORKS } from '@shared/teacher-endpoints';
import { isTeachingStop } from '@shared/teacher-limits';
import { ASTRA } from '@shared/frontier-endpoint';

// Serverless USD per million tokens (regular input, cached input, output), checked 2026-12-15 UTC.
// Kimi: https://fireworks.ai/pricing
// Use the exact 1214 listing. The general Flash rate is for another release.
// https://fireworks.ai/models/deepseek-ai/deepseek-v4p1-flash-1214
const RATES: Record<string, readonly [number, number, number]> = {
  [KIMI_FIREWORKS]: [2, 0.2, 10],
  [DEEPSEEK_FLASH_FIREWORKS]: [0.15, 0.003, 0.6]
};

export interface Charge {
  role: 'teacher' | 'consultant' | 'judge' | 'writer';
  model: string;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  estimatedUsd: number | null;
}

interface Counts {
  inputTokens?: unknown;
  cachedInputTokens?: unknown;
  outputTokens?: unknown;
}

const count = (n: unknown) => (typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 ? n : null);
const dollars = (n: number) => Math.round(n * 1e9) / 1e9;

export function charge(role: Charge['role'], model: string, usage?: Counts): Charge {
  const input = count(usage?.inputTokens);
  // https://developers.openai.com/api/docs/models/gpt-6.3-astra (standard, no explicit cache writes).
  const rates =
    role === 'consultant' && model === ASTRA.model
      ? input && input > 272_000
        ? [16, 0.8, 60]
        : [8, 0.4, 40]
      : Object.hasOwn(RATES, model)
        ? RATES[model]
        : undefined;
  const cached = count(usage?.cachedInputTokens ?? 0);
  const output = count(usage?.outputTokens);
  const priced = rates && input !== null && input > 0 && cached !== null && cached <= input && output !== null;
  return {
    role,
    model,
    inputTokens: input ?? 0,
    cachedInputTokens: cached ?? 0,
    outputTokens: output ?? 0,
    estimatedUsd: priced ? dollars(((input - cached) * rates[0] + cached * rates[1] + output * rates[2]) / 1e6) : null
  };
}

export function hostCharge(role: 'judge' | 'writer', model: string, usage: unknown): Charge {
  const u = usage as { prompt_tokens?: number; prompt_tokens_details?: { cached_tokens?: number }; completion_tokens?: number } | undefined;
  return charge(role, model, {
    inputTokens: u?.prompt_tokens,
    cachedInputTokens: u?.prompt_tokens_details?.cached_tokens,
    outputTokens: u?.completion_tokens
  });
}

export function usageSummary(charges: readonly Charge[]) {
  const groups = new Map<string, Omit<Charge, 'estimatedUsd'> & { calls: number; unpriced: number; estimatedUsd: number }>();
  for (const c of charges) {
    const id = c.role + ':' + c.model;
    const g = groups.get(id) ?? {
      role: c.role,
      model: c.model,
      calls: 0,
      inputTokens: 0,
      cachedInputTokens: 0,
      outputTokens: 0,
      estimatedUsd: 0,
      unpriced: 0
    };
    g.calls++;
    g.inputTokens += c.inputTokens;
    g.cachedInputTokens += c.cachedInputTokens;
    g.outputTokens += c.outputTokens;
    if (c.estimatedUsd === null) g.unpriced++;
    else g.estimatedUsd = dollars(g.estimatedUsd + c.estimatedUsd);
    groups.set(id, g);
  }
  const byModel = [...groups.values()];
  return {
    estimatedUsd: dollars(byModel.reduce((n, g) => n + g.estimatedUsd, 0)),
    unpriced: byModel.reduce((n, g) => n + g.unpriced, 0),
    byModel
  };
}

export interface CollectionLimit {
  limit: number;
  previous: { estimatedUsd: number; unpriced: number; verdictsWithoutUsage: number };
}

/** Stop handing out work between attempts or judge requests. In-flight work can exceed the estimate. */
export function pauseForSpend(charges: readonly Charge[], limit?: number, total?: CollectionLimit): string | undefined {
  if (limit === undefined && !total) return;
  if (total && (total.previous.unpriced || total.previous.verdictsWithoutUsage))
    return 'The collection spend history is incomplete. Check usage before spending more.';
  const { estimatedUsd, unpriced } = usageSummary(charges);
  if (unpriced) return 'A model reply could not be priced. Check usage before spending more.';
  if (limit !== undefined && estimatedUsd >= limit) return 'Reached the $' + limit + ' estimated spend threshold for this command.';
  if (total && dollars(total.previous.estimatedUsd + estimatedUsd) >= total.limit)
    return 'Reached the $' + total.limit + ' estimated spend threshold for this collection.';
}

/** Private trace coverage. A missing count differs from zero. Reasoning tokens are included in output usage. */
export class ReasoningCounts {
  generations = 0;
  withText = 0;
  withTokenCount = 0;
  reportedTokens = 0;
  tokensWithoutText = 0;
  add(trace: { text?: unknown; tokens?: unknown }) {
    this.generations++;
    const returned = typeof trace.text === 'string' && trace.text.length > 0;
    if (returned) this.withText++;
    const tokens = count(trace.tokens);
    if (tokens === null) return;
    this.withTokenCount++;
    this.reportedTokens += tokens;
    if (!returned) this.tokensWithoutText += tokens;
  }
}

/** One batch run's requests and provider replies. Only structured errors can stop the batch. */
export function recordingUsage(lines: readonly string[], runId: string, conversationId: string, reasoning?: ReasoningCounts) {
  const pending = new Map<number, { role: 'teacher' | 'consultant'; model: string; toolCallId?: string }>();
  const completed = new Set<string>();
  let answered = 0;
  const charges: Charge[] = [];
  let consulted = 0;
  let stop: string | undefined;
  let lostTeacher = false;
  for (const line of lines) {
    if (!line.includes('"requestIndex"') && !line.includes('"consult_frontier"')) continue;
    let r: {
      type: string;
      runId: string;
      conversationId: string;
      requestIndex: number;
      call: string | { id: string; name: string };
      ok?: boolean;
      toolCallId?: string;
      model: string;
      error?: { message?: string; code?: string };
      reply?: { usage?: Counts; stopReason?: string };
      trace?: { text?: unknown; tokens?: unknown };
    };
    try {
      r = JSON.parse(line);
    } catch {
      continue;
    } // The exporter reports a torn line.
    if (r.runId !== runId || r.conversationId !== conversationId) continue;
    // A billed question may end at the token limit. Count an answer only when the tool delivered it.
    if (
      r.type === 'tool_result' &&
      r.ok &&
      typeof r.call === 'object' &&
      r.call?.name === 'consult_frontier' &&
      completed.delete(r.call.id)
    )
      answered++;
    if (r.type === 'request') {
      const consult = r.call === 'frontier_consult';
      if (consult) consulted++;
      pending.set(r.requestIndex, { role: consult ? 'consultant' : 'teacher', model: r.model, toolCallId: r.toolCallId });
    }
    if (r.type === 'teacher_reasoning' && r.trace && r.call === 'turn' && pending.get(r.requestIndex)?.role === 'teacher')
      reasoning?.add(r.trace);
    if (r.type !== 'response') continue;
    const req = pending.get(r.requestIndex);
    if (req) {
      if (!r.error && req.role === 'consultant' && req.toolCallId && r.reply?.stopReason === 'end') completed.add(req.toolCallId);
      if (isTeachingStop(r.error?.message)) stop = r.error?.message;
      // A later response means the request recovered. Only an exhausted teacher connection
      // should pause a queue. A permanent refusal above can never be cleared by a later turn.
      if (req.role === 'teacher')
        lostTeacher = r.error?.code === 'network' || r.error?.code === 'unreachable' || r.error?.code === 'overloaded';
      if (!r.error) charges.push(charge(req.role, req.model, r.reply?.usage));
      pending.delete(r.requestIndex);
    }
  }
  for (const req of pending.values()) charges.push(charge(req.role, req.model));
  if (lostTeacher) stop ??= 'The teacher host remained unavailable after retries. Check service status and connectivity before resuming.';
  return { charges, consulted, answered, stop };
}
