import { useRef } from 'react';
import type {
  AppearDelay,
  AppearFrom,
  ElementNode,
  EntranceEffect,
  ImageNode,
  InstanceNode,
  OwnerRef,
  ProjectState,
  RepeatNode,
  RevealEdge,
  TextNode
} from '@shared/types';
import {
  APPEAR_DELAYS,
  APPEAR_FROMS,
  APPEAR_PRESETS,
  REVEAL_EDGES,
  TEXT_APPEAR_PRESETS,
  isAppearDelay,
  isAppearFrom,
  isAppearPreset,
  isImageAppearPreset,
  isTextAppearPreset,
  revealParts,
  revealPreset
} from '@shared/types';
import { designModifiers, entranceCapable, entranceModifiers } from '@engine/tree';
import { inheritedEntrance, resolveEntrance, type EntranceResolution, type EntranceSource } from '@engine/entrance';
import { wordsCapable } from '@engine/schema';
import { treeFor } from '@shared/model';
import { activeScrollMotion } from '@shared/scroll-motion';
import { fieldKey } from '@shared/held';
import { applyOps, getState, useStore } from '../store';
import { Field, SwitchRow } from '../components/ui';
import { Disclosure } from '../components/Disclosure';
import { Tooltip } from '../components/Tooltip';
import { forLabel, refTo } from '../lib/edit-label';
import { replayEntrance } from '../lib/entrance-replay';

/** `what` was done to the entrance of `nodeId`, named for History from the project as it is now. */
function named(what: string, owner: OwnerRef, nodeId: string): string {
  const st = getState().snapshot?.state;
  return st ? forLabel(st, what, refTo(owner, nodeId)) : what;
}

/** Whether an edit of the rise of `nodeId` is held for the author to save or put aside (an edit made while the AI ran). */
export function useRiseHeld(owner: OwnerRef, nodeId: string): boolean {
  const key =
    owner.kind === 'page' || owner.kind === 'component'
      ? fieldKey([{ type: 'node.setScrollMotion', owner: { kind: owner.kind, id: owner.id }, nodeId, motion: null }])
      : '';
  return useStore((s) => !!key && s.heldEdits.some((h) => h.key === key && h.workspace === s.snapshot?.workspaceKey));
}

/** Each entrance as the editor names it. */
export const APPEAR_LABELS: Record<EntranceEffect, string> = {
  fade: 'Fade',
  lift: 'Lift',
  'scale-subtle': 'Subtle scale',
  words: 'Words',
  lines: 'Lines'
};

/** Each edge a reveal can uncover a picture from, as the Inspector names it. */
export const REVEAL_EDGE_LABELS: Record<RevealEdge, string> = { bottom: 'Bottom', top: 'Top', left: 'Left', right: 'Right' };

/** An image's entrance in words ("Settle in", "Reveal from the left, settling in"), or nothing. */
export function imageAppearLabel(preset: unknown): string | undefined {
  if (!isImageAppearPreset(preset)) return undefined;
  const reveal = revealParts(preset);
  if (!reveal) return 'Settle in';
  return `Reveal${reveal.edge === 'bottom' ? '' : ` from the ${reveal.edge}`}${reveal.settle ? ', settling in' : ''}`;
}

/** Where an entrance comes from, in words. */
export const ENTRANCE_SOURCE_WORDS: Record<EntranceSource, string> = {
  node: 'set here',
  off: 'turned off here',
  design: 'from the design',
  site: 'from Site styles'
};

/** An entrance and its source ("Lift, from Site styles"); "None" when nothing chooses one. */
export function entranceWords({ preset, source }: EntranceResolution): string {
  const what = preset ? APPEAR_LABELS[preset] : 'None';
  return source ? `${what}, ${ENTRANCE_SOURCE_WORDS[source]}` : what;
}

/**
 * The entrance a node gets, for a section's summary line, or nothing when nothing chooses one. An image's and a
 * heading's are only ever their own.
 */
