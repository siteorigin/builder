/**
 * The constrained-JSON wire format. The model answers every turn with one object,
 * `{ brief_status, action: { tool, args } }`, whose schema a grammar enforces token by token. The adapter maps
 * it onto an ordinary tool call, so scope checks, validation and undo are the same as for any provider.
 */
import type { CanonicalItem, ToolDefinition } from './types';
import { decodeStrictValue, dropEnumTypes, OPEN_VALUE_KEY, shareDefinitions, toStrictSchema, type JsonSchema } from './strict-schema';
import { SIGNATURE_LEGEND, signatures } from './signature';

export { signature } from './signature';

/** The action that ends the run's turn loop. It is not a tool: the adapter turns it into a final answer. */
export const FINISH_ACTION = 'finish';
/**
 * The grammar makes every reply look like another tool call. Show the way out right after a successful
 * selection edit or product answer, or the read a Help search leads to, when a small model otherwise copies the
 * previous call. Never append it to a failure, nor send it to a tool the request (`tools`) does not offer.
 */
export function finishHint(
  item: CanonicalItem | undefined,
  tools: readonly Pick<ToolDefinition, 'name'>[] = [],
  /** The request may change the site (an edit's, not a question's): a Help read there may leave a change to make (#5810). */
  edits = false
): string {
  if (item?.kind === 'tool_result' && !item.isError && item.name === 'read_builder_help')
    // An edit that asks how to do something (#5810) may ask for a change too: only a question ends here at once.
    return edits
      ? `\nIf that answers everything asked, answer from it now: {"brief_status":"Answering","action":{"tool":"${FINISH_ACTION}","args":{"message":"<answer>"}}}. Otherwise do only what is left.`
      : `\nAnswer from these facts now: {"brief_status":"Answering","action":{"tool":"${FINISH_ACTION}","args":{"message":"<answer>"}}}. Only read more if needed.`;
  // A Help search (#5806, help-tools.ts) only offers sections: what one says has to be read before it can be answered from.
  if (
    item?.kind === 'tool_result' &&
    !item.isError &&
    item.name === 'search_builder_help' &&
    offersSections(item.content) &&
    tools.some((t) => t.name === 'read_builder_help')
  )
    return `\nRead the section that fits now, by its ID in any row: {"brief_status":"Reading","action":{"tool":"read_builder_help","args":{"section":"<section>"}}}.`;
  return item?.kind === 'tool_result' &&
    !item.isError &&
    [
      'set_selected_text',
      'set_selected_style',
      'update_selected_props',
      'edit_selected_list',
      'edit_selected_table',
      'style_selected_element'
    ].includes(item.name)
    ? `\nIf done, reply with {"brief_status":"Done","action":{"tool":"${FINISH_ACTION}","args":{"message":"<summary>"}}}. Otherwise do only the remaining work.`
    : '';
}
const STATUS_LIMIT = 160;

/** Whether a Help search's result has a section to read. */
function offersSections(content: string): boolean {
  try {
    const { sections } = JSON.parse(content) as { sections?: unknown };
    return Array.isArray(sections) && sections.length > 0;
  } catch {
    return false;
  }
}

function actionBranch(tool: string, args: JsonSchema): JsonSchema {
  return {
    type: 'object',
    properties: { tool: { type: 'string', enum: [tool] }, args },
    required: ['tool', 'args'],
    additionalProperties: false
  };
}

const FINISH_ARGS: JsonSchema = {
  type: 'object',
  properties: { message: { type: 'string' } },
  required: ['message'],
  additionalProperties: false
};

/**
 * The strict response schema for a set of tools. `compact` is the same grammar in fewer bytes, for a server that
 * follows local references: no type beside an enum of strings, and each repeated subtree written once under `$defs`.
 */
export function envelopeSchema(tools: ToolDefinition[], opts: { compact?: boolean } = {}): JsonSchema {
  const schema: JsonSchema = {
    type: 'object',
    properties: {
      brief_status: { type: 'string', maxLength: STATUS_LIMIT },
      action: { anyOf: [...tools.map((t) => actionBranch(t.name, toStrictSchema(t.parameters))), actionBranch(FINISH_ACTION, FINISH_ARGS)] }
    },
    required: ['brief_status', 'action'],
    additionalProperties: false
  };
  return opts.compact ? shareDefinitions(dropEnumTypes(schema)) : schema;
}

/**
 * Instructions added to the system prompt, since the tools are not sent in the native format. Each tool is its
 * signature and its brief: the system prompt above it does not describe the tools again.
 */
