import {
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactElement,
  type CSSProperties
} from 'react';
import type { AppearPreset, ElementNode, OwnerRef, ProjectState } from '@shared/types';
import { APPEAR_PRESETS, isAppearPreset } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { treeFor } from '@shared/model';
import { inheritedEntrance, resolveEntrance, type EntranceResolution } from '@engine/entrance';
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
import { commitOps, getState, typedBase, useStore, type PendingEdit } from '../store';
import { ChoiceField, DraftInput, Field } from '../components/ui';
import { Tooltip } from '../components/Tooltip';
import { forLabel, refTo } from '../lib/edit-label';
import {
  APPEAR_LABELS,
  ENTRANCE_SOURCE_WORDS,
  EntranceField,
  ENTRANCE_INFO,
  EntranceOptions,
  ReplayButton,
  entranceWords,
  useCanvasReduced,
  useMotionHeld
} from './EntranceControls';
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

/** How a container moves, chosen once: not at all, once as it first scrolls into view, or with the scroll. */
type MotionMode = 'none' | 'entrance' | 'scroll';

const MODE_INFO =
  'A container either enters once, the first time it scrolls into view, or moves with the scroll as it comes into view, never both. Without JavaScript, in older browsers, in print and for visitors who ask for reduced motion, it simply shows in its place.';
const REDUCED_NOTE = 'Reduced motion is on in the canvas, so it stays in its resting place there.';
const HELD = 'A change to this container’s motion is waiting for you to save it or put it aside. Its motion can be changed once it has.';
const SAVING = 'Waiting for the last change to its motion to be saved.';

/** What each preset does, in one line, with its own numbers. */
function presetSays(m: ScrollMotion): string {
  switch (m.preset) {
    case 'rise':
      return `Rises ${m.distance ?? 0} px into its resting place as it scrolls into view.`;
    case 'slide-left':
      return `Slides ${m.distance ?? 0} px left into its resting place as it scrolls into view.`;
    case 'slide-right':
      return `Slides ${m.distance ?? 0} px right into its resting place as it scrolls into view.`;
    case 'fade':
      return 'Fades in from transparent as it scrolls into view.';
    case 'scale':
      return `Grows from ${Math.round(SCROLL_SCALE_FROM * 100)}% to its full size as it scrolls into view.`;
  }
}

/** The rest of what a preset does, for its info button: how it follows the scroll back, and where it holds still. */
const PRESET_MORE: Record<ScrollMotionPreset, string> = {
  rise: 'It follows the scroll both ways, sinking back as the visitor scrolls up. Only its position moves.',
  'slide-left':
    'It follows the scroll both ways, sliding back as the visitor scrolls up. On a right-to-left page it comes from the left. Only its position moves, and nothing sticks out past the side of the page. On a container placed absolutely or fixed, or inside one, it holds still.',
  'slide-right':
    'It follows the scroll both ways, sliding back as the visitor scrolls up. On a right-to-left page it comes from the right. Only its position moves, and nothing sticks out past the side of the page. On a container placed absolutely or fixed, or inside one, it holds still.',
  fade: 'It follows the scroll both ways, fading out again as the visitor scrolls up. Only its opacity changes.',
  scale: 'It follows the scroll both ways, shrinking back as the visitor scrolls up. Only its size changes, and nothing around it moves.'
};
const NESTED_MORE =
  'Each copy of it, in every placement or item, moves as it scrolls into view itself. Inside something that scrolls on its own it follows that up-and-down scroll instead, so in a carousel, which scrolls sideways, it holds still. Only a container reached from the page’s top level through other containers can slide.';
const STILL_WHERE = 'In older browsers, in print and for visitors who ask for reduced motion, it holds still in its place.';
const RANGE_INFO =
  'The part of its entry into view it moves over: 0% as its top edge first shows at the bottom of the screen, 100% once all of it is in view, or it fills the screen. Before the start it waits where the motion begins, and past the end it sits in its place.';

/** `what` was done to the motion of `nodeId`, named for History from the project as it is now. */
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
 * The entrance `node` would follow once it no longer moves with the scroll: a container that rises takes none from
 * the site (engine/entrance.ts), so what it inherits is read as if its scroll motion were gone.
 */
function inheritedWithoutScroll(state: ProjectState, owner: OwnerRef, node: ElementNode): EntranceResolution {
  if (node.scrollMotion === undefined) return inheritedEntrance(state, owner, node.id);
  const still = { ...node, scrollMotion: undefined };
  try {
    if (owner.kind === 'page') {
      const page = state.pages[owner.id];
      if (!page) return inheritedEntrance(state, owner, node.id);
      return inheritedEntrance(
        { ...state, pages: { ...state.pages, [owner.id]: { ...page, nodes: { ...page.nodes, [node.id]: still } } } },
        owner,
        node.id
      );
    }
    if (owner.kind === 'component') {
      const def = state.components[owner.id];
      if (def?.kind !== 'managed' || !def.tree) return inheritedEntrance(state, owner, node.id);
      const tree = { ...def.tree, nodes: { ...def.tree.nodes, [node.id]: still } };
      return inheritedEntrance({ ...state, components: { ...state.components, [owner.id]: { ...def, tree } } }, owner, node.id);
    }
  } catch {
    // Read as it is: the motion's own reading is the safe one.
  }
  return inheritedEntrance(state, owner, node.id);
}