export function appearSummary(
  state: ProjectState,
  owner: OwnerRef,
  node: ElementNode | InstanceNode | ImageNode | TextNode
): string | undefined {
  if (node.kind === 'image') return imageAppearLabel(node.appear);
  if (node.kind === 'text') return isTextAppearPreset(node.appear) ? APPEAR_LABELS[node.appear] : undefined;
  const entrance = resolveEntrance(state, owner, node.id);
  return entrance.source ? entranceWords(entrance) : undefined;
}

/** Which way a lift travels, as the Inspector names it. */
export const APPEAR_FROM_LABELS: Record<AppearFrom, string> = { below: 'From below', above: 'From above' };

/** How long an entrance waits, as the Inspector names it. */
export const APPEAR_DELAY_LABELS: Record<AppearDelay, string> = { 0: 'No delay', 1: '1 step', 2: '2 steps', 3: '3 steps' };

const FROM_HINT =
  'Only a lift travels: from below it rises into place, from above it comes down into it, for content that sits low on the screen.';
const DELAY_HINT =
  'Waits this many short steps before it starts, so the parts of a section can come in one after another. In a staggered list it adds to the item’s own step.';

/**
 * An entrance's advanced options: which way a lift travels, and how many steps the entrance waits. Shown while there is
 * an entrance to change (a direction only for a lift), and while one is set, so it can be cleared. A placement follows
 * its design's choice for its root until it makes its own; anything else starts from below, with no wait.
 */
function EntranceOptions({
  state,
  owner,
  node,
  preset
}: {
  state: ProjectState;
  owner: OwnerRef;
  node: ElementNode | InstanceNode | TextNode | ImageNode;
  preset: string | undefined;
}) {
  const placed = node.kind === 'instance';
  const def = placed ? state.components[node.definitionId] : undefined;
  // Body text (a heading changed to a paragraph) keeps only what it can clear.
  const takes = placed
    ? entranceModifiers(state, def)
    : {
        from: node.kind === 'element',
        delay: node.kind !== 'text' || wordsCapable(owner.kind === 'component' ? state.components[owner.id] : undefined, node)
      };
  const design = placed ? designModifiers(state, def) : {};
  const from = (node.kind === 'element' || node.kind === 'instance') && isAppearFrom(node.appearFrom) ? node.appearFrom : undefined;
  const delay = isAppearDelay(node.appearDelay) ? node.appearDelay : undefined;
  const showFrom = (takes.from && preset === 'lift') || from !== undefined;
  const showDelay = (takes.delay && !!preset) || delay !== undefined;
  if (!showFrom && !showDelay) return null;
  const set = (field: 'appearFrom' | 'appearDelay', value: string) => {
    const v = value === '' ? null : field === 'appearDelay' ? Number(value) : value;
    void applyOps(
      [{ type: 'node.setContent', owner, nodeId: node.id, field, value: v }],
      named(field === 'appearFrom' ? 'Set entrance direction' : 'Set entrance delay', owner, node.id)
    );
  };
  const shownFrom = from ?? design.from ?? 'below';
  const shownDelay = delay ?? design.delay ?? 0;
  const said = [showFrom ? APPEAR_FROM_LABELS[shownFrom] : '', showDelay && shownDelay ? `waits ${APPEAR_DELAY_LABELS[shownDelay]}` : '']
    .filter(Boolean)
    .join(', ');
  return (
    <Disclosure
      className="insp-entrance-more"
      testId="entrance-options"
      summary={
        <>
          <span>Advanced options</span>
          {said && <span className="insp-link-more-state">{said}</span>}
        </>
      }
    >
      {showFrom && (
        <Field label="Direction" hint={FROM_HINT}>
          <select
            className="select"
            value={placed ? (from ?? '') : from === 'above' ? 'above' : ''}
            onChange={(e) => set('appearFrom', e.target.value)}
          >
            {placed ? (
              <option value="">Follow ({APPEAR_FROM_LABELS[design.from ?? 'below']})</option>
            ) : (
              <option value="">{APPEAR_FROM_LABELS.below}</option>
            )}
            {APPEAR_FROMS.filter((f) => placed || f !== 'below').map((f) => (
              <option key={f} value={f} disabled={!takes.from}>
                {APPEAR_FROM_LABELS[f]}
              </option>
            ))}
          </select>
        </Field>
      )}
      {showDelay && (
        <Field label="Delay" hint={DELAY_HINT}>
          <select
            className="select"
            value={placed ? (delay === undefined ? '' : String(delay)) : delay ? String(delay) : ''}
            onChange={(e) => set('appearDelay', e.target.value)}
          >
            {placed ? (
              <option value="">Follow ({APPEAR_DELAY_LABELS[design.delay ?? 0]})</option>
            ) : (
              <option value="">{APPEAR_DELAY_LABELS[0]}</option>
            )}
            {APPEAR_DELAYS.filter((d) => placed || d !== 0).map((d) => (
              <option key={d} value={String(d)} disabled={!takes.delay}>
                {APPEAR_DELAY_LABELS[d]}
              </option>
            ))}
          </select>
        </Field>
      )}
    </Disclosure>
  );
}

