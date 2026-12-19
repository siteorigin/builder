import { canonicalJson } from '@shared/starter-parts';
import type { CanonicalItem } from './types';

const projectReads = new Set(['read_component', 'read_layout', 'read_project', 'read_page', 'inspect_element']);

/** A small local model can keep reopening the same panel or looking up controls long after
 * reading Help. Count entire replies, so several locations requested together count once.
 * A new instruction, an error, an intervening lookup or a new revision breaks the sequence. */
export function finishNavigation(items: readonly CanonicalItem[], readHelp: boolean): boolean {
  let revision: number | undefined;
  let repeatedView = true;
  let opened: string | undefined;
  let i = items.length;
  for (let round = 1; round <= 5; round++) {
    const end = i;
    while (i && items[i - 1].kind === 'tool_result') i--;
    if (!i || end === i) return false;
    const previous = i - 1;
    const turn = items[previous];
    if (turn.kind !== 'assistant' || turn.toolCalls.length !== end - i) return false;
    for (const call of turn.toolCalls) {
      const result = items[i++];
      if (
        result.kind !== 'tool_result' ||
        result.isError ||
        result.name !== call.name ||
        result.callId !== call.id ||
        (call.name !== 'open_in_editor' && call.name !== 'locate_field')
      )
        return false;
      try {
        const receipt = JSON.parse(result.content);
        if (receipt?.ok !== true || !Number.isSafeInteger(receipt.revision) || (revision !== undefined && receipt.revision !== revision))
          return false;
        revision = receipt.revision;
        if (turn.toolCalls.length !== 1 || call.name !== 'open_in_editor' || !receipt.opened?.view) repeatedView = false;
        else {
          const key = canonicalJson(receipt.opened);
          if (opened !== undefined && opened !== key) repeatedView = false;
          opened = key;
        }
      } catch {
        return false;
      }
    }
    if (round === 3 && repeatedView) return true;
    if (!readHelp && !repeatedView) return false;
    i = previous;
  }
  return readHelp;
}

/** The device sometimes keeps incrementing an offset after the last finding.
 * Wait for two redundant reads of the same tail. Keep real pagination,
 * a different scope, a changed finding or a new revision available. */
export function repeatsValidationTail(items: readonly CanonicalItem[]): boolean {
  if (items.length < 6) return false;
  let last: { key: string; offset: number; rows: unknown[] } | undefined;
  for (let i = items.length - 6; i < items.length; i += 2) {
    const turn = items[i];
    const result = items[i + 1];
    if (turn.kind !== 'assistant' || turn.toolCalls.length !== 1 || result.kind !== 'tool_result' || result.isError) return false;
    const call = turn.toolCalls[0];
    if (call.name !== 'validate_project' || call.name !== result.name || call.id !== result.callId) return false;
    try {
      const { offset, ...args } = JSON.parse(call.arguments);
      const report = JSON.parse(result.content);
      const { list } = args;
      if (
        args.profile !== 'project' ||
        report.profile !== 'project' ||
        report.ok !== true ||
        !Number.isSafeInteger(report.revision) ||
        (list !== 'warnings' && list !== 'errors') ||
        !Number.isSafeInteger(offset) ||
        offset < 0
      )
        return false;
      const total = report.projectTotals?.[list];
      const rows = report[list];
      if (!Array.isArray(rows) || !Number.isSafeInteger(total) || total < 0 || rows.length !== Math.max(0, total - offset)) return false;
      const key = canonicalJson({ args, revision: report.revision, total });
      if (
        last &&
        (last.key !== key || last.offset > offset || canonicalJson(last.rows.slice(offset - last.offset)) !== canonicalJson(rows))
      )
        return false;
      last = { key, offset, rows };
    } catch {
      return false;
    }
  }
  return true;
}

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
