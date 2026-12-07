import type { ProviderId, TokenUsage } from '@shared/api';
import { noVisionMessage } from './models';
import type { AgentModelAdapter, ModelEvent, ModelImage } from './types';

/**
 * One instruction and one picture, sent outside chat as a request of its own (#4261): describing a library image for
 * its alt text, say. Nothing from a project goes with it unless the instruction says it.
 */
export interface ImageRequest {
  instruction: string;
  image: ModelImage;
  /** Room for the reply, and for a reasoning model's thinking before it. Capped by the model's own limit. */
  maxOutputTokens?: number;
}

type ModelError = Omit<Extract<ModelEvent, { type: 'error' }>, 'type' | 'noVision'>;

/**
 * What the model wrote about the picture, or why it wrote nothing. `no-vision`: the model can't see pictures, so the
 * request was never sent, or a local server would not take the picture; asking the same model again will not help.
 * `failed`: anything else (a refused key, a busy provider, a cancelled request, a reply cut off), as the adapter
 * classified it.
 */
export type ImageReading =
  | { ok: true; text: string; usage?: TokenUsage }
  | { ok: false; reason: 'no-vision'; message: string }
  | ({ ok: false; reason: 'failed' } & ModelError);

/** Room enough for a short description and the thinking a reasoning model does first. */
export const IMAGE_READING_TOKENS = 4096;

const CANCELLED: ImageReading = { ok: false, reason: 'failed', code: 'cancelled', message: 'Canceled' };

/**
 * Sends `request` to an opened adapter and returns the model's text. A model the adapter says can't see pictures
 * (`capabilities().vision`: `modelSees` for a hosted model, the server's report or else the profile for a local one,
 * never for the free SiteOrigin tier) is refused before anything is sent, rather than sent the instruction alone.
 * `signal` cancels it, as it cancels a chat turn.
 */
export async function readImage(
  opened: { adapter: AgentModelAdapter; model: string; provider: ProviderId },
  request: ImageRequest,
  signal: AbortSignal
): Promise<ImageReading> {
  if (signal.aborted) return CANCELLED;
  const { adapter, model, provider } = opened;
  const capabilities = adapter.capabilities();
  if (!capabilities.vision) return { ok: false, reason: 'no-vision', message: noVisionMessage(provider, model) };
  let done: Extract<ModelEvent, { type: 'done' }> | undefined;
  let error: Extract<ModelEvent, { type: 'error' }> | undefined;
  // No tools and no instructions apart from the message's own: the adapters send a plain request and read plain text.
  for await (const ev of adapter.streamTurn(
    {
      model,
      system: '',
      items: [{ kind: 'user', text: request.instruction, images: [request.image] }],
      tools: [],
      maxOutputTokens: Math.min(request.maxOutputTokens ?? IMAGE_READING_TOKENS, capabilities.maxOutputTokens),
      once: true
    },
    signal
  )) {
    if (ev.type === 'done') done = ev;
    else if (ev.type === 'error') error = ev;
    if (done || error) break;
  }
  // A stop that lands with the last event still wins: the caller has moved on.
  if (signal.aborted) return CANCELLED;
  if (error) {
    const { type: _type, noVision, ...rest } = error;
    return noVision ? { ok: false, reason: 'no-vision', message: rest.message } : { ok: false, reason: 'failed', ...rest };
  }
  if (!done) return { ok: false, reason: 'failed', code: 'network', message: 'The response ended unexpectedly.' };
  const text = done.text.trim();
  // Only a finished answer counts: one cut off partway may stop mid-sentence, and a refusal is no description.
  if (done.stopReason === 'max_tokens')
    return {
      ok: false,
      reason: 'failed',
      code: 'invalid_request',
      message: 'The model ran out of room before it finished reading the image.'
    };
  if (done.stopReason === 'refusal')
    return { ok: false, reason: 'failed', code: 'invalid_request', message: 'The model declined to read the image.' };
  if (done.stopReason !== 'end' || done.toolCalls.length || !text)
    return { ok: false, reason: 'failed', code: 'unknown', message: 'The model returned nothing about the image.' };
  return { ok: true, text, ...(done.usage ? { usage: done.usage } : {}) };
}