const HINT =
  'Plays the first time it scrolls into view. Without JavaScript, in print and for visitors who ask for reduced motion, it simply shows.';
const WORDS_HINT =
  'Words: its words rise in one after another the first time it scrolls into view. Lines: its lines rise one after another, each out of its own line. A heading whose lines can’t be set apart without changing how it wraps brings its words in instead, and one that can’t be split at all fades in whole. Without JavaScript, in print and for visitors who ask for reduced motion, it simply shows.';

const SCROLL_HINT =
  'This container moves with the scroll. A container enters once or moves with the scroll, not both: remove its scroll motion to give it an entrance.';
const BOTH_HINT =
  'This container also keeps a scroll motion, which doesn’t play while it has an entrance. A container enters once or moves with the scroll, not both: remove its scroll motion to keep the entrance, or clear the entrance to let it play.';

/** Why Replay is off while the canvas shows reduced motion. */
export const REPLAY_REDUCED = 'Replay is off while the canvas shows reduced motion.';

/** Whether the canvas shows reduced motion: the author's Reduced motion preview (#3491), or what its page last said. */
export const useCanvasReduced = () => useStore((s) => s.previewReducedMotion || s.canvasReducedMotion);

/** The section's or container's entrance Replay can play, as the Inspector resolves it, or none. */
function replayable(state: ProjectState | undefined, owner: OwnerRef, nodeId: string): EntranceResolution | undefined {
  const resolved = state ? resolveEntrance(state, owner, nodeId) : undefined;
  return resolved && isAppearPreset(resolved.preset) ? resolved : undefined;
}

/**
 * Plays the entrance `node` gets once in the canvas, where it is (#3500): its own, its design's or the site's motion
 * style's, as the Inspector resolves it. Nothing to show for a node with none; off, and saying why, while the canvas
 * shows reduced motion.
 */
function ReplayButton({ owner, node }: { owner: OwnerRef; node: ElementNode | InstanceNode }) {
  const state = useStore((s) => s.snapshot?.state);
  const reduced = useCanvasReduced();
  const resolved = replayable(state, owner, node.id);
  if (!resolved || !isAppearPreset(resolved.preset)) return null;
  const { preset, source } = resolved;
  return (
    <Tooltip state={reduced ? REPLAY_REDUCED : `Plays the ${APPEAR_LABELS[preset].toLowerCase()} entrance once in the canvas`}>
      <button
        type="button"
        className="link-btn"
        disabled={reduced}
        // The page plays the entrance it gives the element. The editor names one the page may not have: the site's motion
        // style's (#3497), and in Component Studio, which shows the design alone with no placement to turn it off, the
        // design's own (a design nothing places yet has no entrance on its page).
        onClick={() => replayEntrance(source === 'site' || getState().definitionMode?.studio ? preset : undefined)}
      >
        Replay
      </button>
    </Tooltip>
  );
}

/**
 * How a section, container or heading enters when it first scrolls into view. A section or container can follow what
 * it inherits (its design's entrance, else the site's motion style; engine/entrance.ts), turn the entrance off, or
 * choose one; a plain-text heading reveals its words or its lines, or simply shows.
 */
