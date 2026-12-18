/**
 * Text-only native Qwen3.5 editor wire. Give this the final device prompt (after
 * any brief profile shaping). Both inference backends consume the same string.
 * The reference template is pinned alongside tokenizer.json in the model bundle.
 */
import type { DevicePrompt } from '@agent/on-device';
import type { WireTool } from '@agent/student-wire';

export type Qwen35Call = { name: string; arguments: Record<string, unknown> };
export type Qwen35Reply = { text: string; calls: Qwen35Call[]; stopReason: 'end' | 'tool_use' | 'max_tokens' };
export const QWEN35_EOS = 248046;
export const QWEN35_EOT = 248044;
const END = '<|im_end|>\n';
const THINK = '<|im_start|>assistant\n<think>\n';
const PREFIX = THINK + '\n</think>\n\n';
const TOOL_START = '<|im_start|>system\n# Tools\n\nYou have access to the following functions:\n\n<tools>';
// The static tool block is native template text, including its exact line breaks.
const TOOL_END =
  '\n\nIf you choose to call a function ONLY reply in the following format with NO suffix:\n\n<tool_call>\n<function=example_function_name>\n<parameter=example_parameter_1>\nvalue_1\n</parameter>\n<parameter=example_parameter_2>\nThis is the value for the second parameter\nthat can span\nmultiple lines\n</parameter>\n</function>\n</tool_call>\n\n<IMPORTANT>\nReminder:\n- Function calls MUST follow the specified format: an inner <function=...></function> block must be nested within <tool_call></tool_call> XML tags\n- Required parameters MUST be specified\n- You may provide optional reasoning for your function call in natural language BEFORE the function call, but NOT after\n- If there is no function call available, answer the question like normal with your current knowledge and do not tell the user about function calls\n</IMPORTANT>';

export class Qwen35WireError extends Error {
  constructor() {
    super('Invalid Qwen3.5 message or tool call.');
    this.name = 'Qwen35WireError';
  }
}
function assert(ok: unknown): asserts ok {
  if (!ok) throw new Qwen35WireError();
}
type Obj = Record<string, unknown>;
const object = (x: unknown): x is Obj => !!x && typeof x === 'object' && !Array.isArray(x);

// Jinja's trim uses Python str.strip rather than ECMAScript trim (NEL, U+001C–1F, BOM).
function stripRight(s: string): string {
  let n = s.length;
  while (n && /[\p{White_Space}\u001c-\u001f]/u.test(s[n - 1])) n--;
  return s.slice(0, n);
}
const trim = (s: string) => stripRight(s.replace(/^[\p{White_Space}\u001c-\u001f]+/u, ''));

function numberText(n: number) {
  assert(Number.isFinite(n));
  // DevicePrompt reaches the reference implementation via JSON.stringify.
  // Python prints its fractional values below 1e-4 with a padded exponent.
  if (n !== 0 && Math.abs(n) < 1e-4) return n.toExponential().replace(/e-(\d)$/, 'e-0$1');
  return String(n);
}

/** transformers' tojson uses json.dumps(ensure_ascii=False), insertion order, comma-space and colon-space. */
function toJson(x: unknown): string {
  if (x === null || typeof x === 'boolean' || typeof x === 'string') return JSON.stringify(x);
  if (typeof x === 'number') return numberText(x);
  if (Array.isArray(x)) return '[' + x.map((v) => toJson(v === undefined ? null : v)).join(', ') + ']';
  assert(object(x));
  const fields: string[] = [];
  for (const [key, v] of Object.entries(x)) if (v !== undefined) fields.push(JSON.stringify(key) + ': ' + toJson(v));
  return '{' + fields.join(', ') + '}';
}

function argumentText(x: unknown) {
  if (x === null) return 'None';
  if (typeof x === 'boolean') return x ? 'True' : 'False';
  return typeof x === 'string' ? x : toJson(x);
}

export function renderQwen35Prompt({ messages, tools, image, thinking }: DevicePrompt): string {
  assert(!image && messages.length);
  const system = messages[0].role === 'system' ? trim(messages[0].content) : undefined;
  const lastUser = messages.findLastIndex((m) => {
    if (m.role !== 'user') return false;
    const text = trim(m.content);
    return !(text.startsWith('<tool_response>') && text.endsWith('</tool_response>'));
  });
  assert(lastUser >= 0);
  const out: string[] = [];
  if (tools.length) {
    out.push(TOOL_START);
    for (const tool of tools) out.push('\n', toJson(tool));
    out.push('\n</tools>', TOOL_END);
    if (system) out.push('\n\n', system);
    out.push(END);
  } else if (system !== undefined) out.push('<|im_start|>system\n', system, END);

  for (const [i, m] of messages.entries()) {
    const text = trim(m.content);
    switch (m.role) {
      case 'system':
        assert(i === 0);
        break;
      case 'user':
        out.push('<|im_start|>user\n', text, END);
        break;
      case 'assistant': {
        // The editor never passes hidden reasoning. Do not infer it from a transcript.
        assert(!/<\/?think>/u.test(text));
        out.push(i > lastUser ? PREFIX : '<|im_start|>assistant\n', text);
        for (const [j, call] of (m.tool_calls ?? []).entries()) {
          const fn = call.function;
          assert(object(fn.arguments));
          out.push(j ? '\n' : text ? '\n\n' : '', '<tool_call>\n<function=', fn.name, '>\n');
          for (const [k, value] of Object.entries(fn.arguments)) {
            if (value !== undefined) out.push('<parameter=', k, '>\n', argumentText(value), '\n</parameter>\n');
          }
          out.push('</function>\n</tool_call>');
        }
        out.push(END);
        break;
      }
      case 'tool':
        if (i && messages[i - 1].role !== 'tool') out.push('<|im_start|>user');
        out.push('\n<tool_response>\n', text, '\n</tool_response>');
        if (messages[i + 1]?.role !== 'tool') out.push(END);
        break;
      default:
        throw new Qwen35WireError();
    }
  }
  out.push(thinking ? THINK : PREFIX);
  return out.join('');
}

