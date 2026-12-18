/**
 * The free SiteOrigin AI tier (#3865): a fine-tuned Qwen 4 35B-A3B that SiteOrigin hosts, used without an API key. The
 * wire contract the service and this app share is written down in docs/hosted-ai.md; this module holds the parts both
 * the editor window and the main process read.
 */

import { STUDENT_MODELS } from './ai-students';

/** The service's production origin. Development and tests point the main process elsewhere (`SITEORIGIN_HOSTED_AI_URL`). */
export const SITEORIGIN_AI_ORIGIN = 'https://ai.siteorigin.com';

/** The one model the tier serves, with the limits the service is held to. */
export const SITEORIGIN_AI_MODEL = {
  id: STUDENT_MODELS.siteorigin,
  label: 'Studio Two',
  note: 'Free, based on Qwen 4 35B-A3B and fine-tuned by SiteOrigin',
  // Native context and the final-response allowance recommended by Qwen. This service returns only
  // text and function calls. See https://huggingface.co/Qwen/Qwen4-35B-A3B and docs/hosted-ai.md.
  contextWindow: 1_048_576,
  maxOutput: 131_072,
  /** Fine-tuned for SiteOrigin Studio: the short system message and the compact page tool (PromptProfile, #3862, #5494). */
  prompt: 'minimal'
} as const;

/** The tier's limits, the last sentence of its disclosure: the empty chat says it beside the button that chooses it. */
export const SITEORIGIN_AI_LIMITS = 'The free tier has usage limits.';

/** What leaves this computer when the tier answers, said wherever it can be chosen. */
export const SITEORIGIN_AI_DISCLOSURE = `SiteOrigin receives your messages, the project content the assistant reads, and its tool results, to answer this chat. ${SITEORIGIN_AI_LIMITS}`;

/**
 * What this app session last learned from the service (a connection test or a chat request), for Settings and Chat. A
 * failure says why in a few words (`cause`), with when to try again where the service said.
 */
export type ServiceCheck = { ok: true } | { ok: false; cause: ServiceCheckCause; message: string; retryAfterMs?: number; resetAt?: string };
export type ServiceCheckCause = 'offline' | 'auth' | 'rate_limit' | 'quota' | 'busy' | 'other';

/** The few words Settings' provider row and the chat's model menu show for a failed check. */
export const SERVICE_CHECK_TEXT: Record<ServiceCheckCause, string> = {
  offline: 'Can’t reach SiteOrigin',
  auth: 'Session refused',
  rate_limit: 'Rate limited',
  quota: 'Free allowance used up',
  busy: 'Busy right now',
  other: 'Not answering'
};

/**
 * The origin a development build or a test points the tier at: an https origin, or http on a loopback address for a
 * fake server, with no path, query, credentials or fragment. Null when `value` is none of those.
 */
export function serviceOrigin(value: string | undefined | null): string | null {
  if (!value?.trim()) return null;
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return null;
  }
  if (url.username || url.password || url.search || url.hash || (url.pathname !== '/' && url.pathname !== '')) return null;
  const loopback = url.hostname === 'localhost' || url.hostname === '[::1]' || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(url.hostname);
  if (url.protocol === 'https:' || (url.protocol === 'http:' && loopback)) return url.origin;
  return null;
}