/** What each mode was last set to on a container, this session: switching away and back gives it back. */
const lastChoice = new Map<string, { appear?: AppearPreset | null; motion?: ScrollMotion }>();

/**
 * A container's motion (#5936): one choice of how it moves (not at all, once as it first scrolls into view, or with
 * the scroll; #5051, #5379, never both), and under it only what that choice takes. An entrance is chosen, followed from
 * where it is inherited, and timed (EntranceOptions); a scroll motion is chosen, sized, given the part of its entry it
 * moves over on one 0–100% track, and stepped through in Preview (MotionJumps). Changing the choice is one edit: it
 * clears what the container had and gives it the new kind, and a kind left and come back to gets back what it had.
 * Each number writes the whole motion, built on the motion as the author saw it when they began typing, the same one the
 * store's guard checks, so a motion changed elsewhere meanwhile is held for them rather than written over. While a save
 * is on its way the field waits until this window shows the project with it, and while an edit is held for the author
 * it waits for that to be saved or put aside. Where scroll motion can't play (a collection's layout, the header or
 * footer, a design's outer root) only the entrance shows, with any scroll motion left there offered for removal.
 */
export function MotionField({ state, owner, node }: { state: ProjectState; owner: OwnerRef; node: ElementNode }) {
  const [flight, setFlight] = useState<Flight | null>(null);
  // Each number writes the whole motion, built on the motion as its typing began, so the three are never one control to
  // the store: a save from one is a change the others must not write over, which the guard holds for the author.
  const held = useMotionHeld(owner, node.id);
  const shown = useStore((s) => s.snapshot?.revision ?? 0);
  const reduced = useCanvasReduced();
  const waiting = !!flight && flight.nodeId === node.id && (flight.revision === undefined || shown < flight.revision);

  /** Sends `ops` as one edit; `settled` hears whether it was saved, so a gesture refused late lets go of its draft. */
  function send(ops: EditOperation[], label: string, expectedRevision?: number, edit?: PendingEdit, settled?: (saved: boolean) => void) {
    const mine: Flight = { nodeId: node.id };
    setFlight(mine);
    void commitOps(
      [...(edit?.operations ?? []), ...ops],
      named(label, owner, node.id),
      undefined,
      edit?.expectedRevision ?? expectedRevision
    ).then(
      (r) => {
        setFlight((f) => (f !== mine ? f : r?.ok ? { ...mine, revision: r.revision } : null));
        settled?.(!!r?.ok);
      },
      () => {
        setFlight((f) => (f === mine ? null : f));
        settled?.(false);
      }
    );
  }

  const place = scrollMotionPlaceOf(state, owner, node);
  const read = isScrollMotion(node.scrollMotion) ? node.scrollMotion : undefined;
  // A value of a preset that can't play where the container sits (a slide moved into a list) is kept, and only removed.
  const misplaced = !!read && !presetPlaysAt(place, read.preset);
  if (!scrollMotionOwner(owner.kind) || !place || misplaced) {
    return (
      <>
        <EntranceField state={state} owner={owner} node={node} />
        {node.scrollMotion !== undefined && (
          <LeftScrollMotion
            owner={owner}
            node={node}
            place={place}
            still={waiting || held}
            onRemove={() =>
              send(
                [{ type: 'node.setScrollMotion', owner: owner as ScrollOwner, nodeId: node.id, motion: null }],
                'Remove scroll motion',
                getState().snapshot?.revision
              )
            }
          />
        )}
      </>
    );
  }
  const target = { kind: owner.kind, id: owner.id } as ScrollOwner;
  const saved = read;
  const entrance = isAppearPreset(node.appear) ? node.appear : undefined;
  const resolved = resolveEntrance(state, owner, node.id);
  const inherited = inheritedWithoutScroll(state, owner, node);
  const mode: MotionMode = saved && !entrance ? 'scroll' : resolved.preset ? 'entrance' : 'none';
  const still = waiting || held;
  const key = `${getState().snapshot?.workspaceKey ?? ''}:${owner.kind}:${owner.id}:${node.id}`;

  const choose = (next: MotionMode) => {
    if (still || next === mode) return;
    const memo = { ...lastChoice.get(key) };
    if (saved) memo.motion = saved;
    // The entrance left: its own, or following what it inherits, which is a choice too.
    if (mode === 'entrance') memo.appear = entrance ?? null;
    lastChoice.set(key, memo);
    const ops: EditOperation[] = [];
    const setAppear = (value: string | null) =>
      ops.push({ type: 'node.setContent', owner, nodeId: node.id, field: 'appear', value } as EditOperation);
    if (next === 'scroll') {
      // The entrance goes first: the engine takes no scroll motion while one is set.
      if (entrance) setAppear(null);
      const motion = memo.motion && presetPlaysAt(place, memo.motion.preset) ? memo.motion : DEFAULT_SCROLL_MOTION;
      ops.push({ type: 'node.setScrollMotion', owner: target, nodeId: node.id, motion });
    } else {
      if (saved) ops.push({ type: 'node.setScrollMotion', owner: target, nodeId: node.id, motion: null });
      if (next === 'none') {
        // Off here, so nothing it would inherit plays in its place.
        if (inherited.preset) {
          if (node.appear !== 'none') setAppear('none');
        } else if (node.appear !== undefined) setAppear(null);
      } else {
        const want = memo.appear !== undefined && (memo.appear || inherited.preset) ? memo.appear : inherited.preset ? null : 'fade';
        if ((node.appear ?? null) !== want) setAppear(want);
      }
    }
    if (!ops.length) return;
    send(
      ops,
      next === 'scroll' ? 'Move with the scroll' : next === 'entrance' ? 'Enter once' : 'Turn motion off',
      getState().snapshot?.revision
    );
  };

  const change = (patch: Partial<ScrollMotion>, edit?: PendingEdit, settled?: (saved: boolean) => void) => {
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
    send([{ type: 'node.setScrollMotion', owner: target, nodeId: node.id, motion: next }], 'Set scroll motion', undefined, edit, settled);
  };

  const why = held ? HELD : waiting ? SAVING : undefined;
  // What every control that waits points at, so the keyboard hears why it can't be changed.
  const stillId = `motion-still-${node.id}`;
  const modeHint = held ? (
    HELD
  ) : mode === 'none' ? (
    inherited.preset && node.appear === 'none' ? (
      `Turned off here, in place of ${APPEAR_LABELS[inherited.preset]} ${sourceFrom(inherited)}.`
    ) : (
      'It shows in its place, with no motion.'
    )
  ) : reduced ? (
    <span className="insp-motion-reduced">{REDUCED_NOTE}</span>
  ) : undefined;

  return (
    <div className="insp-motion" data-testid="motion">
      {why && (
        <span id={stillId} className="sr-only">
          {why}
        </span>
      )}
      <ChoiceField<MotionMode>
        label="Motion"
        info={MODE_INFO}
        hint={modeHint}
        full
        value={mode}
        onChange={choose}
        options={[
          { value: 'none', label: 'None', disabled: still, title: why },
          { value: 'entrance', label: 'Enter once', disabled: still, title: why },
          { value: 'scroll', label: 'On scroll', disabled: still, title: why }
        ]}
      />
      {mode === 'entrance' && (
        <EntranceBody
          state={state}
          owner={owner}
          node={node}
          inherited={inherited}
          keeps={saved}
          still={still}
          stillId={why ? stillId : undefined}
          send={send}
        />
      )}
      {mode === 'scroll' && saved && (
        <ScrollBody
          owner={owner}
          node={node}
          place={place}
          motion={saved}
          still={still}
          stillId={why ? stillId : undefined}
          change={change}
          setPreset={(p) => {
            if (still || p === saved.preset) return;
            send(
              [{ type: 'node.setScrollMotion', owner: target, nodeId: node.id, motion: withScrollPreset(saved, p) }],
              'Set scroll motion',
              getState().snapshot?.revision
            );
          }}
        />
      )}
    </div>
  );
}

