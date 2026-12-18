/** SiteOrigin Studio's loaded Qwen3.5 weights. A loader supplies one native generation function. This path
 * never opens the optional compatible-server provider or infers readiness from a model filename. */
import { isLocalStudent, STUDENT_PROFILE, studentModel, type LocalStudent } from '@shared/ai-students';
import { MIN_OUTPUT_TOKENS } from './budget';
import { briefDevicePrompt } from './device-prompt';
import { InvalidStudentCall, studentCalls, wireMessages, wireTools, type WireMessage, type WireTool } from './student-wire';
import type { AgentModelAdapter, CanonicalModelRequest, ModelCapabilities, ModelEvent, ModelImage } from './types';

const NATIVE_CONTEXT = 262_144;
const FINAL_RESPONSE = 32_768;

export function deviceCapabilities(windowTokens: number = NATIVE_CONTEXT): ModelCapabilities {
  if (!Number.isSafeInteger(windowTokens) || windowTokens < 1) throw new Error('The local model needs a positive context size.');
  return {
    toolCalling: STUDENT_PROFILE.toolCalling,
    streaming: true,
    parallelToolCalls: true,
    strictSchemas: false,
    contextWindowKnown: true,
    contextWindowTokens: Math.min(windowTokens, NATIVE_CONTEXT),
    maxOutputTokens: Math.min(windowTokens, FINAL_RESPONSE),
    prompt: STUDENT_PROFILE.prompt,
    toolSelection: STUDENT_PROFILE.toolSelection,
    vision: false
  };
}

export interface DevicePrompt {
  messages: WireMessage[];
  tools: WireTool[];
  /** Enable private deliberation only for this request on a supported local editor. */
  thinking?: true;
  /** Only on a dedicated image description request, with a single user message and no tools. */
  image?: ModelImage;
}
export interface DeviceInput extends DevicePrompt {
  maxOutputTokens: number;
}
export interface LoadedStudent {
  readonly target: LocalStudent;
  /** Match the prompt and tool descriptions used to train this particular checkpoint. */
  readonly editorPrompt?: 'brief';
  /** Expose the field and item editor only to models that support it. */
  readonly sectionEdits?: boolean;
  /** Enable insertion on models that support placing new sections. */
  readonly sectionInserts?: boolean;
  /** Include preview evidence in Ask only for weights taught with it. */
  readonly pageEvidence?: boolean;
  /** The actual context allocated on this device. */
  readonly windowTokens: number;
  /** Native generation ceiling when this engine has one below its context window. */
  readonly outputTokens?: number;
  /** Additional private output budget. Omitted by loaders without a thinking switch. */
  readonly thinkingTokens?: number;
  /** Opt in only when the loaded runtime can see the small copy supplied for alt text. */
  readonly canDescribeImages?: boolean;
  /** Count the fully templated prompt, including tools and any image. A loader that tokenizes
   * inside generate instead must cap the reply to the space remaining there. */
  countInputTokens?(prompt: DevicePrompt, signal: AbortSignal): number | Promise<number>;
  generate(input: DeviceInput, signal: AbortSignal): AsyncIterable<ModelEvent>;
}

const UNAVAILABLE = 'The on-device model is no longer loaded. Try again when it is ready.';

