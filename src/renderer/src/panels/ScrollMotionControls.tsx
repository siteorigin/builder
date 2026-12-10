import { useState } from 'react';
import type { ElementNode, OwnerRef, ProjectState } from '@shared/types';
import { isAppearPreset } from '@shared/types';
import { treeFor } from '@shared/model';
import {
  DEFAULT_SCROLL_MOTION,
  SCROLL_MOTION_DISTANCE,
  SCROLL_SCALE_FROM,
  isScrollMotion,
  travels,
  withScrollPreset,
  activeScrollMotion,
  presetPlaysAt,
  scrollMotionOwner,
  scrollMotionPlace,
  scrollMotionPresetsAt,
  scrollMotionProblem,
  type ScrollMotionPlace,
  type ScrollMotion,
  type ScrollMotionPreset
} from '@shared/scroll-motion';
import { applyOps, commitOps, getState, typedBase, useStore, type PendingEdit } from '../store';
import { DraftInput, Field } from '../components/ui';
import { forLabel, refTo } from '../lib/edit-label';
import { APPEAR_LABELS, useCanvasReduced, useRiseHeld } from './EntranceControls';
import {
  SCROLL_MOTION_POINTS,
  previewScrollMotion,
  useScrollMotionJump,
  type ScrollMotionJump,
  type ScrollMotionPoint
} from '../lib/scroll-motion-preview';

/** Each scroll motion as the editor names it. */
export const SCROLL_MOTION_LABELS: Record<ScrollMotionPreset, string> = {
  rise: 'Rise',
  fade: 'Fade',
  scale: 'Scale',
  'slide-left': 'Slide left',
  'slide-right': 'Slide right'
};

/** A container's scroll motion in words ("Rise on scroll"), for a section's summary line, or nothing while none plays. */
export function scrollMotionSummary(state: ProjectState, owner: OwnerRef, node: ElementNode): string | undefined {
  const tree = treeFor(state, owner);
  const motion = tree ? activeScrollMotion(owner.kind, tree, node, isAppearPreset(node.appear)) : undefined;
  return motion ? `${SCROLL_MOTION_LABELS[motion.preset]} on scroll` : undefined;
}

/**
 * Where `node` sits for scroll motion (shared/scroll-motion.ts): an ordinary container of a page, which takes every
 * preset; one drawn as part of something else (a list's item, a slot's content, a container of a design), which takes
 * rise, fade or scale; or nowhere it can play (a design's outer root, a collection's layout, the header or footer).
 */
export function scrollMotionPlaceOf(state: ProjectState, owner: OwnerRef, node: ElementNode): ScrollMotionPlace | undefined {
  const tree = scrollMotionOwner(owner.kind) ? treeFor(state, owner) : undefined;
  return tree ? scrollMotionPlace(owner.kind, tree, node.id) : undefined;
}

const STILL_WHERE = 'In older browsers, in print and for visitors who ask for reduced motion, it holds still. Shows in Preview.';
const HINT = `Moves it into place as it scrolls into view, following the scroll both ways: it rises, slides, fades or grows in. ${STILL_WHERE}`;
/** The same, for a container drawn as part of something else, which takes no slide. */
const NESTED_HINT = `Moves it into place as it scrolls into view, following the scroll both ways: it rises, fades or grows in. Each copy of it, in every placement or item, moves as it scrolls into view itself. Inside something that scrolls on its own it follows that up-and-down scroll instead, so in a carousel, which scrolls sideways, it holds still. Only a container reached from the page’s top level through other containers can slide. ${STILL_WHERE}`;
/** What each preset does, said under the choice once it is made. */
const PRESET_HINTS: Record<ScrollMotionPreset, string> = {
  rise: `Sits a little below its place as it starts to come into view, and rises into it as the visitor scrolls, sinking back as they scroll up. Only its position moves. ${STILL_WHERE}`,
  'slide-left': `Sits a little to the right of its place as it starts to come into view, and slides left into it as the visitor scrolls, sliding back as they scroll up. On a right-to-left page it comes from the left. Only its position moves, and nothing sticks out past the side of the page. On a container placed absolutely or fixed, or inside one, it holds still. ${STILL_WHERE}`,
  'slide-right': `Sits a little to the left of its place as it starts to come into view, and slides right into it as the visitor scrolls, sliding back as they scroll up. On a right-to-left page it comes from the right. Only its position moves, and nothing sticks out past the side of the page. On a container placed absolutely or fixed, or inside one, it holds still. ${STILL_WHERE}`,
  fade: `Fades in from transparent as it comes into view, and out again as the visitor scrolls back up. Only its opacity changes. ${STILL_WHERE}`,
  scale: `Starts a little smaller and grows to its full size as it comes into view, shrinking back as the visitor scrolls up. Only its size changes, and nothing around it moves. ${STILL_WHERE}`
};
const distanceHint = (preset: ScrollMotionPreset) =>
  `How far ${preset === 'rise' ? 'below' : 'to the side of'} its place it starts, from ${SCROLL_MOTION_DISTANCE.min} to ${SCROLL_MOTION_DISTANCE.max} pixels.`;