type ScrollOwner = { kind: 'page' | 'component'; id: string };

/** Why the field's controls wait, said on each. */
const STILL_WHY = 'Off until the change to its motion is saved.';

/** Where an inherited entrance comes from, as a phrase ("from Site styles"). */
const sourceFrom = (r: EntranceResolution) => (r.source ? ENTRANCE_SOURCE_WORDS[r.source] : '');

/**
 * A container's entrance, once Enter once is chosen: which entrance (followed from its design or the site, or its own),
 * Replay beside it, and its direction and delay (EntranceOptions). A container edited by hand to keep a scroll motion
 * as well says so, with a way to remove it.
 */
function EntranceBody({
  state,
  owner,
  node,
  inherited,
  keeps,
  still,
  stillId,
  send
}: {
  state: ProjectState;
  owner: OwnerRef;
  node: ElementNode;
  inherited: EntranceResolution;
  keeps: ScrollMotion | undefined;
  still: boolean;
  /** The element saying why its controls wait, while they do. */
  stillId?: string;
  send: (ops: EditOperation[], label: string, expectedRevision?: number) => void;
}) {
  const own = isAppearPreset(node.appear) ? node.appear : undefined;
  const resolved = resolveEntrance(state, owner, node.id);
  const value = own ?? '';
  // Where it comes from, said once: the choice itself names what is followed.
  const source = own && inherited.preset ? `Set here, in place of ${APPEAR_LABELS[inherited.preset]} ${sourceFrom(inherited)}.` : '';
  const hint = (
    <>
      Plays once as it first scrolls into view.{source ? ` ${source}` : ''}
      {keeps && (
        <span className="field-hint-note">
          It also keeps a {SCROLL_MOTION_LABELS[keeps.preset].toLowerCase()} scroll motion, which doesn’t play while it has an entrance.
        </span>
      )}
    </>
  );
  const set = (v: string) =>
    send(
      [{ type: 'node.setContent', owner, nodeId: node.id, field: 'appear', value: v || null } as EditOperation],
      v ? 'Set entrance' : 'Follow inherited entrance',
      getState().snapshot?.revision
    );
  return (
    <div className="insp-motion-body" data-testid="entrance">
      <Field
        label="Entrance"
        info={ENTRANCE_INFO}
        hint={hint}
        action={
          keeps ? (
            <button
              type="button"
              className="link-btn"
              aria-disabled={still || undefined}
              aria-describedby={stillId}
              onClick={() => {
                if (still) return;
                send(
                  [{ type: 'node.setScrollMotion', owner: owner as ScrollOwner, nodeId: node.id, motion: null }],
                  'Remove scroll motion',
                  getState().snapshot?.revision
                );
              }}
            >
              Remove scroll motion
            </button>
          ) : (
            <ReplayButton owner={owner} node={node} still={still ? STILL_WHY : undefined} />
          )
        }
      >
        <select
          className="select"
          value={value}
          aria-disabled={still || undefined}
          aria-describedby={stillId}
          onChange={(e) => {
            if (!still) set(e.target.value);
          }}
        >
          {inherited.preset && <option value="">Follow ({entranceWords(inherited)})</option>}
          {/* The engine takes no other entrance while a scroll motion is kept (a project edited by hand to have both):
              none is offered until it is removed. */}
          {APPEAR_PRESETS.map((p) => (
            <option key={p} value={p} disabled={!!keeps}>
              {APPEAR_LABELS[p]}
            </option>
          ))}
        </select>
      </Field>
      <EntranceOptions
        state={state}
        owner={owner}
        node={node}
        // Whatever it comes from, the site's motion style included, the page times it by the container's own choices.
        preset={resolved.preset}
        still={still ? STILL_WHY : undefined}
        commit={(ops, label) => send(ops, label, getState().snapshot?.revision)}
      />
    </div>
  );
}

