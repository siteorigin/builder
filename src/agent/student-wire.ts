/** Native text input shared by training, the hosted service and Builder's on-device runtime. */
import type { TeacherTarget } from '@shared/ai-students';
import { safeJson } from './sse';
import type { CanonicalItem, ToolCall, ToolDefinition } from './types';
import { wireSchema } from './wire-schema';

type FunctionCall<A> = { id: string; type: 'function'; function: { name: string; arguments: A } };
export type WireMessage<A = Record<string, unknown>> =
  | { role: 'system' | 'user'; content: string }
  | {
      role: 'assistant';
      content: string;
      tool_calls?: FunctionCall<A>[];
    }
  | { role: 'tool'; tool_call_id: string; content: string; name?: string };

export class InvalidStudentCall extends Error {
  constructor(readonly callId: string) {
    super('The model returned an incomplete or invalid tool call.');
  }
}

/** Qwen's templates iterate over the argument object. Decode only its outer JSON layer.
 * Strings inside it (including numeric text and embedded JSON) are part of the author's data. */
export function studentCalls(calls: ToolCall[]): FunctionCall<Record<string, unknown>>[] {
  const seen = new Set<string>();
  return calls.map((call) => {
    const args = safeJson(call.arguments);
    if (!call.id?.trim() || !call.name?.trim() || seen.has(call.id) || !args || typeof args !== 'object' || Array.isArray(args))
      throw new InvalidStudentCall(call.id);
    seen.add(call.id);
    return { id: call.id, type: 'function', function: { name: call.name, arguments: args as Record<string, unknown> } };
  });
}

/** Training examples and native prompts go straight to the student's chat template. */
export function wireMessages(system: string, items: CanonicalItem[], target: TeacherTarget = 'siteorigin'): WireMessage[] {
  return mapMessages(system, items, target, studentCalls);
}

/** Chat Completions carries JSON text over HTTP. The service decodes it before applying the template. */
export function hostedMessages(system: string, items: CanonicalItem[]): WireMessage<string>[] {
  return mapMessages<string>(system, items, 'siteorigin', (calls) =>
    calls.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: c.arguments } }))
  );
}

function mapMessages<A>(
  system: string,
  items: CanonicalItem[],
  target: TeacherTarget,
  encode: (calls: ToolCall[]) => FunctionCall<A>[]
): WireMessage<A>[] {
  const out: WireMessage<A>[] = system ? [{ role: 'system', content: system }] : [];
  for (const it of items) {
    if (it.kind === 'user') out.push({ role: 'user', content: it.text });
    else if (it.kind === 'assistant')
      out.push({
        role: 'assistant',
        content: it.text,
        ...(it.toolCalls.length ? { tool_calls: encode(it.toolCalls) } : {})
      });
    else out.push({ role: 'tool', tool_call_id: it.callId, ...(target === 'siteorigin' ? {} : { name: it.name }), content: it.content });
  }
  return out;
}

/**
 * The tools as the service reads them: OpenAI-style functions, in the order offered, each schema with its repeated
 * shapes written once under `$defs` as the cloud adapters send them (wire-schema.ts, #5497). A schema that changes
 * nothing between turns goes out byte for byte the same, so the server's prefix cache reads it back.
 */
export function wireTools(tools: readonly ToolDefinition[], target: TeacherTarget = 'siteorigin'): WireTool[] {
  return tools.map((t) => ({
    type: 'function',
    function: { name: t.name, description: t.description, parameters: target === 'siteorigin' ? wireSchema(t.parameters) : t.parameters }
  }));
}

export type WireTool = { type: 'function'; function: { name: string; description: string; parameters: unknown } };
