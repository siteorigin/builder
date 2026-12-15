/** What the canvas knows of text being typed in the preview, for the shortcuts and the bridge to read. */
import type { ProjectSnapshot } from '@shared/api';
import type { ElementRef } from '@shared/types';
import type { BridgeDesc, CodeTextTarget } from '@shared/model';
import type { CanvasDraftBase } from '../../lib/canvas-drafts';

/** An inline text edit the editor started and the preview has not handed back yet. */
export interface PendingTextEdit {
  ref: ElementRef;
  /** Its element, as editDescKey names it. */
  desc: string;
  /** The project, and the AI's activity, when it began. */
  base: ProjectSnapshot | null;
  ai: number;
  code?: CodeTextTarget;
  /** Its text differs from what it began as, as the page last said (#3768). */
  changed?: boolean;
  /** Where it was typed, kept with its text through a crash (lib/canvas-drafts); absent when the canvas keeps none. */
  kept?: CanvasDraftBase;
  /** Its text is a kept draft put back on its element: a re-render that hands it back waits for the author to look. */
  restored?: boolean;
  /** The page has begun it (textEditStarted). */
  started?: boolean;
  /** How it was begun, where that teaches the author how text is typed into (lib/first-heading, #6366). */
  how?: 'begun-for-them' | 'asked';
  /**
   * What to do instead should the page find nothing to edit before it begins (Get started's heading, #4994), with the
   * page's reason (`keyboard`: the author took the keyboard elsewhere on the page meanwhile).
   */
  fallback?: (reason?: string) => void;
}

/** Text a press on the page only selected, for its toolbar to say how to type in it (lib/first-heading, #6366). */
export interface TypeHint {
  /** The opening it was pressed in (workspaceKey), and what the press selected. */
  opening: string;
  selected: ElementRef;
  /** The text pressed: its element, or the marked text of a code placement. */
  ref: ElementRef;
  bind?: BridgeDesc;
}

/** True while an inline text edit is open in the preview; shortcuts must not act on the selection then. */
export const inlineEdit = {
  get active() {
    return editing;
  },
  set active(on: boolean) {
    editing = on;
    for (const fn of editWatchers) fn();
  }
};
let editing = false;
const editWatchers = new Set<() => void>();
/** Call `fn` whenever an inline edit may have started or ended. Returns what stops it. */
export function watchInlineEdit(fn: () => void): () => void {
  editWatchers.add(fn);
  return () => void editWatchers.delete(fn);
}
/** A text field inside the preview has focus, as the page reports it. It only keeps Undo, Delete and paste in that field; it never starts a project change. */
export const frameTextFocus = { active: false };

/** What an inline edit's element is named by, as its commit must name it again: a code placement's marked text by its marker too. */
export const editDescKey = (d: BridgeDesc) =>
  JSON.stringify(d.bind === undefined ? [d.ctx, d.node, d.items] : [d.ctx, d.node, d.items, d.bind]);
