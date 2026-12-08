/**
 * The main heading of a new site, as the canvas edits it (#4994). The Welcome screen promises that a click puts the
 * caret in it, and Get started's Rewrite the main heading asks for it: until the author has rewritten it (the step is
 * done, shared/first-steps), a click on it begins an edit of its words on the page, and the step begins one with its
 * words selected. Pure, so the unit tests read it without the canvas.
 */
import { firstStepsDone, headingTarget, type FirstStepsRecord } from '@shared/first-steps';
import { codeTextDesc, codeTextTarget, type CodeTextTarget } from '@shared/model';
import type { ProjectSnapshot } from '@shared/api';
import type { ElementRef, ProjectState } from '@shared/types';

/** The heading Get started points at, as the canvas selects it: the section placing it, or the heading element itself. */
export function headingRef(h: { pageId: string; nodeId: string }): ElementRef {
  return { owner: { kind: 'page', id: h.pageId }, instancePath: [], nodeId: h.nodeId };
}

/**
 * The marked text a code section shows its heading in, when its heading is a property of its own (`prop` "heading"),
 * as a double-click on it names it: null for a heading element's own text, or one a code section cannot have typed over.
 */
export function headingCodeText(state: ProjectState, h: { pageId: string; nodeId: string; prop: string }): CodeTextTarget | null {
  if (h.prop === 'text') return null;
  const desc = codeTextDesc({ owner: { kind: 'page', id: h.pageId }, nodeId: h.nodeId, prop: h.prop, rich: false, label: '' });
  return codeTextTarget(state, desc);
}

/**
 * Whether text picked on the canvas is the home page's main heading, while Get started still asks for it to be
 * rewritten: the text is the heading's own (a code section's heading property, or a heading element's words), not
 * another text of the same section, nor one item's.
 */
export function unwrittenHeading(
  state: ProjectState,
  record: FirstStepsRecord | null,
  picked: { ref: ElementRef; code?: CodeTextTarget | null }
): boolean {
  if (!record) return false;
  const h = headingTarget(state);
  if (!h || firstStepsDone(state, record).heading) return false;
  const { ref, code } = picked;
  if (code)
    return (
      code.owner.kind === 'page' &&
      code.owner.id === h.pageId &&
      code.nodeId === h.nodeId &&
      code.prop === h.prop &&
      code.field === undefined &&
      code.itemId === undefined
    );
  return (
    h.prop === 'text' &&
    ref.owner.kind === 'page' &&
    ref.owner.id === h.pageId &&
    ref.nodeId === h.nodeId &&
    !ref.instancePath.length &&
    !ref.partId &&
    !ref.itemPath?.length
  );
}

/** The opening whose first press on its heading has begun an edit: one press per opening does (pressBeginsHeadingEdit). */
let pressed: string | null = null;

/**
 * Whether a press of the pointer on picked text begins its edit, with the caret where it landed (#4994): the new
 * site's main heading, while Get started still shows and asks for it, in an opening whose right panel still waits for
 * the first pick (`waiting`, #3765), the first such press only. That first press is what the Welcome screen promises;
 * from the next one a press selects as it always has, the section first, so the author can still pick the section to
 * style it. Never in a read-only project.
 */
export function pressBeginsHeadingEdit(
  snap: Pick<ProjectSnapshot, 'state' | 'workspaceKey' | 'readOnly'> | null,
  record: FirstStepsRecord | null,
  waiting: boolean,
  picked: { ref: ElementRef; code?: CodeTextTarget | null }
): boolean {
  if (!snap || snap.readOnly || !waiting || !record || record.hidden || pressed === snap.workspaceKey) return false;
  return unwrittenHeading(snap.state, record, picked);
}

/** The press on the heading in `opening` has been taken: the next one selects as any press does. */
export function notePressOnHeading(opening: string) {
  pressed = opening;
}

/** The press taken in `opening` began no edit (the page refused it): the next press may. */
export function forgetPressOnHeading(opening: string) {
  if (pressed === opening) pressed = null;
}

/**
 * Get started's request for an edit of the heading on the canvas: the opening it was made in, the heading's section or
 * element (selected as it is made), its marked text when a code section shows it, and what to do instead (its field
 * in the Inspector) when the canvas cannot begin one.
 */
export interface HeadingEditRequest {
  opening: string;
  ref: ElementRef;
  code: CodeTextTarget | null;
  fallback: () => void;
}

let taker: ((r: HeadingEditRequest) => void) | null = null;

/** The canvas takes Get started's requests while it is mounted. Returns what stops it. */
export function takeHeadingEdits(fn: (r: HeadingEditRequest) => void): () => void {
  taker = fn;
  return () => {
    if (taker === fn) taker = null;
  };
}

/** Hand the canvas a request: false when there is no canvas to take it, for the caller to go to the field instead. */
export function requestHeadingEdit(r: HeadingEditRequest): boolean {
  if (!taker) return false;
  taker(r);
  return true;
}
