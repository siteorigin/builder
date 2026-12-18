import type { ElementRef } from '@shared/types';
import { getState, toast, undoAction } from '../store';
import { addedText, landedAt } from './insert-landed';

/** How an insert says it landed: the node it selected, and the name it went in under when that differs (a saved
 *  component beside another of the same name, #3468). */
export type Landed = (at: ElementRef, called?: string) => void;

/**
 * Run an insert (Insert's or a Components card's) and, once it has landed selected, say so with an Undo for its
 * history entry. Only the node the insert itself reports is announced, so a refused insert says nothing even when
 * another one landed meanwhile. Resolves to where it landed and its entry, or null when it didn't land selected (the
 * insert said why, or the author moved on).
 */
export async function addWithNotice(
  name: string,
  run: (landed: Landed) => Promise<string | undefined>
): Promise<{ at: ElementRef; entryId?: string } | null> {
  let reported: ElementRef | null = null;
  let called = name;
  const entryId = await run((at, as) => {
    reported = at;
    if (as) called = as;
  });
  const s = getState();
  const at = landedAt(reported, s.selection);
  if (!at || !s.snapshot) return null;
  toast(
    addedText(called),
    'info',
    entryId ? undoAction({ entryId, revision: s.snapshot.revision, workspaceKey: s.snapshot.workspaceKey }) : undefined
  );
  return { at, entryId };
}