const RANGE_HINT =
  'Where in its entry into view it starts and finishes moving: 0% as its top edge first shows at the bottom of the screen, 100% once all of it is in view, or it fills the screen.';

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

/** A save of this control on its way: until it is refused, or lands and the project shows it, the control waits. */
interface Flight {
  nodeId: string;
  /** Once saved: the project's revision with it. Until this window shows that revision, its motion is not the newest. */
  revision?: number;
}

/** The scroll motion `nodeId` of `owner` has in `state`, when it is one the editor can read. */
function riseIn(state: ProjectState, owner: OwnerRef, nodeId: string): ScrollMotion | undefined {
  const tree = treeFor(state, owner);
  const n = tree?.nodes && Object.hasOwn(tree.nodes, nodeId) ? tree.nodes[nodeId] : undefined;
  return n?.kind === 'element' && isScrollMotion(n.scrollMotion) ? n.scrollMotion : undefined;
}

/**
 * How a container moves with the page's scroll (#5054, #5203, #5379): a preset (Rise, Fade, Scale, and Slide left or
 * Slide right on an ordinary container of a page; scrollMotionPlaceOf) or none, the distance of one that travels, and the part of its entry it moves over. Each change is one
 * edit of the whole motion: a number builds on the motion as the author saw it when they began typing, the same one
 * the store's guard checks, so a motion changed elsewhere meanwhile is held for them rather than written over. Another
 * preset keeps the range, and the distance between presets that travel. While a save is on its way the control waits until this window shows the
 * project with it, and while an edit is held for the author it waits for that to be saved or put aside. A container
 * takes an entrance or scroll motion, never both, so while it has an entrance of its own every preset is off and says why, with
 * the entrance a click away from clearing. Anywhere scroll motion can't play (a design's outer root, a collection's
 * layout, the header or footer) shows nothing, unless a value was left there, which can only be removed, as can a
 * slide left inside a list, a slot or a design. Start, Midpoint and End show only for an ordinary container of a page,
 * the one place a container is drawn once.
 */