/**
 * A container's scroll motion, once On scroll is chosen: its effect with a figure of how it moves, how far a rise or a
 * slide travels, the part of its entry it moves over as one span on a 0–100% track (with its two exact numbers), and
 * Start, Midpoint and End of that span to step through in Preview, where a page's container is drawn once.
 */
function ScrollBody({
  owner,
  node,
  place,
  motion,
  still,
  stillId,
  change,
  setPreset
}: {
  owner: OwnerRef;
  node: ElementNode;
  place: ScrollMotionPlace;
  motion: ScrollMotion;
  still: boolean;
  stillId?: string;
  change: (patch: Partial<ScrollMotion>, edit?: PendingEdit, settled?: (saved: boolean) => void) => unknown;
  setPreset: (p: ScrollMotionPreset) => void;
}) {
  const jumps = place === 'page' && owner.kind === 'page';
  const jump = useScrollMotionJump();
  const selected = useStore((s) => s.selection);
  const ours = !!jump && !!selected && selected.owner.id === owner.id && selected.nodeId === node.id && !selected.instancePath.length;
  const answered = ours && jump && jump.status !== 'pending' && typeof jump.progress === 'number' ? jump : null;
  // Where the page was left, on the entry track: the motion's own share of the way, laid on its span.
  const playhead = answered ? motion.start + (answered.progress ?? 0) * (motion.end - motion.start) : undefined;
  const effectId = `motion-effect-${node.id}`;
  // The span while a thumb is dragged or a key held: shown in its numbers before it is sent.
  const [draft, setDraft] = useState<{ start: number; end: number } | null>(null);
  // The distance while its slider is dragged: the words and the figure follow it.
  const [far, setFar] = useState<number | null>(null);
  const span = draft ?? motion;
  const shown = {
    ...motion,
    start: span.start,
    end: span.end,
    ...(far !== null && motion.distance !== undefined ? { distance: far } : {})
  } as ScrollMotion;
  return (
    <div className="insp-motion-body" data-testid="scroll-motion">
      <Field
        label="Effect"
        controlId={effectId}
        info={`${PRESET_MORE[motion.preset]}${place === 'nested' ? ` ${NESTED_MORE}` : ''} ${STILL_WHERE}`}
        hint={presetSays(shown)}
      >
        <div className="insp-motion-effect">
          <select
            id={effectId}
            className="select"
            value={motion.preset}
            // Kept in the keyboard's reach while it waits, so its reason can be read (house rule: aria-disabled).
            aria-disabled={still || undefined}
            aria-describedby={[stillId, `${effectId}-note`, `${effectId}-info`].filter(Boolean).join(' ')}
            onChange={(e) => {
              if (!still) setPreset(e.target.value as ScrollMotionPreset);
            }}
          >
            {scrollMotionPresetsAt(place).map((p) => (
              <option key={p} value={p}>
                {SCROLL_MOTION_LABELS[p]}
              </option>
            ))}
          </select>
          <MotionFigure motion={shown} />
        </div>
      </Field>
      {travels(motion.preset) && motion.distance !== undefined && (
        <WholeField
          label="Distance"
          unit="px"
          value={motion.distance}
          readOnly={still}
          slider={{ min: SCROLL_MOTION_DISTANCE.min, max: SCROLL_MOTION_DISTANCE.max, name: 'Distance' }}
          stillId={stillId}
          check={(n) =>
            n >= SCROLL_MOTION_DISTANCE.min && n <= SCROLL_MOTION_DISTANCE.max
              ? null
              : `Use a whole number of pixels from ${SCROLL_MOTION_DISTANCE.min} to ${SCROLL_MOTION_DISTANCE.max}.`
          }
          onDraft={setFar}
          onCommit={(distance, edit, settled) => change({ distance }, edit, settled)}
        />
      )}
      <Field label="Entry range" info={RANGE_INFO} extra={<span className="insp-motion-span">{`${span.start}–${span.end}%`}</span>}>
        <RangeTrack
          start={motion.start}
          end={motion.end}
          readOnly={still}
          stillId={stillId}
          playhead={draft ? undefined : playhead}
          reached={answered?.status === 'reached'}
          onDraft={setDraft}
          onCommit={(patch, settled) => change(patch, undefined, settled)}
        />
        <div className="insp-motion-pair">
          <WholeField
            label="Start"
            unit="%"
            value={span.start}
            readOnly={still}
            check={(n) =>
              n > 100 ? 'Use a whole percentage from 0 to 100.' : n >= motion.end ? `Start before it ends, below ${motion.end}%.` : null
            }
            onCommit={(start, edit) => change({ start }, edit)}
          />
          <WholeField
            label="End"
            unit="%"
            value={span.end}
            readOnly={still}
            check={(n) =>
              n > 100 ? 'Use a whole percentage from 0 to 100.' : n <= motion.start ? `End after it starts, above ${motion.start}%.` : null
            }
            onCommit={(end, edit) => change({ end }, edit)}
          />
        </div>
      </Field>
      {/* The jumps scroll the page to the one container selected: one drawn many times (a list's items, a design's
          placements) has no one place to scroll to. */}
      {jumps && (
        <MotionJumps owner={owner} nodeId={node.id} motion={motion} span={span} still={still} jump={ours && !draft ? jump : null} />
      )}
    </div>
  );
}

