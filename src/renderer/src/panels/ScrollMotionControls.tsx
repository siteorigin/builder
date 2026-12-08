import { useEffect, useState } from 'react';
import type { ElementNode, OwnerRef, ProjectState } from '@shared/types';
import { isAppearPreset } from '@shared/types';
import { treeFor } from '@shared/model';
import {
  DEFAULT_SCROLL_MOTION,
  SCROLL_MOTION_DISTANCE,
  SCROLL_MOTION_PRESETS,
  isScrollMotion,
  pageContainerReached,
  scrollMotionProblem,
  type ScrollMotion,
  type ScrollMotionPreset
} from '@shared/scroll-motion';
import { applyOps, commitOps, getState, typedBase, useStore, type PendingEdit } from '../store';
import { DraftInput, Field } from '../components/ui';
import { forLabel, refTo } from '../lib/edit-label';
import { APPEAR_LABELS, useRiseHeld } from './EntranceControls';

/** Each scroll motion as the editor names it. */
export const SCROLL_MOTION_LABELS: Record<ScrollMotionPreset, string> = { rise: 'Rise' };

/** A page's container's scroll motion in words ("Rise on scroll"), for a section's summary line, or nothing. */
export function scrollMotionSummary(state: ProjectState, owner: OwnerRef, node: ElementNode): string | undefined {
  if (!scrollMotionPlace(state, owner, node) || isAppearPreset(node.appear) || !isScrollMotion(node.scrollMotion)) return undefined;
  return `${SCROLL_MOTION_LABELS[node.scrollMotion.preset]} on scroll`;
}

/** Whether `node` is one of a page's ordinary containers, the only place scroll motion plays (shared/scroll-motion.ts). */
export function scrollMotionPlace(state: ProjectState, owner: OwnerRef, node: ElementNode): boolean {
  if (owner.kind !== 'page') return false;
  const tree = treeFor(state, owner);
  return !!tree && pageContainerReached(tree, node.id);
}

const HINT =
  'Sits a little below its place as it starts to come into view, and rises into it as the visitor scrolls, sinking back as they scroll up. Only its position moves. In older browsers, in print and for visitors who ask for reduced motion, it holds still. Shows in Preview.';
const DISTANCE_HINT = `How far below its place it starts, from ${SCROLL_MOTION_DISTANCE.min} to ${SCROLL_MOTION_DISTANCE.max} pixels.`;
const RANGE_HINT =
  'Where in its entry into view it starts and finishes rising: 0% as its top edge first shows at the bottom of the screen, 100% once all of it is in view, or it fills the screen.';

/** `what` was done to the scroll motion of `nodeId`, named for History from the project as it is now. */
function named(what: string, owner: OwnerRef, nodeId: string): string {
  const st = getState().snapshot?.state;
  return st ? forLabel(st, what, refTo(owner, nodeId)) : what;
}

/** A whole number typed in a field, with or without its unit, or null. */
function readWhole(text: string, unit: string): number | null {
  const m = new RegExp(`^\\s*(\\d{1,3})\\s*(?:${unit})?\\s*$`).exec(text);
  return m ? Number(m[1]) : null;
}

/** How long a save answered waits for this window to show it before the control is free again. */
const ANSWERED_WAIT_MS = 5000;

/** A save of this control on its way: until it is refused, or lands and the project shows it, the control waits. */
interface Flight {
  nodeId: string;
  /** Once saved: the project's revision with it. Until this window shows that revision, its rise is not the newest. */
  revision?: number;
}

/** The rise `nodeId` of `owner` has in `state`, when it is one the editor can read. */
function riseIn(state: ProjectState, owner: OwnerRef, nodeId: string): ScrollMotion | undefined {
  const tree = treeFor(state, owner);
  const n = tree?.nodes && Object.hasOwn(tree.nodes, nodeId) ? tree.nodes[nodeId] : undefined;
  return n?.kind === 'element' && isScrollMotion(n.scrollMotion) ? n.scrollMotion : undefined;
}

/**
 * How one of a page's containers moves with the page's scroll (#5054): Rise, or none, and a rise's distance and the
 * part of its entry it rises over. Each change is one edit of the whole rise: a number builds on the rise as the
 * author saw it when they began typing, the same one the store's guard checks, so a rise changed elsewhere meanwhile
 * is held for them rather than written over. While a save is on its way the control waits until this window shows the
 * project with it, and while an edit is held for the author it waits for that to be saved or put aside. A container
 * takes an entrance or scroll motion, never both, so while it has an entrance of its own Rise is off and says why, with
 * the entrance a click away from clearing. Anywhere scroll motion can't play (a container in a list, a slot or a design)
 * shows nothing, unless a value was left there, which can only be removed.
 */