export function ScrollMotionField({ state, owner, node }: { state: ProjectState; owner: OwnerRef; node: ElementNode }) {
  const [flight, setFlight] = useState<Flight | null>(null);
  // Each number writes the whole motion, built on the motion as its typing began, so the three are never one control to
  // the store: a save from one is a change the others must not write over, which the guard holds for the author.
  const held = useRiseHeld(owner, node.id);
  const shown = useStore((s) => s.snapshot?.revision ?? 0);
  if (!scrollMotionOwner(owner.kind)) return null;
  const target = { kind: owner.kind, id: owner.id };
  const waiting = !!flight && flight.nodeId === node.id && (flight.revision === undefined || shown < flight.revision);

  // Declared before anything returns: the Remove of a motion left where it can't play sends through it too.
  function send(motion: ScrollMotion | null, edit?: PendingEdit, expectedRevision?: number) {
    const mine: Flight = { nodeId: node.id };
    setFlight(mine);
    const ops = [...(edit?.operations ?? []), { type: 'node.setScrollMotion' as const, owner: target, nodeId: node.id, motion }];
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
  const place = scrollMotionPlaceOf(state, owner, node);
  const read = isScrollMotion(node.scrollMotion) ? node.scrollMotion : undefined;
  // A value of a preset that can't play where the container sits (a slide moved into a list) is kept, and only removed.
  const misplaced = !!read && !presetPlaysAt(place, read.preset);
  const saved = misplaced ? undefined : read;
  if (!place || misplaced) {
    if (node.scrollMotion === undefined) return null;
    return (
      <Field
        label="Scroll motion"
        hint={
          place
            ? 'Kept, but it doesn’t play here: inside a list, a slot or a component’s design a container rises, fades or scales with the scroll, and only one reached from the page’s top level through other containers slides.'
            : owner.kind === 'component'
              ? 'Kept, but it doesn’t play here: a design’s outer container is where its placement’s entrance plays. Give scroll motion to a container inside it.'
              : 'Kept, but it doesn’t play here: only a container of a page or a component’s design moves with the scroll.'
        }
        action={
          <button
            type="button"
            className="link-btn"
            disabled={waiting || held}
            onClick={() => send(null, undefined, getState().snapshot?.revision)}
          >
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
    // The motion the typed guard checks: as the author saw it when they began typing. A number that doesn't fit it (an
    // end moved past the start typed, elsewhere, meanwhile) is refused and stays in its field, unsaved, never sent on
    // another motion.
    const typed = typedBase();
    const from = typed ? riseIn(typed.state, owner, node.id) : saved;
    if (!from || scrollMotionProblem({ ...from, ...patch })) return false;
    // Checked just above: the same preset, with a number of its own changed.
    const next = { ...from, ...patch } as ScrollMotion;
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
            'A change to this scroll motion is waiting for you to save it or put it aside. Its settings can be changed once it has.'
          ) : entrance ? (
            <>
              This container has the {APPEAR_LABELS[entrance].toLowerCase()} entrance, set here
              {saved ? ', so the scroll motion it keeps doesn’t play' : ''}. A container enters once or moves with the scroll, not both:
              clear its entrance to give it scroll motion{saved ? ', or remove its scroll motion under Entrance' : ''}.
            </>
          ) : saved ? (
            PRESET_HINTS[saved.preset]
          ) : place === 'page' ? (
            HINT
          ) : (
            NESTED_HINT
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
            // Planned on the project as shown: a motion set or changed elsewhere that this window hasn't shown yet is never
            // replaced. Another preset keeps the range and, between presets that travel, the distance.
            const at = getState().snapshot?.revision;
            if (!v) send(null, undefined, at);
            else if (!saved) send(withScrollPreset(DEFAULT_SCROLL_MOTION, v as ScrollMotionPreset), undefined, at);
            else if (v !== saved.preset) send(withScrollPreset(saved, v as ScrollMotionPreset), undefined, at);
          }}
        >
          <option value="">None</option>
          {scrollMotionPresetsAt(place).map((p) => (
            <option key={p} value={p} disabled={!!entrance}>
              {SCROLL_MOTION_LABELS[p]}
            </option>
          ))}
        </select>
      </Field>
      {saved && !entrance && (
        <>
          {travels(saved.preset) && saved.distance !== undefined && (
            <WholeField
              label="Distance"
              unit="px"
              hint={distanceHint(saved.preset)}
              value={saved.distance}
              readOnly={still}
              check={(n) =>
                n >= SCROLL_MOTION_DISTANCE.min && n <= SCROLL_MOTION_DISTANCE.max
                  ? null
                  : `Use a whole number of pixels from ${SCROLL_MOTION_DISTANCE.min} to ${SCROLL_MOTION_DISTANCE.max}.`
              }
              onCommit={(distance, edit) => change({ distance }, edit)}
            />
          )}
          <WholeField
            label="Start"
            unit="%"
            hint={RANGE_HINT}
            value={saved.start}
            readOnly={still}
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
            check={(n) =>
              n > 100 ? 'Use a whole percentage from 0 to 100.' : n <= saved.start ? `End after it starts, above ${saved.start}%.` : null
            }
            onCommit={(end, edit) => change({ end }, edit)}
          />
          {/* The jumps scroll the page to the one container selected: one drawn many times (a list's items, a design's
              placements) has no one place to scroll to. */}
          {place === 'page' && owner.kind === 'page' && <MotionJumps owner={owner} nodeId={node.id} motion={saved} still={still} />}
        </>
      )}
    </div>
  );
}

const POINT_LABELS: Record<ScrollMotionPoint, string> = { start: 'Start', midpoint: 'Midpoint', end: 'End' };
const POINT_WORDS: Record<ScrollMotionPoint, string> = { start: 'start', midpoint: 'midpoint', end: 'end' };
const JUMPS_HINT = 'Scrolls the page in Preview to where its motion starts, is halfway, or ends, to see it there.';
const JUMPS_REDUCED = 'Off while the canvas shows reduced motion, where it holds still.';
const JUMPS_STILL = 'Off until the change to its motion is saved.';

/** How the container shows once the page has scrolled to a point of its motion, in words. */
function sits(jump: ScrollMotionJump, motion: ScrollMotion): string {
  const left = 1 - (jump.progress ?? 0);
  switch (motion.preset) {
    case 'fade': {
      const shown = Math.round(100 * (1 - left));
      return shown >= 100 ? 'it shows fully' : shown <= 0 ? 'it is transparent' : `it is ${shown}% faded in`;
    }
    case 'scale': {
      const size = Math.round(100 * (1 - (1 - SCROLL_SCALE_FROM) * left));
      return size >= 100 ? 'it is at its full size' : `it is at ${size}% of its size`;
    }
    default: {
      const away = Math.round((motion.distance ?? 0) * left);
      if (away <= 0) return 'it sits in its place';
      if (motion.preset === 'rise') return `it sits ${away} px below its place`;
      // Slide Left starts to the right of its place, Slide Right to its left, mirrored right to left.
      const right = (motion.preset === 'slide-left') !== !!jump.rtl;
      return `it sits ${away} px to the ${right ? 'right' : 'left'} of its place`;
    }
  }
}

/** What the page showed at the point of the motion the author jumped to, or nothing while it hasn't answered. */
function jumpSaid(jump: ScrollMotionJump, motion: ScrollMotion): string | null {
  const at = POINT_WORDS[jump.point];
  switch (jump.status) {
    case 'reached':
      return `At its ${at}, ${sits(jump, motion)}.`;
    case 'clamped':
      return `The page can’t scroll far enough to show its ${at}. As near as it gets, ${sits(jump, motion)}.`;
    case 'moved':
      return `The page didn’t stay at its ${at}. Where the page settled, ${sits(jump, motion)}.`;
    case 'focus':
      return 'It holds still while part of it has the keyboard focus in the canvas. Click elsewhere on the page, then try again.';
    case 'reduced':
      return 'It holds still while the canvas shows reduced motion.';
    case 'unavailable':
      return 'Its scroll motion isn’t showing in the canvas, so there’s nowhere to scroll to.';
    default:
      return null;
  }
}

/**
 * Start, Midpoint and End of a saved scroll motion (#5056): each scrolls the page in Preview, entering it with the
 * container still selected, to that point of its motion, and says what shows there. Off, saying why, while the canvas
 * shows reduced motion, and while an edit of the motion is on its way or held. Off buttons keep the keyboard's focus.
 */
function MotionJumps({ owner, nodeId, motion, still }: { owner: OwnerRef; nodeId: string; motion: ScrollMotion; still: boolean }) {
  const reduced = useCanvasReduced();
  const jump = useScrollMotionJump();
  const selected = useStore((s) => s.selection);
  const ours = !!jump && !!selected && selected.owner.id === owner.id && selected.nodeId === nodeId && !selected.instancePath.length;
  const said = ours && jump ? jumpSaid(jump, motion) : null;
  const off = reduced || still;
  return (
    <Field label="Preview at" hint={reduced ? JUMPS_REDUCED : still ? JUMPS_STILL : (said ?? JUMPS_HINT)}>
      <div className="insp-rise-jumps">
        {SCROLL_MOTION_POINTS.map((point) => (
          <button
            key={point}
            type="button"
            className="btn btn-sm"
            aria-disabled={off || undefined}
            onClick={() => {
              if (!off) previewScrollMotion(owner, nodeId, point);
            }}
          >
            {POINT_LABELS[point]}
          </button>
        ))}
        <span className="sr-only" role="status">
          {said ?? ''}
        </span>
      </div>
    </Field>
  );
}

const CHANGED = 'The scroll motion changed while you typed, so this no longer fits it. Check its numbers and type it again.';

/** One whole number of a scroll motion, typed with or without its unit, refused with a reason when it can't be saved. */
function WholeField({
  label,
  unit,
  hint,
  value,
  readOnly,
  check,
  onCommit
}: {
  label: string;
  unit: 'px' | '%';
  hint?: string;
  value: number;
  /** While an edit of the motion is on its way or held: shown, never changed. */
  readOnly: boolean;
  /** Why a whole number can't be saved, or null. */
  check: (n: number) => string | null;
  /** false when the number can't be sent now. */
  onCommit: (n: number, edit?: PendingEdit) => unknown;
}) {
  const [problem, setProblem] = useState<string | null>(null);
  // A number refused because the motion changed while it was typed: said until the author types again.
  const [changed, setChanged] = useState(false);
  const shown = problem ?? (changed ? CHANGED : null);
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
        shown ? (
          <>
            {shown} <span className="field-saved">Not saved.</span>
          </>
        ) : undefined
      }
    >
      <DraftInput
        className="input sm"
        value={String(value)}
        readOnly={readOnly}
        check={(t) => {
          const message = why(t);
          return message ? { message } : null;
        }}
        onProblem={(p) => setProblem(p?.message ?? null)}
        onLive={() => setChanged(false)}
        onCommit={(t, edit) => {
          const n = read(t);
          if (n === null || why(t)) return false;
          const r = onCommit(n, edit);
          // Refused against the motion as typing began, which changed meanwhile: said, never put back without a word.
          setChanged(r === false);
          return r;
        }}
      />
    </Field>
  );
}