export function EntranceField({
  state,
  owner,
  node
}: {
  state: ProjectState;
  owner: OwnerRef;
  node: ElementNode | InstanceNode | TextNode;
}) {
  const set = (value: string) =>
    void applyOps(
      [{ type: 'node.setContent', owner, nodeId: node.id, field: 'appear', value: value || null }],
      named(
        value === 'none'
          ? 'Turn entrance off'
          : value
            ? 'Set entrance'
            : node.kind === 'text'
              ? 'Clear entrance'
              : 'Follow inherited entrance',
        owner,
        node.id
      )
    );
  const reduced = useCanvasReduced();
  // An edit of its rise held for the author: removing the rise waits for that to be saved or put aside.
  const riseHeld = useRiseHeld(owner, node.id);
  if (node.kind === 'text') {
    return (
      <>
        <Field label="Entrance" hint={WORDS_HINT}>
          <select className="select" value={isTextAppearPreset(node.appear) ? node.appear : ''} onChange={(e) => set(e.target.value)}>
            <option value="">None</option>
            {TEXT_APPEAR_PRESETS.map((p) => (
              <option key={p} value={p}>
                {APPEAR_LABELS[p]}
              </option>
            ))}
          </select>
        </Field>
        <EntranceOptions state={state} owner={owner} node={node} preset={isTextAppearPreset(node.appear) ? node.appear : undefined} />
      </>
    );
  }
  // A value the editor does not know (a hand-edited file) is no choice, as it is to the site.
  const value = isAppearPreset(node.appear) || node.appear === 'none' ? node.appear : '';
  const inherited = inheritedEntrance(state, owner, node.id);
  // A choice left from before the component changed: it can only be cleared (the engine refuses any other).
  const leftover = node.kind === 'instance' && !entranceCapable(state, state.components[node.definitionId]);
  const resolved = resolveEntrance(state, owner, node.id);
  const playable = !!replayable(state, owner, node.id);
  // A container that keeps a rise (#5051, #5379) takes no entrance until its scroll motion is removed, even one edited by
  // hand to have both, where the entrance plays: the engine refuses any other entrance while the rise is there.
  const tree = node.kind === 'element' ? treeFor(state, owner) : undefined;
  const rising = !!tree && !!activeScrollMotion(owner.kind, tree, node, false);
  return (
    <>
      <Field
        label="Entrance"
        hint={
          <>
            {entranceWords(resolved)}
            <span className="field-hint-note">
              {rising ? (isAppearPreset(node.appear) ? BOTH_HINT : SCROLL_HINT) : playable && reduced ? `${HINT} ${REPLAY_REDUCED}` : HINT}
            </span>
          </>
        }
        action={
          rising ? (
            <button
              type="button"
              className="link-btn"
              disabled={riseHeld}
              onClick={() =>
                void applyOps(
                  [
                    {
                      type: 'node.setScrollMotion',
                      owner: owner as { kind: 'page' | 'component'; id: string },
                      nodeId: node.id,
                      motion: null
                    }
                  ],
                  named('Remove scroll motion', owner, node.id),
                  undefined,
                  // Planned on the project as shown: a rise changed elsewhere meanwhile refuses it rather than being removed.
                  getState().snapshot?.revision
                )
              }
            >
              Remove scroll motion
            </button>
          ) : (
            <ReplayButton owner={owner} node={node} />
          )
        }
      >
        <select className="select" value={value} onChange={(e) => set(e.target.value)}>
          <option value="">Follow ({inherited.source ? entranceWords(inherited) : 'no entrance'})</option>
          <option value="none" disabled={leftover}>
            None
          </option>
          {APPEAR_PRESETS.map((p) => (
            <option key={p} value={p} disabled={leftover || rising}>
              {APPEAR_LABELS[p]}
            </option>
          ))}
        </select>
      </Field>
      {/* The site's motion style doesn't play on page sections yet (#3497): nothing to time until it does. */}
      <EntranceOptions state={state} owner={owner} node={node} preset={resolved.source === 'site' ? undefined : resolved.preset} />
    </>
  );
}

