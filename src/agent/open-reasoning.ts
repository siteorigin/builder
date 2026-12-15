/** Text returned explicitly by an open model, for private recording only. Never infer it from token costs. */
import { redact } from './types';

export interface OpenReasoning {
  source: 'reasoning_content' | 'reasoning' | 'think' | null;
  text: string;
  /** Provider-reported subset of completion tokens, when supplied. */
  tokens?: number;
}
export interface OpenMessage {
  content?: unknown;
  reasoning_content?: unknown;
  reasoning?: unknown;
}

export interface OpenReply {
  error?: unknown;
  usage?: unknown;
  choices?: Array<{ finish_reason?: unknown; message?: OpenMessage }>;
}

/** A cut-off JSON object can still parse. Only infer a cutoff from usage when no finish reason was returned. */
export function hitReplyLimit(reply: OpenReply | null, limit: number): boolean {
  const reason = reply?.choices?.[0]?.finish_reason;
  if (reason != null) return reason === 'length' || reason === 'max_tokens';
  const n = (reply?.usage as { completion_tokens?: unknown } | null)?.completion_tokens;
  return typeof n === 'number' && n >= limit;
}

export function reportedThinkingTokens(usage: unknown): number | undefined {
  const n = (usage as { completion_tokens_details?: { reasoning_tokens?: unknown } } | null)?.completion_tokens_details?.reasoning_tokens;
  return typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 ? n : undefined;
}

/** Only explicit blocks at the beginning are private. A cutoff leaves no answer to parse. */
export function splitOpenContent(content: string) {
  let answer = content;
  const blocks: string[] = [];
  for (;;) {
    const block = /^\s*<think>([\s\S]*?)(?:<\/think>|$)\s*/i.exec(answer);
    if (!block) return { answer, thinking: blocks.join('\n') };
    blocks.push(block[1]);
    answer = answer.slice(block[0].length);
  }
}

export function openReasoning(message: OpenMessage | undefined, key: string | null | undefined, tokens?: number): OpenReasoning {
  const explicit = message?.reasoning_content;
  const alternate = message?.reasoning;
  const tagged = typeof message?.content === 'string' ? splitOpenContent(message.content).thinking : undefined;
  let source: OpenReasoning['source'] = null;
  let text = '';
  if (typeof explicit === 'string' && explicit) {
    source = 'reasoning_content';
    text = explicit;
  } else if (typeof alternate === 'string' && alternate) {
    source = 'reasoning';
    text = alternate;
  } else if (tagged) {
    source = 'think';
    text = tagged;
  }
  const clean = redact(key ? text.split(key).join('[REDACTED]') : text);
  return { source, text: clean, ...(tokens === undefined ? {} : { tokens }) };
}