/**
 * A small picture of how the motion moves, beside its name, drawn as Preview marks it (canvas/MotionMark.tsx): the
 * container where it starts solid, the place it comes to rest dashed, and an arrow the way it travels between them;
 * for a fade, from faint to whole, and for a scale, from smaller to the full size it rests at. The words under the
 * effect say the same; the picture is for the eye only.
 */
function MotionFigure({ motion }: { motion: ScrollMotion }) {
  // How far the start sits from the place, drawn between 4 and 12 units for 1 to 64 px.
  const away = 4 + Math.round(((motion.distance ?? 0) / SCROLL_MOTION_DISTANCE.max) * 8);
  const W = 64;
  const H = 40;
  const dashed = { className: 'rest', rx: 2.5 } as const;
  const solid = { className: 'fill solid', rx: 2.5 } as const;
  const svg = (children: ReactElement) => (
    <svg className="insp-motion-figure" viewBox={`0 0 ${W} ${H}`} aria-hidden="true">
      {children}
    </svg>
  );
  switch (motion.preset) {
    case 'rise': {
      // The place, and the container below it, rising to it.
      const w = 26;
      const h = 14;
      const x = 19;
      const y = Math.round((H - h - away) / 2);
      return svg(
        <>
          <rect x={x} y={y} width={w} height={h} {...dashed} />
          <rect x={x} y={y + away} width={w} height={h} {...solid} />
          <path className="arrow" d={`M${x + w + 7} ${y + away + h - 1} V${y + 2} m-3 3 l3 -3 l3 3`} />
        </>
      );
    }
    case 'slide-left':
    case 'slide-right': {
      // Slide Left starts to the right of its place and moves left; Slide Right the other way.
      const w = 24;
      const h = 14;
      const left = motion.preset === 'slide-left';
      const x = Math.round((W - w - away) / 2) + (left ? 0 : away);
      const y = 7;
      const from = left ? x + away : x - away;
      const ay = y + h + 9;
      return svg(
        <>
          <rect x={x} y={y} width={w} height={h} {...dashed} />
          <rect x={from} y={y} width={w} height={h} {...solid} />
          <path
            className="arrow"
            d={left ? `M${from + w - 2} ${ay} H${x + 2} m3 -3 l-3 3 l3 3` : `M${from + 2} ${ay} H${x + w - 2} m-3 -3 l3 3 l-3 3`}
          />
        </>
      );
    }
    case 'fade':
      return svg(
        <>
          <rect x={5} y={13} width={20} height={14} rx={2.5} className="fill solid" opacity={0.22} />
          <path className="arrow" d="M29 20 h7 m-3 -3 l3 3 l-3 3" />
          <rect x={40} y={13} width={20} height={14} rx={2.5} className="fill solid" />
        </>
      );
    case 'scale': {
      // The full size it rests at, dashed, and the smaller container it grows from, solid, inside it, with arrows from
      // its corners out to the dashed ones.
      const w = 44;
      const h = 28;
      const x = (W - w) / 2;
      const y = (H - h) / 2;
      const k = 0.42;
      const sx = x + (w * (1 - k)) / 2;
      const sy = y + (h * (1 - k)) / 2;
      return svg(
        <>
          <rect x={x} y={y} width={w} height={h} {...dashed} />
          <rect x={sx} y={sy} width={w * k} height={h * k} rx={2} className="fill solid" />
          <path className="arrow" d={`M${sx - 2} ${sy - 2} L${x + 3} ${y + 3} m0 3.5 v-3.5 h3.5`} />
          <path className="arrow" d={`M${sx + w * k + 2} ${sy + h * k + 2} L${x + w - 3} ${y + h - 3} m0 -3.5 v3.5 h-3.5`} />
        </>
      );
    }
  }
}

/**
 * The part of its entry a scroll motion moves over, as one span on a 0–100% track: two thumbs (WAI-ARIA APG
 * multi-thumb slider), each a slider of its own that can't pass the other, moved by dragging, by a press on the track
 * (the nearer thumb comes), or from the keyboard (arrows by 1, Page Up and Page Down by 10, Home and End to as far as
 * it goes). A drag, or a key held, is one edit, sent when it ends. Where the page was left by Start, Midpoint or End
 * shows on the track as a mark.
 */
