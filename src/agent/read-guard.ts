import { canonicalJson } from '@shared/starter-parts';
import type { CanonicalItem } from './types';

const projectReads = new Set(['read_component', 'read_layout', 'read_project', 'read_page', 'inspect_element']);

/** Context budgeting replaces older results in place with a short summary.
 * The loop guard needs the original receipts for at most three passes of
 * three single reads. Match by object identity, never a model's call ID.
 * The actual conversation, including each summary, stays untouched. */
export function projectReadWindow(items: readonly CanonicalItem[], originals: Map<CanonicalItem, string>): CanonicalItem[] {
  const recent = items.slice(-18);
  const contents = recent.map((item) => originals.get(item));
  originals.clear();
  return recent.map((item, i) => {
    if (item.kind !== 'tool_result' || !projectReads.has(item.name)) return item;
    const content = contents[i] ?? item.content;
    originals.set(item, content);
    return content === item.content ? item : { ...item, content };
  });
}

/** A lookup can alternate with a rejected call indefinitely. Require three
 * identical passes over two or three single-call turns. Any write, new result,
 * changed revision, transient failure or intervening message breaks the cycle. */
export function repeatsProjectReadCycle(items: readonly CanonicalItem[]): boolean {
  if (items.length < 12) return false;
  const recent: { key: string; content: string }[] = [];
  let revision: number | undefined;
  for (let i = items.length - 1; i > 0 && recent.length < 9; i -= 2) {
    const read = items[i],
      turn = items[i - 1];
    if (read.kind !== 'tool_result' || !projectReads.has(read.name) || turn.kind !== 'assistant' || turn.toolCalls.length !== 1) break;
    const [call] = turn.toolCalls;
    if (call.id !== read.callId || call.name !== read.name) break;
    try {
      const data = JSON.parse(read.content);
      if (!Number.isSafeInteger(data?.revision) || (revision !== undefined && data.revision !== revision)) break;
      if (read.isError ? data.ok !== false || data.error?.code !== 'INVALID_ARGUMENT' : data.ok !== true) break;
      revision = data.revision;
      recent.push({ key: call.name + ':' + canonicalJson(JSON.parse(call.arguments || '{}')), content: read.content });
    } catch {
      break;
    }
    if (recent.length !== 6 && recent.length !== 9) continue;
    const width = recent.length / 3;
    if (recent.every((r, k) => r.key === recent[k % width].key && r.content === recent[k % width].content)) return true;
  }
  return false;
}

/** Count consecutive single reads of the same project data or the same invalid arguments.
 * Only a deterministic rejection at the same revision counts. Never stop on a transient error. */
export function repeatedProjectReads(items: readonly CanonicalItem[]): number {
  let count = 0;
  let args: string | undefined;
  const last = items.at(-1);
  if (last?.kind !== 'tool_result') return 0;
  if (!projectReads.has(last.name)) return 0;
  if (last.isError) {
    try {
      const result = JSON.parse(last.content);
      if (result?.ok !== false || !Number.isSafeInteger(result.revision) || result.error?.code !== 'INVALID_ARGUMENT') return 0;
    } catch {
      return 0;
    }
  }
  for (let i = items.length - 1; i > 0; i -= 2) {
    const read = items[i];
    const turn = items[i - 1];
    if (read.kind !== 'tool_result' || !!read.isError !== !!last.isError || read.name !== last.name || read.content !== last.content) break;
    if (turn.kind !== 'assistant' || turn.toolCalls.length !== 1) break;
    const [call] = turn.toolCalls;
    if (call.id !== read.callId || call.name !== read.name || (count && args !== call.arguments)) break;
    args = call.arguments;
    count++;
  }
  return count;
}