const IMAGE_HINTS = {
  none: 'Plays the first time it scrolls into view; an image already on screen shows at once. Without JavaScript, in print and for visitors who ask for reduced motion, it simply shows.',
  settle:
    'Fades in while it eases to its size inside its frame, the first time it scrolls into view; an image already on screen shows at once. Without JavaScript, in print and for visitors who ask for reduced motion, it simply shows.',
  reveal:
    'Uncovers from one edge inside its frame, which never moves, the first time it scrolls into view; an image already on screen shows at once. Without JavaScript, in print and for visitors who ask for reduced motion, it simply shows.'
};

/**
 * How an image enters when it first scrolls into view: it settles in, reveals (from an edge, settling in as it
 * uncovers or not), or simply shows. Each choice is one value, written in one edit. Its advanced options set how
 * long it waits.
 */
export function ImageEntranceField({ state, owner, node }: { state: ProjectState; owner: OwnerRef; node: ImageNode }) {
  // The value last sent and not yet landed: a second change made before the first lands (an edge, then Settle in)
  // builds on it rather than on what the Inspector last drew, so neither undoes the other.
  const sent = useRef<{ value: string; seq: number } | undefined>(undefined);
  const set = (value: string, what: string) => {
    const mine = { value, seq: (sent.current?.seq ?? 0) + 1 };
    sent.current = mine;
    void applyOps(
      [{ type: 'node.setContent', owner, nodeId: node.id, field: 'appear', value: value || null }],
      named(what, owner, node.id)
    ).finally(() => {
      if (sent.current === mine) sent.current = undefined;
    });
  };
  const preset = isImageAppearPreset(node.appear) ? node.appear : undefined;
  const reveal = revealParts(preset);
  const latest = () => revealParts(sent.current ? sent.current.value : preset) ?? reveal ?? { edge: 'bottom' as RevealEdge, settle: false };
  const kind = reveal ? 'reveal' : preset ? 'settle' : 'none';
  const choose = (next: string) =>
    set(
      next === 'reveal' ? revealPreset('bottom', false) : next === 'settle' ? 'settle' : '',
      next === 'none' ? 'Clear entrance' : 'Set entrance'
    );
  return (
    <>
      <Field label="Entrance" hint={IMAGE_HINTS[kind]}>
        <select className="select" value={kind} onChange={(e) => choose(e.target.value)}>
          <option value="none">None</option>
          <option value="settle">Settle in</option>
          <option value="reveal">Reveal</option>
        </select>
      </Field>
      {reveal && (
        <>
          <Field label="Reveal from">
            <select
              className="select"
              value={reveal.edge}
              onChange={(e) => set(revealPreset(e.target.value as RevealEdge, latest().settle), 'Set entrance')}
            >
              {REVEAL_EDGES.map((edge) => (
                <option key={edge} value={edge}>
                  {REVEAL_EDGE_LABELS[edge]}
                </option>
              ))}
            </select>
          </Field>
          <SwitchRow
            checked={reveal.settle}
            label="Settle in as it uncovers"
            hint="Eases the picture from slightly larger to its size while the edge moves."
            onChange={(v) => set(revealPreset(latest().edge, v), 'Set entrance')}
          />
        </>
      )}
      <EntranceOptions state={state} owner={owner} node={node} preset={preset} />
    </>
  );
}

/** For a list in a component's design: whether items that come into view together enter one after another. */
export function StaggerSwitch({ owner, node }: { owner: OwnerRef; node: RepeatNode }) {
  return (
    <SwitchRow
      checked={node.appearStagger === true}
      label="Stagger item entrances"
      hint="Items that come into view together start their entrances one after another. Give the item an entrance for this to show."
      onChange={(v) =>
        void applyOps(
          [{ type: 'node.setContent', owner, nodeId: node.id, field: 'appearStagger', value: v }],
          named(v ? 'Stagger entrances' : 'Stop staggering entrances', owner, node.id)
        )
      }
    />
  );
}