function RangeTrack({
  start,
  end,
  readOnly,
  playhead,
  reached,
  stillId,
  onDraft,
  onCommit
}: {
  start: number;
  end: number;
  readOnly: boolean;
  stillId?: string;
  playhead?: number;
  /** The page reached the point the playhead marks, so it is drawn as the current point. */
  reached?: boolean;
  /** The span as it is being moved, or null once it is sent or let go. */
  onDraft: (span: { start: number; end: number } | null) => void;
  /** Sends the span; `settled` hears whether it was saved. false when it can't be sent now. */
  onCommit: (patch: { start?: number; end?: number }, settled: (saved: boolean) => void) => unknown;
}) {
  const track = useRef<HTMLDivElement>(null);
  const [moved, setMoved] = useState<{ start: number; end: number } | null>(null);
  const live = useRef<{ start: number; end: number } | null>(null);
  const dragging = useRef<'start' | 'end' | null>(null);
  useEffect(() => {
    live.current = null;
    setMoved(null);
    onDraft(null);
  }, [start, end]); // eslint-disable-line react-hooks/exhaustive-deps
  const s = moved?.start ?? start;
  const e = moved?.end ?? end;
  const limits = (which: 'start' | 'end', at = { start: s, end: e }) =>
    which === 'start' ? { min: 0, max: at.end - 1 } : { min: at.start + 1, max: 100 };
  const put = (which: 'start' | 'end', v: number) => {
    const at = live.current ?? { start, end };
    const { min, max } = limits(which, at);
    const next = { ...at, [which]: Math.min(max, Math.max(min, Math.round(v))) };
    live.current = next;
    setMoved(next);
    onDraft(next);
  };
  const commit = () => {
    dragging.current = null;
    const at = live.current;
    if (!at) return;
    if (at.start === start && at.end === end) {
      live.current = null;
      setMoved(null);
      onDraft(null);
      return;
    }
    // Refused, now or once the save answers (the motion can't take it, or changed meanwhile): the track goes back to
    // the saved span. A save that lands moves the saved span, which lets go of the draft (the effect above).
    const letGo = () => {
      if (live.current !== at) return;
      live.current = null;
      setMoved(null);
      onDraft(null);
    };
    const settled = (saved: boolean) => {
      if (!saved) letGo();
    };
    const r =
      at.start !== start && at.end !== end
        ? onCommit({ start: at.start, end: at.end }, settled)
        : onCommit(at.start !== start ? { start: at.start } : { end: at.end }, settled);
    if (r === false) letGo();
  };
  const share = (clientX: number) => {
    const r = track.current?.getBoundingClientRect();
    return r && r.width ? ((clientX - r.left) / r.width) * 100 : 0;
  };
  const keys = (which: 'start' | 'end') => (ev: KeyboardEvent<HTMLElement>) => {
    if (readOnly) return;
    const v = which === 'start' ? (live.current ?? { start, end }).start : (live.current ?? { start, end }).end;
    const { min, max } = limits(which, live.current ?? { start, end });
    const step: Record<string, number> = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1, PageUp: 10, PageDown: -10 };
    let next: number | null = null;
    if (ev.key in step) next = v + step[ev.key];
    else if (ev.key === 'Home') next = min;
    else if (ev.key === 'End') next = max;
    if (next === null) return;
    ev.preventDefault();
    put(which, next);
  };
  const grab = (which: 'start' | 'end') => (ev: ReactPointerEvent<HTMLElement>) => {
    if (readOnly || ev.button !== 0) return;
    ev.preventDefault();
    ev.stopPropagation();
    (ev.currentTarget as HTMLElement).focus();
    (ev.currentTarget as HTMLElement).setPointerCapture?.(ev.pointerId);
    dragging.current = which;
  };
  const drag = (ev: ReactPointerEvent<HTMLElement>) => {
    if (dragging.current) put(dragging.current, share(ev.clientX));
  };
  const thumb = (which: 'start' | 'end') => {
    const v = which === 'start' ? s : e;
    const { min, max } = limits(which);
    return (
      <span
        role="slider"
        tabIndex={0}
        className={`insp-range-thumb ${which}${moved && moved[which] !== (which === 'start' ? start : end) ? ' moving' : ''}`}
        style={{ left: `${v}%` }}
        aria-label={which === 'start' ? 'Start of the entry range' : 'End of the entry range'}
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuenow={v}
        aria-valuetext={`${v}%`}
        aria-disabled={readOnly || undefined}
        aria-describedby={readOnly ? stillId : undefined}
        onKeyDown={keys(which)}
        onKeyUp={commit}
        onBlur={commit}
        onPointerDown={grab(which)}
        onPointerMove={drag}
        onPointerUp={commit}
        onPointerCancel={commit}
      />
    );
  };
  return (
    // Thumbs this close would cover each other: drawn a little apart, above and below the rail, where they truly are.
    <div className={`insp-range${readOnly ? ' still' : ''}${e - s < 6 ? ' close' : ''}`}>
      <div
        ref={track}
        className="insp-range-track"
        onPointerDown={(ev) => {
          if (readOnly || ev.button !== 0) return;
          ev.preventDefault();
          const at = share(ev.clientX);
          const which = Math.abs(at - s) <= Math.abs(at - e) ? 'start' : 'end';
          // The thumb takes the focus and the pointer first: the other one's blur, on the span as it was, sends nothing.
          const el = ev.currentTarget.querySelector<HTMLElement>(`.insp-range-thumb.${which}`);
          el?.focus();
          el?.setPointerCapture?.(ev.pointerId);
          dragging.current = which;
          put(which, at);
        }}
      >
        <span className="insp-range-rail" />
        <span className="insp-range-span" style={{ left: `${s}%`, width: `${e - s}%` }} />
        {playhead !== undefined && (
          <span className={`insp-range-playhead${reached ? ' reached' : ''}`} style={{ left: `${playhead}%` }} aria-hidden="true" />
        )}
        {thumb('start')}
        {thumb('end')}
      </div>
      <div className="insp-range-scale" aria-hidden="true">
        <span>0%</span>
        <span>Entry into view</span>
        <span>100%</span>
      </div>
    </div>
  );
}

