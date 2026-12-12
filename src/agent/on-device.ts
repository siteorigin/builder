/** Builder's loaded Qwen3.5 weights. A loader supplies one native generation function. This path
 * never opens the optional compatible-server provider or infers readiness from a model filename. */
import { isLocalStudent, studentModel, type LocalStudent } from '@shared/ai-students';
import { wireMessages, wireTools, type WireMessage, type WireTool } from './student-wire';
import type { AgentModelAdapter, CanonicalModelRequest, ModelCapabilities, ModelEvent } from './types';

const NATIVE_CONTEXT = 262_144;
const FINAL_RESPONSE = 32_768;

export function deviceCapabilities(windowTokens: number = NATIVE_CONTEXT): ModelCapabilities {
  if (!Number.isSafeInteger(windowTokens) || windowTokens < 1) throw new Error('The local model needs a positive context size.');
  return {
    toolCalling: 'native',
    streaming: true,
    parallelToolCalls: true,
    strictSchemas: false,
    contextWindowKnown: true,
    contextWindowTokens: Math.min(windowTokens, NATIVE_CONTEXT),
    maxOutputTokens: Math.min(windowTokens, FINAL_RESPONSE),
    prompt: 'minimal',
    toolSelection: 'compact',
    vision: false
  };
}

export interface DeviceInput {
  messages: WireMessage[];
  tools: WireTool[];
  maxOutputTokens: number;
}
export interface LoadedStudent {
  readonly target: LocalStudent;
  /** The actual context allocated on this device. */
  readonly windowTokens: number;
  generate(input: DeviceInput, signal: AbortSignal): AsyncIterable<ModelEvent>;
}

const UNAVAILABLE = 'The on-device model is no longer loaded. Try again when it is ready.';

export function deviceAdapter(model: LoadedStudent, lifetime: AbortSignal): AgentModelAdapter {
  const { target, windowTokens } = model;
  if (!isLocalStudent(target)) throw new Error('Unknown on-device student.');
  const caps = deviceCapabilities(windowTokens);
  return {
    capabilities: () => ({ ...caps }),
    async *streamTurn(request: CanonicalModelRequest, signal: AbortSignal): AsyncIterable<ModelEvent> {
      if (signal.aborted) return;
      if (lifetime.aborted || request.model !== studentModel(target)) {
        yield { type: 'error', code: 'unreachable', message: UNAVAILABLE };
        return;
      }
      if (request.items.some((item) => item.kind === 'user' && item.images?.length)) {
        yield { type: 'error', code: 'invalid_request', message: 'The on-device model reads text only.', noVision: true };
        return;
      }
      const stop = AbortSignal.any([signal, lifetime]);
      const input = {
        messages: wireMessages(request.system, request.items, target),
        tools: wireTools(request.tools, target),
        maxOutputTokens: Math.min(caps.maxOutputTokens, request.maxOutputTokens)
      };
      try {
        for await (const event of model.generate(input, stop)) {
          if (stop.aborted) break;
          yield event;
          if (event.type === 'done' || event.type === 'error') return;
        }
      } catch (error) {
        if (!stop.aborted) {
          yield { type: 'error', code: 'unknown', message: error instanceof Error ? error.message : 'The local model could not answer.' };
          return;
        }
      }
      if (!signal.aborted)
        yield lifetime.aborted
          ? { type: 'error', code: 'unreachable', message: UNAVAILABLE }
          : { type: 'error', code: 'unknown', message: 'The local model stopped before completing its answer.' };
    }
  };
}