function kinds(schema: unknown, root: Obj, seen: string[] = []): Set<string> {
  assert(object(schema));
  const ref = schema.$ref;
  if (typeof ref === 'string') {
    assert(ref.startsWith('#/') && !seen.includes(ref));
    let next: unknown = root;
    for (const bit of ref.slice(2).split('/')) {
      const key = bit.replace(/~1/g, '/').replace(/~0/g, '~');
      assert(object(next) && Object.hasOwn(next, key));
      next = next[key];
    }
    return kinds(next, root, [...seen, ref]);
  }
  const options = schema.oneOf ?? schema.anyOf;
  if (Array.isArray(options)) return new Set(options.flatMap((x) => [...kinds(x, root, seen)]));
  const types = Array.isArray(schema.type) ? schema.type : [schema.type];
  assert(types.length && types.every((t) => typeof t === 'string'));
  return new Set(types);
}

// JSON.parse silently keeps the last copy of a repeated key. The trial decoder
// rejects duplicates, including equivalent escaped spellings, at every depth.
function checkObjectKeys(raw: string) {
  const stack: Set<string>[] = [];
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] === '{') stack.push(new Set());
    else if (raw[i] === '}') stack.pop();
    else if (raw[i] === '"') {
      const start = i;
      while (++i < raw.length && raw[i] !== '"') if (raw[i] === '\\') i++;
      let end = i + 1;
      while (end < raw.length && /\s/u.test(raw[end])) end++;
      if (raw[end] !== ':') continue;
      const k = JSON.parse(raw.slice(start, i + 1));
      const keys = stack.at(-1);
      assert(keys && !keys.has(k));
      keys.add(k);
    }
  }
}

function parameter(raw: string, allowed: Set<string>): unknown {
  if (allowed.size === 1 && allowed.has('string')) return raw;
  if ((raw === 'True' || raw === 'False') && allowed.has('boolean')) raw = raw.toLowerCase();
  if (raw === 'None' && allowed.has('null')) raw = 'null';
  let value: unknown;
  try {
    value = JSON.parse(raw, (_, v) => {
      if (typeof v === 'number') assert(Number.isFinite(v) && (!Number.isInteger(v) || Number.isSafeInteger(v)));
      return v;
    });
  } catch (err) {
    if (err instanceof SyntaxError && allowed.has('string')) return raw;
    throw new Qwen35WireError();
  }
  if (typeof value === 'object' && value !== null) checkObjectKeys(raw);
  const kind =
    value === null
      ? 'null'
      : Array.isArray(value)
        ? 'array'
        : typeof value === 'number' && /^-?\d+$/u.test(trim(raw))
          ? 'integer'
          : typeof value;
  if (kind !== 'string' && (allowed.has(kind) || (kind === 'integer' && allowed.has('number')))) {
    assert(!allowed.has('string'));
    return value;
  }
  assert(allowed.has('string'));
  return raw;
}

/**
 * Parse only a complete response suffix (terminal token removed). Leave ids,
 * final schema checks, permissions and execution to the normal Studio adapter.
 * Partial/malformed tool XML never becomes a partial action or visible reply.
 */
export function parseQwen35Reply(raw: string, tools: readonly WireTool[], complete: boolean): Qwen35Reply {
  if (!complete) return { text: '', calls: [], stopReason: 'max_tokens' };
  const definitions = new Map(tools.map((t) => [t.function.name, t.function.parameters]));
  assert(definitions.size === tools.length);
  const calls: Qwen35Call[] = [];
  const open = '<tool_call>\n<function=';
  const close = '</function>\n</tool_call>';
  const param = '<parameter=';
  const paramEnd = '\n</parameter>\n';
  let p = raw.indexOf('<tool_call>');
  if (p < 0) p = raw.length;
  const text = stripRight(raw.slice(0, p));
  assert(!/<\/?(?:tool_call|function|parameter|think)(?:=|>|[ \n])|<\|(?:im_start|im_end|endoftext)\|>/u.test(text));
  function nameAt(start: number): string {
    const end = raw.indexOf('>\n', start);
    assert(end > start);
    const key = raw.slice(start, end);
    assert(!/[>\n]/u.test(key));
    p = end + 2;
    return key;
  }
  while (p < raw.length) {
    assert(raw.startsWith(open, p));
    const name = nameAt(p + open.length);
    const schema = definitions.get(name);
    assert(object(schema));
    const args = new Map<string, unknown>();
    const stop = raw.indexOf(close, p);
    assert(stop !== -1);
    while (p < stop) {
      assert(raw.startsWith(param, p));
      const key = nameAt(p + param.length);
      assert(!args.has(key) && object(schema.properties) && Object.hasOwn(schema.properties, key));
      const end = raw.indexOf(paramEnd, p);
      assert(end >= p && end + paramEnd.length <= stop);
      args.set(key, parameter(raw.slice(p, end), kinds(schema.properties[key], schema)));
      p = end + paramEnd.length;
    }
    assert(p === stop);
    calls.push({ name, arguments: Object.fromEntries(args) });
    p += close.length;
    while (p < raw.length && /[\p{White_Space}\u001c-\u001f]/u.test(raw[p])) p++;
  }
  assert(text || calls.length);
  return { text, calls, stopReason: calls.length ? 'tool_use' : 'end' };
}
