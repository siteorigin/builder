import { sameRef, type ElementRef, type ProjectState } from '@shared/types';
import { headingTarget, pageOutline, type LevelGroup, type PageOutline } from '@shared/outline';
import { getState, inspectorFocusRequest, setOverlay, setState, useStore } from '../store';
import { focusName } from '../panels/inspector/reveal';

/**
 * A section setting that chooses several headings' levels at once (#6256), as the editor shows it: the headings it
 * reaches marked on the page while it is in view, and the one step from one of those headings to the setting and back.
 */

/** What the canvas measures the `i`th of the headings in view under, among its tracked marks. */
export const levelScopeKey = (i: number) => `level-scope:${i}`;

/** Each view showing a setting's reach now, by who shows it: the page marks the latest one shown. */
const shown = new Map<string, ElementRef[]>();
const publish = () => {
  const latest = [...shown.values()].at(-1) ?? [];
  setOverlay({ levelScope: latest });
};

/**
 * Mark the headings a setting reaches on the page while `source` (the outline, a field) shows it; the returned function
 * takes the marks back. Showing again under the same source replaces what it showed.
 */
export function showLevelScope(source: string, refs: ElementRef[]): () => void {
  shown.delete(source);
  if (refs.length) shown.set(source, refs);
  publish();
  return () => {
    if (shown.get(source) !== refs) return;
    shown.delete(source);
    publish();
  };
}

/** What each of a group's headings selects on the page, in outline order. */
export function groupTargets(state: ProjectState, outline: PageOutline, g: LevelGroup): ElementRef[] {
  const keys = [...(g.own ? [g.own] : []), ...g.items];
  return outline.rows.filter((r) => keys.includes(r.key)).map((r) => headingTarget(state, r.heading));
}

/** The outline of what an owner's tree is part of (a page, or a collection's layout), where its groups are read. */
export function outlineFor(state: ProjectState, owner: ElementRef['owner'], at = shownOutline()): PageOutline | null {
  // The shared header's and footer's headings are read in the page or layout they are shown with: the open one.
  const where = owner.kind === 'shell' ? at : owner;
  if (!where) return null;
  if (where.kind === 'page') return Object.hasOwn(state.pages, where.id) ? pageOutline(state, where.id) : null;
  if (where.kind === 'template' || where.kind === 'archive')
    return Object.hasOwn(state.collections ?? {}, where.id) ? pageOutline(state, { kind: where.kind, id: where.id }) : null;
  return null;
}

/** The page or collection layout open in the editor, whose outline the shared header and footer are read in. */
export function shownOutline(
  s: { pageId: string | null; templateMode: { collectionId: string; archive?: boolean } | null } = getState()
): { kind: 'page' | 'template' | 'archive'; id: string } | null {
  if (s.templateMode) return { kind: s.templateMode.archive ? 'archive' : 'template', id: s.templateMode.collectionId };
  return s.pageId ? { kind: 'page', id: s.pageId } : null;
}

/** Where a step to a setting was taken from, to step back to: the heading, by its words, and the selection it made. */
interface Origin {
  group: string;
  /** The section's selection the step made: the way back is offered only while it is still the selection. */
  at: ElementRef;
  back: ElementRef;
  words: string;
  /** Focus back where the step was taken from, when that is still in view; false sends it to the Inspector. */
  restore?: () => boolean;
}
let origin: Origin | null = null;
let stopWatching: (() => void) | null = null;
/** Forget the way back once the selection moves anywhere but the section (an edit there keeps it). */
function remember(next: Origin | null) {
  stopWatching?.();
  stopWatching = null;
  origin = next;
  if (!next) return;
  stopWatching = useStore.subscribe((s) => {
    if (sameRef(s.selection, next.at)) return;
    origin = null;
    stopWatching?.();
    stopWatching = null;
  });
}

/**
 * Select a group's section with focus on its Heading level in the Inspector, from one of its headings (`from`, with
 * its words), which the setting then offers the way back to. Returns the selection it made.
 */
export function goToLevel(g: LevelGroup, from?: { ref: ElementRef; words: string; restore?: () => boolean }): ElementRef {
  const s = getState();
  const at: ElementRef = { owner: g.owner, instancePath: [], nodeId: g.nodeId };
  remember(null);
  setState({
    mode: 'edit',
    selection: at,
    rightTab: 'inspect',
    dockOpen: true,
    showSelection: s.showSelection + 1,
    ...(s.snapshot
      ? {
          inspectorFocus: inspectorFocusRequest({
            opening: s.snapshot.workspaceKey,
            owner: g.owner,
            nodeId: g.nodeId,
            prop: g.prop,
            label: 'Heading level'
          })
        }
      : {})
  });
  if (from) remember({ group: g.key, at, back: from.ref, words: from.words, restore: from.restore });
  return at;
}

/** The heading a group's setting was reached from, while the section that step selected is still the selection. */
export function levelOrigin(g: LevelGroup, selection: ElementRef | null): { words: string; ref: ElementRef; back: () => void } | null {
  const o = origin;
  if (!o || o.group !== g.key || !sameRef(selection, o.at)) return null;
  return {
    words: o.words,
    ref: o.back,
    back: () => {
      remember(null);
      if (!sameRef(getState().selection, o.at)) return;
      setState({ selection: o.back, showSelection: getState().showSelection + 1 });
      if (!o.restore?.()) focusName();
    }
  };
}