export function deviceAdapter(
  model: LoadedStudent,
  lifetime: AbortSignal,
  purpose: 'assistant' | 'description' | 'thinking' = 'assistant'
): AgentModelAdapter {
  const { target, windowTokens } = model;
  if (!isLocalStudent(target)) throw new Error('Unknown on-device student.');
  const caps = deviceCapabilities(windowTokens);
  if (model.outputTokens !== undefined) {
    if (!Number.isSafeInteger(model.outputTokens) || model.outputTokens < 1) throw new Error('Invalid device output limit.');
    const extra = purpose === 'thinking' ? (model.thinkingTokens ?? 0) : 0;
    if (purpose === 'thinking' && (!Number.isSafeInteger(extra) || extra < 1)) throw new Error('Invalid local thinking limit.');
    caps.maxOutputTokens = Math.min(caps.maxOutputTokens, model.outputTokens + extra);
  }
  if (purpose !== 'description') {
    if (model.sectionEdits) caps.sectionEdits = true;
    if (model.sectionEdits && model.sectionInserts) caps.sectionInserts = true;
    if (model.pageEvidence) caps.pageEvidence = true;
  }
  caps.vision = purpose === 'description' && model.canDescribeImages === true;
  return {
    capabilities: () => ({ ...caps }),
    contextHelp: () => 'Shorten your message or choose a model with more room from the chat menu.',
    async *streamTurn(request: CanonicalModelRequest, signal: AbortSignal): AsyncIterable<ModelEvent> {
      if (signal.aborted) return;
      if (lifetime.aborted || request.model !== studentModel(target)) {
        yield { type: 'error', code: 'unreachable', message: UNAVAILABLE };
        return;
      }
      const [first] = request.items;
      const image =
        caps.vision &&
        !request.tools.length &&
        !request.system &&
        request.items.length === 1 &&
        first.kind === 'user' &&
        first.images?.length === 1
          ? first.images[0]
          : undefined;
      if (purpose === 'description' && !image) {
        yield {
          type: 'error',
          code: 'invalid_request',
          message: 'Image descriptions need one picture and an instruction.',
          noVision: true
        };
        return;
      }
      if (
        !image &&
        request.items.some((item) => (item.kind === 'user' && item.images?.length) || (item.kind === 'tool_result' && item.image))
      ) {
        yield { type: 'error', code: 'invalid_request', message: 'The on-device model reads text only.', noVision: true };
        return;
      }
      const stop = AbortSignal.any([signal, lifetime]);
      try {
        const native: DevicePrompt = {
          messages: wireMessages(request.system, request.items, target),
          tools: wireTools(request.tools, target),
          ...(image ? { image } : {})
        };
        const shaped = model.editorPrompt === 'brief' ? briefDevicePrompt(native) : native;
        const prompt: DevicePrompt = purpose === 'thinking' ? { ...shaped, thinking: true } : shaped;
        let maxOutputTokens = Math.min(caps.maxOutputTokens, request.maxOutputTokens);
        if (model.countInputTokens) {
          const promptTokens = await model.countInputTokens(prompt, stop);
          stop.throwIfAborted();
          if (!Number.isSafeInteger(promptTokens) || promptTokens < 0)
            throw new Error('The on-device model returned an invalid input token count.');
          const windowTokens = caps.contextWindowTokens;
          const room = windowTokens - promptTokens;
          if (room < Math.min(maxOutputTokens, MIN_OUTPUT_TOKENS)) {
            yield {
              type: 'error',
              code: 'invalid_request',
              message: 'The request leaves too little room for a reply on this device.',
              context: { windowTokens, promptTokens }
            };
            return;
          }
          maxOutputTokens = Math.min(maxOutputTokens, room);
        }
        for await (const event of model.generate({ ...prompt, maxOutputTokens }, stop)) {
          if (stop.aborted) break;
          if (event.type === 'done') {
            // A cutoff can leave a complete edit followed by half a second call. Retry the whole turn.
            if (event.stopReason === 'max_tokens' && event.toolCalls.length) {
              yield { ...event, toolCalls: [] };
              return;
            }
            if (event.stopReason === 'tool_use' && !event.toolCalls.length) throw new InvalidStudentCall('');
            studentCalls(event.toolCalls);
          }
          yield event;
          if (event.type === 'done' || event.type === 'error') return;
        }
      } catch (error) {
        if (!stop.aborted) {
          if (error instanceof InvalidStudentCall)
            yield { type: 'error', code: 'invalid_request', message: error.message, malformed: true };
          else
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