export function ScrollMotionField({ state, owner, node }: { state: ProjectState; owner: OwnerRef; node: ElementNode }) {
  const [flight, setFlight] = useState<Flight | null>(null);
  // The three fields write one value, so the store takes them as one control: a save from one is no change made
  // elsewhere to the others (and one made elsewhere meanwhile is never written over: shared/held.ts).
  const [oneValue] = useState(() => ({}));
  const held = useRiseHeld(owner, node.id);
  const shown = useStore((s) => s.snapshot?.revision ?? 0);
  // A save answered whose project this window never comes to show (a live session's refresh that failed) holds the
  // control only a few seconds: every number is still checked against the rise it was typed over.
  useEffect(() => {
    if (flight?.revision === undefined) return;
    const t = setTimeout(() => setFlight((f) => (f === flight ? null : f)), ANSWERED_WAIT_MS);
    return () => clearTimeout(t);
  }, [flight]);
  if (owner.kind !== 'page') return null;
  const page = { kind: 'page' as const, id: owner.id };
  const waiting = !!flight && flight.nodeId === node.id && (flight.revision === undefined || shown < flight.revision);

  // Declared before anything returns: the Remove of a rise left where it can't play sends through it too.
  function send(motion: ScrollMotion | null, edit?: PendingEdit, expectedRevision?: number) {
    const mine: Flight = { nodeId: node.id };
    setFlight(mine);
    const ops = [...(edit?.operations ?? []), { type: 'node.setScrollMotion' as const, owner: page, nodeId: node.id, motion }];
    void commitOps(
      ops,
      named(motion ? 'Set scroll motion' : 'Remove scroll motion', owner, node.id),
      undefined,
      edit?.expectedRevision ?? expectedRevision
    ).then(
      (r) => setFlight((f) => (f !== mine ? f : r?.ok ? { ...mine, revision: r.revision } : null)),
      () => setFlight((f) => (f === mine ? null : f))
    );
  }
  const place = scrollMotionPlace(state, owner, node);
  const saved = isScrollMotion(node.scrollMotion) ? node.scrollMotion : undefined;
  if (!place) {
    if (node.scrollMotion === undefined) return null;
    return (
      <Field
        label="Scroll motion"
        hint="Kept, but it doesn’t play here: only a container reached from the page’s top level through other containers moves with the scroll, never one inside a list, a slot or a section’s content."
        action={
          <button type="button" className="link-btn" disabled={waiting || held} onClick={() => send(null)}>
            Remove
          </button>
        }
      >
        <select className="select" value="" disabled aria-label="Scroll motion">
          <option value="">Doesn’t play here</option>
        </select>
      </Field>
    );
  }
  const entrance = isAppearPreset(node.appear) ? node.appear : undefined;
  const still = waiting || held;
  const change = (patch: Partial<ScrollMotion>, edit?: PendingEdit) => {
    if (still) return false;
    // The rise the typed guard checks: as the author saw it when they began typing. When the rise changed meanwhile so
    // that the number no longer fits it (an end moved past the start typed), the number goes on the rise shown, which
    // the guard then holds for the author to look at, rather than being lost.
    const typed = typedBase();
    const from = [typed ? riseIn(typed.state, owner, node.id) : saved, saved].find(
      (m): m is ScrollMotion => !!m && !scrollMotionProblem({ ...m, ...patch })
    );
    if (!from) return false;
    const next = { ...from, ...patch };
    if (next.distance === from.distance && next.start === from.start && next.end === from.end) return;
    send(next, edit);
  };
  const clearEntrance = () =>
    void applyOps(
      [{ type: 'node.setContent', owner, nodeId: node.id, field: 'appear', value: null }],
      named('Clear entrance', owner, node.id)
    );

  return (
    <div className="insp-scroll-motion" data-testid="scroll-motion">
      <Field
        label="Scroll motion"
        hint={
          held ? (
            'A change to this rise is waiting for you to save it or put it aside. Its settings can be changed once it has.'
          ) : entrance ? (
            <>
              This container has the {APPEAR_LABELS[entrance].toLowerCase()} entrance, set here
              {saved ? ', so the rise it keeps doesn’t play' : ''}. A container enters once or rises with the scroll, not both: clear its
              entrance to give it scroll motion{saved ? ', or remove its scroll motion under Entrance' : ''}.
            </>
          ) : (
            HINT
          )
        }
        action={
          entrance ? (
            <button type="button" className="link-btn" onClick={clearEntrance}>
              Clear entrance
            </button>
          ) : undefined
        }
      >
        <select
          className="select"
          value={saved && !entrance ? saved.preset : ''}
          disabled={still}
          onChange={(e) => {
            const v = e.target.value;
            if (!v) send(null);
            // Planned on the project as shown: a rise set elsewhere that this window hasn't shown yet is never replaced.
            else if (!saved) send({ ...DEFAULT_SCROLL_MOTION, preset: v as ScrollMotionPreset }, undefined, getState().snapshot?.revision);
          }}
        >
          <option value="">None</option>
          {SCROLL_MOTION_PRESETS.map((p) => (
            <option key={p} value={p} disabled={!!entrance}>
              {SCROLL_MOTION_LABELS[p]}
            </option>
          ))}
        </select>
      </Field>
      {saved && !entrance && (
        <>
          <WholeField
            label="Distance"
            unit="px"
            hint={DISTANCE_HINT}
            value={saved.distance}
            readOnly={still}
            shares={oneValue}
            check={(n) =>
              n >= SCROLL_MOTION_DISTANCE.min && n <= SCROLL_MOTION_DISTANCE.max
                ? null
                : `Use a whole number of pixels from ${SCROLL_MOTION_DISTANCE.min} to ${SCROLL_MOTION_DISTANCE.max}.`
            }
            onCommit={(distance, edit) => change({ distance }, edit)}
          />
          <WholeField
            label="Start"
            unit="%"
            hint={RANGE_HINT}
            value={saved.start}
            readOnly={still}
            shares={oneValue}
            check={(n) =>
              n > 100 ? 'Use a whole percentage from 0 to 100.' : n >= saved.end ? `Start before it ends, below ${saved.end}%.` : null
            }
            onCommit={(start, edit) => change({ start }, edit)}
          />
          <WholeField
            label="End"
            unit="%"
            value={saved.end}
            readOnly={still}
            shares={oneValue}
            check={(n) =>
              n > 100 ? 'Use a whole percentage from 0 to 100.' : n <= saved.start ? `End after it starts, above ${saved.start}%.` : null
            }
            onCommit={(end, edit) => change({ end }, edit)}
          />
        </>
      )}
    </div>
  );
}

