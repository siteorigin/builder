/**
 * An AI turn's changes on its result card (#4549): where each stands, how many lines each added and took out, the
 * words for it and what changed in it, and where opening it goes.
 */
import type { AiTurnRow, ChatChange, StepChange } from '@shared/api';
import { fixLines } from './conflict-versions';
import { stepChangeText } from './turn-review';

/**
 * Where one change of a turn stands: in the site (`applied`), waiting for the author to keep or undo it while they
 * asked to be asked (`pending`), kept, or undone on its own since.
 */
export type RowStanding = 'applied' | 'pending' | 'kept' | 'undone';

export function rowStanding(key: string, at: { undone: ReadonlySet<string>; kept: readonly string[]; ask: boolean }): RowStanding {
  if (at.undone.has(key)) return 'undone';
  if (at.kept.includes(key)) return 'kept';
  return at.ask ? 'pending' : 'applied';
}

/** What a change's standing is called on its row. */
export const STANDING_LABEL: Record<RowStanding, string> = {
  applied: 'Applied',
  pending: 'Not reviewed',
  kept: 'Kept',
  undone: 'Undone'
};

/** Lines added and taken out. */
export interface LineCounts {
  added: number;
  removed: number;
}

const counted = new WeakMap<AiTurnRow, LineCounts>();

/**
 * The lines a change added and took out: of its code, line by line; else of each text it changed from one value to
 * another (a title, a heading). A change with no text either side (a section added, a setting switched) counts none.
 */
export function rowCounts(row: AiTurnRow): LineCounts {
  const known = counted.get(row);
  if (known) return known;
  const out: LineCounts = { added: 0, removed: 0 };
  const add = (from: string, to: string) => {
    const d = fixLines(from, to, 0);
    out.added += d.added;
    out.removed += d.removed;
  };
  if (row.text) add(row.text.before, row.text.after);
  else for (const c of row.changes) if (c.change === 'changed' && c.before !== undefined && c.after !== undefined) add(c.before, c.after);
  counted.set(row, out);
  return out;
}

/** The lines a turn's changes added and took out, in all. */
export function turnCounts(rows: readonly AiTurnRow[]): LineCounts {
  return rows.reduce(
    (all, r) => {
      const c = rowCounts(r);
      return { added: all.added + c.added, removed: all.removed + c.removed };
    },
    { added: 0, removed: 0 } as LineCounts
  );
}

/** "+3 −1" as it is read out: "3 lines added, 1 line taken out". */
export function countsText({ added, removed }: LineCounts): string {
  const lines = (n: number) => `${n} line${n === 1 ? '' : 's'}`;
  return [added ? `${lines(added)} added` : '', removed ? `${lines(removed)} taken out` : ''].filter(Boolean).join(', ');
}

const KIND_WORDS: Partial<Record<AiTurnRow['kind'], string>> = {
  page: 'Page',
  component: 'Component',
  code: 'Code component',
  collection: 'Collection',
  entry: 'Entry',
  source: 'External source',
  endpoint: 'Code'
};

/** What a change is and what became of it, beside its name: "Page added", "Code component changed", "Changed". */
export function rowKindText(row: Pick<AiTurnRow, 'kind' | 'change'>): string {
  const kind = KIND_WORDS[row.kind];
  return kind ? `${kind} ${row.change}` : `${row.change[0].toUpperCase()}${row.change.slice(1)}`;
}

/** One thing a change changed, as its row lists it: where it is, but for the row's own name, which the row says. */
export function rowChangeText(c: StepChange, name: string): string {
  const text = stepChangeText(c);
  const own = ` in ${c.owner}:`;
  return c.owner === name && text.startsWith(`${c.property}${own}`) ? `${c.property}:${text.slice(c.property.length + own.length)}` : text;
}

/**
 * Where opening a change goes: its page, component, entry or view, at the element the turn changed when it changed one
 * element there only (its own changes, `changes`, say which). The shared header or footer is opened where it is shown
 * when that is all the turn changed of the site settings.
 */
export function rowTarget(row: AiTurnRow, changes: readonly ChatChange[]): ChatChange | undefined {
  const t = row.target;
  if (!t) return undefined;
  const own = changes.filter((c) => !c.historyStep && !!c.nodeId);
  const one = (list: ChatChange[]) => {
    const nodes = new Set(list.map((c) => `${c.owner?.kind ?? ''}:${c.nodeId}`));
    return nodes.size === 1 ? list[0] : undefined;
  };
  if (t.pageId) {
    const c = one(own.filter((c) => c.pageId === t.pageId));
    return c ? { ...t, nodeId: c.nodeId, ...(c.owner ? { owner: c.owner } : {}) } : t;
  }
  if (t.definitionId && t.owner?.kind === 'component') {
    const c = one(own.filter((c) => !c.pageId && c.owner?.kind === 'component' && c.definitionId === t.definitionId));
    return c ? { ...t, nodeId: c.nodeId } : t;
  }
  if (row.kind === 'site' && row.changes.every((c) => c.owner === 'Header' || c.owner === 'Footer')) {
    const c = one(own.filter((c) => !c.pageId && c.owner?.kind === 'shell'));
    if (c) return { label: row.name, owner: c.owner, nodeId: c.nodeId };
  }
  // A view (Site styles, Site settings, the library) at the very place the turn changed, when it changed one there:
  // a style by its token and scheme, a setting by its field.
  // Not an API endpoint's: its row goes to the site's endpoints, whatever else of the settings the turn changed.
  if (t.view && row.kind !== 'endpoint') {
    const kind = t.view.kind;
    const views = changes.filter((c) => !c.historyStep && c.view?.kind === kind);
    if (new Set(views.map((c) => JSON.stringify(c.view))).size === 1) return { ...t, view: views[0].view };
  }
  return t;
}