/** A scroll motion left where it doesn't play: named, with why, and only removed. */
function LeftScrollMotion({
  owner,
  node,
  place,
  still,
  onRemove
}: {
  owner: OwnerRef;
  node: ElementNode;
  place: ScrollMotionPlace | undefined;
  still: boolean;
  onRemove: () => void;
}) {
  const kept = isScrollMotion(node.scrollMotion) ? SCROLL_MOTION_LABELS[node.scrollMotion.preset] : 'A scroll motion';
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
        <Tooltip state={still ? STILL_WHY : 'Removes the scroll motion from the project'}>
          <button
            type="button"
            className="link-btn"
            aria-disabled={still || undefined}
            onClick={() => {
              if (!still) onRemove();
            }}
          >
            Remove
          </button>
        </Tooltip>
      }
    >
      <p className="insp-motion-left">{kept}, which doesn’t play here</p>
    </Field>
  );
}

const POINT_LABELS: Record<ScrollMotionPoint, string> = { start: 'Start', midpoint: 'Midpoint', end: 'End' };
const POINT_WORDS: Record<ScrollMotionPoint, string> = { start: 'start', midpoint: 'midpoint', end: 'end' };
const POINT_SHARE: Record<ScrollMotionPoint, number> = { start: 0, midpoint: 0.5, end: 1 };
/** The point of its entry `point` is at, to the half percent a midpoint between two whole ones takes. */
export const pointAt = (motion: { start: number; end: number }, point: ScrollMotionPoint) =>
  String(Math.round((motion.start + POINT_SHARE[point] * (motion.end - motion.start)) * 2) / 2);
const JUMPS_HINT = 'Scrolls the page in Preview to that point of its motion, and marks it there.';
const JUMPS_REDUCED = 'Turn off Reduced motion in the zoom menu to step through it.';
const JUMPS_REDUCED_OS = 'Your computer asks for reduced motion, so the canvas holds it still.';
const JUMPS_STILL = 'Off until the change to its motion is saved.';

/**
 * Where the container is once the page has scrolled to a point of its motion, in words, as a phrase ("11 px below its
 * resting place"): said in the Inspector's readout and on the canvas's mark.
 */
export function sits(jump: Pick<ScrollMotionJump, 'progress' | 'rtl'>, motion: ScrollMotion): string {
  const left = 1 - (jump.progress ?? 0);
  switch (motion.preset) {
    case 'fade': {
      const shown = Math.round(100 * (1 - left));
      return shown >= 100 ? 'fully shown' : shown <= 0 ? 'transparent' : `${shown}% faded in`;
    }
    case 'scale': {
      const size = Math.round(100 * (1 - (1 - SCROLL_SCALE_FROM) * left));
      return size >= 100 ? 'at its full size' : `at ${size}% of its size`;
    }
    default: {
      const away = Math.round((motion.distance ?? 0) * left);
      if (away <= 0) return 'in its resting place';
      if (motion.preset === 'rise') return `${away} px below its resting place`;
      // Slide Left starts to the right of its place, Slide Right to its left, mirrored right to left.
      const right = (motion.preset === 'slide-left') !== !!jump.rtl;
      return `${away} px ${right ? 'right' : 'left'} of its resting place`;
    }
  }
}

