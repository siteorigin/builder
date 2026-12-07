/**
 * What the first model turn of a run costs before the model reads a word of the conversation (#3867): its system
 * prompt, the tools selected for it, and the whole request, for every profile `perf:prompt` measures, the cloud
 * providers and the local ones (a model fine-tuned for Builder on the minimal prompt, and general models on the full
 * prompt with grammar-constrained JSON). Small windows leave no room to grow, so these are the numbers that show a
 * prompt or a tool selection creeping up.
 *
 * Two readings of the same turn. The model's input, as the app estimates it when it fits a run into a window
 * (`estimateRequestTokens`: a constrained model reads its tools as signatures in the system prompt, a cloud model reads
 * their schemas). And the request body as it went over the wire, which for a constrained model also carries the
 * grammar the server enforces (`response_format`) and which the model itself never reads.
 */
import { estimateRequestTokens } from '../../src/agent/budget';
import { estimateTokens } from '../../src/shared/tokens';
import type { AgentModelAdapter, CanonicalModelRequest, ModelCapabilities } from '../../src/agent/types';
import type { Measured } from './results';

export interface FirstTurn {
  /** What the orchestrator handed the adapter for the run's first turn. */
  request: CanonicalModelRequest;
  capabilities: ModelCapabilities;
  /** The first request body the adapter sent, as sent. */
  body: string;
}

/**
 * The adapter as it is, except that it hands `onFirst` the first request the run gives it, before it sends anything.
 * Later turns (a resend, a nudge, the next step) leave the capture as it was.
 */
export function capturingFirstTurn(
  adapter: AgentModelAdapter,
  onFirst: (request: CanonicalModelRequest, capabilities: ModelCapabilities) => void
): AgentModelAdapter {
  let seen = false;
  return {
    capabilities: () => adapter.capabilities(),
    streamTurn(request, signal, note) {
      if (!seen) {
        seen = true;
        onFirst(structuredClone(request), adapter.capabilities());
      }
      return adapter.streamTurn(request, signal, note);
    },
    ...(adapter.contextHelp ? { contextHelp: (tokens: number) => adapter.contextHelp!(tokens) } : {})
  };
}

/** The first turn's budget, as metrics: token estimates are counts, the body's size is bytes. */
export function firstTurnBudget(turn: FirstTurn): Record<string, Measured> {
  const { request, capabilities, body } = turn;
  const constrained = capabilities.toolCalling === 'constrained-json';
  const shared = !!capabilities.sharedSchemas;
  const m: Record<string, Measured> = {};
  const count = (name: string, value: number) => (m[name] = { unit: 'count', value });
  count('systemTokens', estimateTokens(request.system));
  count('selectedTools', request.tools.length);
  count('toolTokens', estimateRequestTokens('', request.tools, [], constrained, shared));
  count('firstTurnTokens', estimateRequestTokens(request.system, request.tools, request.items, constrained, shared));
  count('windowTokens', capabilities.contextWindowTokens);
  m.firstTurnWireBytes = { unit: 'bytes', value: Buffer.byteLength(body) };
  count('firstTurnWireTokens', estimateTokens(body));
  const grammar = (JSON.parse(body) as { response_format?: unknown }).response_format;
  if (grammar !== undefined) m.responseFormatBytes = { unit: 'bytes', value: Buffer.byteLength(JSON.stringify(grammar)) };
  return m;
}

/** One streamed `/chat/completions` reply that ends the run: plain text for native tool calling, the finish action for constrained JSON. */
export function finalChatReply(text: string, constrained: boolean): Response {
  const content = constrained ? JSON.stringify({ brief_status: 'Done', action: { tool: 'finish', args: { message: text } } }) : text;
  const chunk = (delta: Record<string, unknown>, finish: string | null = null) => ({
    id: 'chatcmpl-bench',
    object: 'chat.completion.chunk',
    choices: [{ index: 0, delta, finish_reason: finish }]
  });
  const frames = [chunk({ role: 'assistant' }), chunk({ content }), chunk({}, 'stop')];
  return new Response(frames.map((f) => `data: ${JSON.stringify(f)}\n\n`).join('') + 'data: [DONE]\n\n', {
    status: 200,
    headers: { 'content-type': 'text/event-stream' }
  });
}