export function envelopeInstructions(tools: ToolDefinition[]): string {
  if (!tools.length)
    return `\n\nAnswer now with one JSON object: {"brief_status":"Answering","action":{"tool":"${FINISH_ACTION}","args":{"message":"<answer>"}}}`;
  const { types, tools: sigs } = signatures(tools.map((t) => toStrictSchema(t.parameters)));
  const open = [...types, ...sigs].some((s) => /(?<![\w-])json(?![\w-])|json-object/.test(s));
  const lines = tools.map((t, i) => {
    const about = t.brief ?? t.description;
    return `- ${t.name} ${sigs[i]}${about ? `\n  ${about}` : ''}`;
  });
  return `

Reply with one JSON object only: {"brief_status":"<a few words on what you are doing>","action":{"tool":"<name>","args":{…}}}
One tool call per reply, whatever the text above says; its result comes next. When the request is done, call "${FINISH_ACTION}" with {"message":"<one or two plain sentences: what changed, or the answer or advice asked for>"}.
${SIGNATURE_LEGEND}${open ? ` A json field takes a string, number, boolean or null as it is; an object or array goes in as {"${OPEN_VALUE_KEY}":"<its JSON text>"}, as a json-object field always does.` : ''}
${types.length ? `Types:\n${types.join('\n')}\n` : ''}Tools:
${lines.join('\n')}`;
}

/** `wire` is the validated object as canonical JSON, which is what later turns replay. */
export type ParsedEnvelope =
  { ok: true; status: string; finish: string | null; tool: string; args: string; wire: string } | { ok: false; problem: string };

/** Reasoning some models put before their answer, whether or not the opening tag was part of the output. */
export function stripThinking(text: string): string {
  return text.replace(/^\s*(?:<think>)?[\s\S]*?<\/think>\s*/, '');
}

const THINK_END = '</think>';

/** Where the text after the first `</think>` begins, or -1 when none has arrived. */
export function afterThinking(text: string): number {
  const end = text.indexOf(THINK_END);
  return end < 0 ? -1 : end + THINK_END.length;
}

/**
 * Where the JSON answer in a reply begins, or -1 while it is still reasoning. A reply that opens with an object or a
 * code fence is the answer itself, so a `</think>` inside its strings stays put. Anything else is reasoning up to
 * the first `</think>`, with or without its opening tag: Qwen3 and DeepSeek-R1 templates put `<think>` in the prompt.
 */
export function answerStart(text: string): number {
  return opensWithAnswer(text) ? 0 : afterThinking(text);
}

/** A reply that opens with an object or a code fence is the answer itself. */
export function opensWithAnswer(text: string): boolean {
  return /^\s*(?:\{|```)/.test(text);
}

/**
 * Read a model reply. A server that ignores the grammar may add a closed reasoning block or a code fence
 * around the whole object. Nothing is searched for inside other text: a draft in unfinished reasoning must
 * never run as an action.
 */
export function parseEnvelope(raw: string): ParsedEnvelope {
  // Closed reasoning before the object is skipped, even when it opens with a draft object of its own. A reply that
  // opens with an object is also read whole, since the tag may appear inside the object's strings.
  const close = afterThinking(raw);
  const bodies = close < 0 ? [raw] : answerStart(raw) === 0 ? [raw.slice(close), raw] : [raw.slice(close)];
  const values = bodies.flatMap((body) => {
    const trimmed = body.trim();
    const text = /^```(?:json)?\s*\n?([\s\S]*?)\n?```$/.exec(trimmed)?.[1] ?? trimmed;
    try {
      return [JSON.parse(text) as unknown];
    } catch {
      return [];
    }
  });
  if (!values.length) return { ok: false, problem: 'it was not a single valid JSON object' };
  const value = values.find((v) => v && typeof v === 'object' && !Array.isArray(v)) ?? values[0];
  const env = value as { brief_status?: unknown; action?: { tool?: unknown; args?: unknown } } | null;
  if (!env || typeof env !== 'object' || Array.isArray(env)) return { ok: false, problem: 'it was not a JSON object' };
  if (typeof env.brief_status !== 'string') return { ok: false, problem: 'it had no brief_status' };
  const tool = env.action?.tool;
  if (typeof tool !== 'string' || !tool) return { ok: false, problem: 'it had no action.tool' };
  const args = env.action?.args;
  if (!args || typeof args !== 'object' || Array.isArray(args)) return { ok: false, problem: 'action.args was not an object' };
  const status = env.brief_status;
  const wire = JSON.stringify(env);
  if (tool === FINISH_ACTION) {
    const message = (args as { message?: unknown }).message;
    if (typeof message !== 'string' || !message.trim()) return { ok: false, problem: `the "${FINISH_ACTION}" action had no message` };
    return { ok: true, status, finish: message, tool, args: '{}', wire };
  }
  try {
    return { ok: true, status, finish: null, tool, args: JSON.stringify(decodeStrictValue(args)), wire };
  } catch {
    return { ok: false, problem: `a "${OPEN_VALUE_KEY}" value was not valid JSON` };
  }
}

/**
 * The status text of a reply still being generated, so the chat can show it before the action is complete. `start`
 * is where the answer begins, when the caller already knows.
 */
export function partialStatus(buffer: string, start = answerStart(buffer)): { text: string; complete: boolean } | null {
  if (start < 0) return null;
  const m = /^\s*(?:```(?:json)?\s*)?\{\s*"brief_status"\s*:\s*"((?:[^"\\]|\\[\s\S])*)("?)/.exec(buffer.slice(start));
  if (!m) return null;
  const safe = m[1].replace(/\\(?:u[0-9a-fA-F]{0,3})?$/, '');
  try {
    return { text: JSON.parse(`"${safe}"`) as string, complete: m[2] === '"' };
  } catch {
    return null;
  }
}