/** What the page showed at the point of the motion the author jumped to, or nothing while it hasn't answered. */
function jumpSaid(jump: ScrollMotionJump, motion: ScrollMotion): string | null {
  const at = POINT_WORDS[jump.point];
  switch (jump.status) {
    case 'reached':
      return `At its ${at}, it is ${sits(jump, motion)}.`;
    case 'clamped':
      return `The page can’t scroll far enough to show its ${at}. As near as it gets, it is ${sits(jump, motion)}.`;
    case 'moved':
      return `The page didn’t stay at its ${at}. Where it settled, the container is ${sits(jump, motion)}.`;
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
 * Start, Midpoint and End of a saved scroll motion (#5056), each with the point of its entry it is at: each scrolls
 * the page in Preview, entering it with the container still selected, to that point of its motion, marks the
 * container there (canvas/MotionMark.tsx) and says what shows there. The point the page was left at is marked current.
 * Off, saying why, while the canvas shows reduced motion, and while an edit of the motion is on its way or held. Off
 * buttons keep the keyboard's focus.
 */
function MotionJumps({
  owner,
  nodeId,
  motion,
  span,
  still,
  jump
}: {
  owner: OwnerRef;
  nodeId: string;
  motion: ScrollMotion;
  /** The part of its entry shown, as a drag moves it: the points' percentages follow it. */
  span: { start: number; end: number };
  still: boolean;
  jump: ScrollMotionJump | null;
}) {
  const reduced = useCanvasReduced();
  // Reduced by the zoom menu's choice, which can be turned off there, or by the computer's own setting, which can't.
  const chosen = useStore((s) => s.previewReducedMotion);
  const reasonId = useId();
  const said = jump ? jumpSaid(jump, motion) : null;
  // Marked current only where the page reached it: a point it couldn't reach, or didn't stay at, isn't shown.
  const shownAt = jump && jump.status === 'reached' ? jump.point : null;
  const off = reduced || still;
  return (
    <Field
      label="Preview at"
      hint={<span id={reasonId}>{reduced ? (chosen ? JUMPS_REDUCED : JUMPS_REDUCED_OS) : still ? JUMPS_STILL : (said ?? JUMPS_HINT)}</span>}
    >
      <div className="insp-rise-jumps">
        {SCROLL_MOTION_POINTS.map((point) => (
          <button
            key={point}
            type="button"
            className={`btn btn-sm insp-jump${shownAt === point ? ' current' : ''}`}
            aria-disabled={off || undefined}
            // Off, each says why when it has the keyboard.
            aria-describedby={off ? reasonId : undefined}
            aria-current={shownAt === point || undefined}
            onClick={() => {
              if (!off) previewScrollMotion(owner, nodeId, point);
            }}
          >
            <span className="insp-jump-name">{POINT_LABELS[point]}</span>
            <span className="insp-jump-at">{pointAt(span, point)}%</span>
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

/**
 * One whole number of a scroll motion, typed with or without its unit, refused with a reason when it can't be saved.
 * With `slider`, a slider over its whole range sits beside the field, sent when a drag or a key held ends.
 */
function WholeField({
  label,
  unit,
  hint,
  value,
  readOnly,
  slider,
  stillId,
  check,
  onDraft,
  onCommit
}: {
  label: string;
  unit: 'px' | '%';
  hint?: string;
  value: number;
  /** While an edit of the motion is on its way or held: shown, never changed. */
  readOnly: boolean;
  slider?: { min: number; max: number; name: string };
  /** The element saying why it waits, while it does. */
  stillId?: string;
  /** Why a whole number can't be saved, or null. */
  check: (n: number) => string | null;
  /** false when the number can't be sent now; `settled` hears whether a slider's number was saved. */
  onCommit: (n: number, edit?: PendingEdit, settled?: (saved: boolean) => void) => unknown;
  /** The number as its slider is dragged, or null once it is let go of. */
  onDraft?: (n: number | null) => void;
}) {
  const [problem, setProblem] = useState<string | null>(null);
  // A number refused because the motion changed while it was typed: said until the author types again.
  const [changed, setChanged] = useState(false);
  const [dragged, setDragged] = useState<number | null>(null);
  const dragging = useRef<number | null>(null);
  useEffect(() => {
    dragging.current = null;
    setDragged(null);
    onDraft?.(null);
  }, [value]); // eslint-disable-line react-hooks/exhaustive-deps
  const shown = problem ?? (changed ? CHANGED : null);
  const read = (t: string) => readWhole(t, unit);
  const why = (t: string) => {
    const n = read(t);
    return n === null ? (unit === 'px' ? 'Use a whole number of pixels.' : 'Use a whole percentage from 0 to 100.') : check(n);
  };
  const id = `motion-${label.toLowerCase()}-${unit === 'px' ? 'px' : 'pc'}`;
  const input = (
    <DraftInput
      id={slider ? id : undefined}
      // Beside a slider the field is one of two controls, so it wires the note itself (Field's composite contract).
      aria-describedby={slider && (shown || hint) ? `${id}-note` : undefined}
      aria-invalid={slider && shown ? true : undefined}
      className="input sm"
      value={String(dragged ?? value)}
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
  );
  const error = shown ? (
    <>
      {shown} <span className="field-saved">Not saved.</span>
    </>
  ) : undefined;
  if (!slider)
    return (
      <Field label={`${label} (${unit})`} hint={hint} error={error}>
        {input}
      </Field>
    );
  const end = () => {
    const n = dragging.current;
    dragging.current = null;
    if (n === null) return;
    const letGo = () => {
      setDragged((d) => (d === n ? null : d));
      onDraft?.(null);
    };
    if (n === value || onCommit(n, undefined, (saved) => !saved && letGo()) === false) letGo();
  };
  return (
    <Field label={`${label} (${unit})`} hint={hint} error={error} controlId={id}>
      <div className="insp-motion-slide">
        <input
          type="range"
          className="insp-motion-range"
          min={slider.min}
          max={slider.max}
          step={1}
          value={dragged ?? value}
          style={{ '--at': dragged ?? value, '--min': slider.min, '--max': slider.max } as CSSProperties}
          // In the keyboard's reach while it waits, saying why (the field's note), and moving nothing.
          aria-disabled={readOnly || undefined}
          aria-describedby={[readOnly ? stillId : '', shown || hint ? `${id}-note` : ''].filter(Boolean).join(' ') || undefined}
          aria-label={`${slider.name}, as a slider`}
          aria-valuetext={`${dragged ?? value} ${unit === 'px' ? 'pixels' : 'percent'}`}
          onChange={(e) => {
            if (readOnly) return;
            dragging.current = Number(e.target.value);
            setDragged(dragging.current);
            onDraft?.(dragging.current);
          }}
          onPointerUp={end}
          onPointerCancel={end}
          onKeyUp={end}
          onBlur={end}
        />
        {input}
      </div>
    </Field>
  );
}