/** One whole number of a scroll motion, typed with or without its unit, refused with a reason when it can't be saved. */
function WholeField({
  label,
  unit,
  hint,
  value,
  readOnly,
  shares,
  check,
  onCommit
}: {
  label: string;
  unit: 'px' | '%';
  hint?: string;
  value: number;
  /** While an edit of the rise is on its way or held: shown, never changed. */
  readOnly: boolean;
  /** The object every field of one scroll motion hands its DraftInput: they write one value. */
  shares: object;
  /** Why a whole number can't be saved, or null. */
  check: (n: number) => string | null;
  /** false when the number can't be sent now. */
  onCommit: (n: number, edit?: PendingEdit) => unknown;
}) {
  const [problem, setProblem] = useState<string | null>(null);
  const read = (t: string) => readWhole(t, unit);
  const why = (t: string) => {
    const n = read(t);
    return n === null ? (unit === 'px' ? 'Use a whole number of pixels.' : 'Use a whole percentage from 0 to 100.') : check(n);
  };
  return (
    <Field
      label={`${label} (${unit})`}
      hint={hint}
      error={
        problem ? (
          <>
            {problem} <span className="field-saved">Not saved.</span>
          </>
        ) : undefined
      }
    >
      <DraftInput
        className="input sm"
        value={String(value)}
        readOnly={readOnly}
        shares={shares}
        check={(t) => {
          const message = why(t);
          return message ? { message } : null;
        }}
        onProblem={(p) => setProblem(p?.message ?? null)}
        onCommit={(t, edit) => {
          const n = read(t);
          if (n === null || why(t)) return false;
          return onCommit(n, edit);
        }}
      />
    </Field>
  );
}
