/** Native text input shared by training, the hosted service and Builder's on-device runtime. */
import type { TeacherTarget } from '@shared/ai-students';
import type { CanonicalItem, ToolDefinition } from './types';
import { wireSchema } from './wire-schema';
export type WireMessage =
  | { role: 'system' | 'user'; content: string }
  | {
      role: 'assistant';
      content: string;
      tool_calls?: Array<{ id: string; type: 'function'; function: { name: string; arguments: string } }>;
    }
  | { role: 'tool'; tool_call_id: string; content: string; name?: string };

/** The canonical conversation as the service reads it. Pictures are left out: the model is text only. */
export function wireMessages(system: string, items: CanonicalItem[], target: TeacherTarget = 'siteorigin'): WireMessage[] {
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
