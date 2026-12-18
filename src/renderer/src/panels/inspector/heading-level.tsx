import { useEffect, useId, useMemo, useRef, type ReactNode } from 'react';
import { CornerUpLeft, TriangleAlert } from 'lucide-react';
import { sameRef, type ComponentDefinition, type ElementRef, type OwnerRef, type ProjectState } from '@shared/types';
import {
  groupAdvice,
  groupItems,
  groupRule,
  headingWords,
  itemLevelFor,
  type LevelGroup,
  type OutlineRow,
  type PageOutline
} from '@shared/outline';
import { goToLevel, groupTargets, levelOrigin, outlineFor, showLevelScope, shownOutline } from '../../lib/level-scope';
import { useStore } from '../../store';
import { keepHint } from '../OutlinePanel';

/**
 * A section's Heading level that sets several headings at once (#6256), in the Inspector: on the section, what it
 * sets now; on one of the headings it sets, where its level comes from and the one step there.
 */

/** The section setting that chooses a placement's headings' levels together, with the outline it was read from. */
export function useLevelGroup(state: ProjectState, owner: OwnerRef, nodeId: string): { group: LevelGroup; outline: PageOutline } | null {
  const { kind, id } = owner;
  // A shared header's or footer's section is read in the page or layout open with it.
  const at = useStore((s) => (kind === 'shell' ? JSON.stringify(shownOutline(s)) : ''));
  return useMemo(() => {
    const outline = outlineFor(state, { kind, id } as OwnerRef, at ? JSON.parse(at) : null);
    if (!outline) return null;
    const group = Object.values(outline.groups).find((g) => g.owner.kind === kind && g.owner.id === id && g.nodeId === nodeId);
    return group ? { group, outline } : null;
  }, [state, kind, id, nodeId, at]);
}

/** "3 card titles", "Card title": a group's items, counted, for a row that names them. */
function itemsLabel(g: LevelGroup): string {
  const n = g.items.length;
  const noun = n === 1 ? g.noun : g.noun.endsWith('s') ? g.noun : `${g.noun}s`;
  return n === 1 ? noun.charAt(0).toUpperCase() + noun.slice(1) : `${n} ${noun}`;
}

/** "stays" for one item, "stay" for several. */
const verb = (g: LevelGroup, one: string, many: string) => (g.items.length === 1 ? one : many);

/**
 * A second Heading 1 among a group's headings that is the page's only one at another screen size: its level stays
 * (a lower one would leave that size with none), so the setting is no place to fix it. The heading, or null.
 */
export function keptTitle(g: LevelGroup, outline: PageOutline): OutlineRow | null {
  const keys = [...(g.own ? [g.own] : []), ...g.items];
  return outline.rows.find((r) => keys.includes(r.key) && r.extraTitle && r.onlyTitleAt) ?? null;
}
/** Why such a heading keeps its level, in the outline's own words for it. */
const keptNote = (r: OutlineRow) => `“${headingWords(r.heading)}”: ${keepHint(r, r.onlyTitleAt ?? [])}`;

/**
 * The property holding a section's own heading's words, where it can be known: the part its heading shows in, once it
 * has words; before then, a code section's heading part showing a text property of that name. Null otherwise.
 */
export function headingTextProp(def: ComponentDefinition, g: LevelGroup, outline: PageOutline): string | null {
  if (def.kind !== 'code') return null;
  const text = (k: string | undefined): k is string =>
    !!k && def.properties[k]?.type === 'string' && Object.hasOwn(def.parts, k) && !def.parts[k].list;
  const own = g.own ? outline.rows.find((r) => r.key === g.own) : undefined;
  if (own) return text(own.heading.partId) ? own.heading.partId : null;
  return text('heading') ? 'heading' : null;
}

/**
 * Whether words given to a group's empty heading would be a second Heading 1: its setting is Heading 1, and the page
 * has its main heading already.
 */
export function secondTitleAhead(g: LevelGroup, outline: PageOutline): boolean {
  return !g.own && g.level === 1 && (outline.review.titles.length > 0 || !!outline.review.titled);
}

/**
 * Under a section's heading field while its Heading level is Heading 1 and the page has its main heading: empty, what
 * to choose once it has words; with words, the second Heading 1 they make, and the step to the setting.
 */
export function HeadingTextNote({ live, toLevel }: { live: boolean; toLevel: () => void }) {
  return live ? (
    <Warning>
      This heading is a second Heading 1.{' '}
      <button type="button" className="link-btn" onClick={toLevel}>
        Choose Heading 2 in Heading level
      </button>
    </Warning>
  ) : (
    <div className="level-reach-next">
      Words here would give the page a second Heading 1. When you add them, choose Heading 2 in Heading level below.
    </div>
  );
}

/** A warning line under a field, in the warning colour with its glyph, as the outline marks a flagged heading. */
function Warning({ children }: { children: ReactNode }) {
  return (
    <div className="level-warn">
      <TriangleAlert aria-hidden="true" />
      <span>{children}</span>
    </div>
  );
}

/**
 * What to choose at a group's setting while one of its headings is flagged, said where it is chosen: the same advice
 * the outline gives, from the same reading.
 */
function adviceFor(g: LevelGroup, outline: PageOutline): string | null {
  const advice = groupAdvice(outline, g);
  if (!advice) return null;
  if (advice.level === g.level) return null;
  const them = groupItems(g);
  // Said under a field that shows its own level, so the warning names the heading it is about.
  if (advice.row.key === g.own) {
    const what = advice.row.extraTitle ? 'Its heading is a second Heading 1' : `Its heading skips Heading ${advice.row.skip?.suggest ?? 2}`;
    return `${what}. Choose Heading ${advice.level} here to make it Heading ${advice.level} and ${them} Heading ${advice.items}.`;
  }
  const noun = g.items.length === 1 ? `Its ${g.noun}` : `Its ${g.noun.endsWith('s') ? g.noun : `${g.noun}s`}`;
  return `${noun} ${verb(g, 'skips', 'skip')} Heading ${advice.row.skip?.suggest ?? 2}. Choose Heading ${advice.level} here to make ${them} Heading ${advice.items}.`;
}

/**
 * Under a section's Heading level: the headings it sets and the level each takes now, its own heading first, and what
 * an empty heading means for them. Where one of them is flagged, what to choose here; where the Inspector came here
 * from one of them, the way back to it.
 */
export function LevelReach({
  state,
  group: g,
  outline,
  addHeading
}: {
  state: ProjectState;
  group: LevelGroup;
  outline: PageOutline;
  /** Focus the section's empty heading field, where giving it words is the other fix for a skip. */
  addHeading?: () => void;
}) {
  const selection = useStore((s) => s.selection);
  const own = g.own ? outline.rows.find((r) => r.key === g.own) : undefined;
  // The way back, while the heading it goes back to is still one of these (a card deleted since takes it away).
  const origin = levelOrigin(g, selection);
  const back = origin && groupTargets(state, outline, g).some((t) => sameRef(t, origin.ref)) ? origin : null;
  const advice = adviceFor(g, outline);
  const kept = keptTitle(g, outline);
  const labelId = useId();
  const skip = groupAdvice(outline, g)?.row.skip;
  // A section with no heading whose items skip the level its own heading would hold: a heading at the level chosen
  // here fills the gap too, with its items staying where they are.
  const fill = !own && !!advice && !!skip && (skip.suggest ?? 2) === g.level;
  // A section whose heading is empty at Heading 1 has no title to clash with yet: one typed in would be another, so
  // what to choose then is said with it, as the next step rather than a fault now.
  const another = secondTitleAhead(g, outline);
  return (
    <div className="level-reach">
      {advice && <Warning>{advice}</Warning>}
      {fill && (
        <div className="level-reach-or">
          Or{' '}
          {addHeading ? (
            <button type="button" className="link-btn" onClick={addHeading}>
              add a heading to {g.name}
            </button>
          ) : (
            `add a heading to ${g.name}`
          )}
          : at Heading {g.level} it fills the gap, and {groupItems(g)} {verb(g, 'stays', 'stay')} Heading {itemLevelFor(g.level)}.
        </div>
      )}
      {kept && <div className="level-reach-or">{keptNote(kept)}</div>}
      <div className="level-reach-label" id={labelId}>
        Headings it sets
      </div>
      <div className="level-reach-rows" role="list" aria-labelledby={labelId}>
        <div className="level-reach-row" role="listitem">
          <span className="level-reach-name">{own ? `“${headingWords(own.heading)}”` : 'Its heading'}</span>
          <span className="sr-only">, </span>
          <span className={own ? 'level-reach-level' : 'level-reach-level none'}>{own ? `Heading ${g.level}` : 'No words yet'}</span>
        </div>
        <div className="level-reach-row" role="listitem">
          <span className="level-reach-name">{itemsLabel(g)}</span>
          <span className="sr-only">, </span>
          <span className="level-reach-level">Heading {itemLevelFor(g.level)}</span>
        </div>
      </div>
      <div>
        {groupRule(g)} {verb(g, 'Its', 'Their')} look stays the same.
      </div>
      {another && (
        <div className="level-reach-next">
          Keep Heading 1 while {g.name} has no heading. If you add one, choose Heading 2 here too, so the page keeps one main heading, and{' '}
          {groupItems(g)} {verb(g, 'becomes', 'become')} Heading 3.
        </div>
      )}
      {back && (
        <button type="button" className="link-btn level-reach-back" onClick={back.back}>
          <CornerUpLeft aria-hidden="true" /> Back to “{back.words}”
        </button>
      )}
    </div>
  );
}

/**
 * A field that marks the headings its setting reaches on the page while it is pointed at or has focus. `source` names
 * it apart from other views showing a reach.
 */
export function LevelReachField({
  source,
  state,
  group: g,
  outline,
  children
}: {
  source: string;
  state: ProjectState;
  group: LevelGroup;
  outline: PageOutline;
  children: ReactNode;
}) {
  const refs = useMemo(() => groupTargets(state, outline, g), [state, outline, g]);
  const off = useRef<(() => void) | null>(null);
  const over = useRef(false);
  const focus = useRef(false);
  const sync = () => {
    off.current?.();
    off.current = over.current || focus.current ? showLevelScope(source, refs) : null;
  };
  // A change to what it reaches while shown (an edit, Undo) shows the new headings.
  useEffect(() => {
    if (off.current) sync();
  }, [refs]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(
    () => () => {
      off.current?.();
      off.current = null;
    },
    []
  );
  return (
    <div
      className="level-reach-field"
      onPointerEnter={() => {
        over.current = true;
        sync();
      }}
      onPointerLeave={() => {
        over.current = false;
        sync();
      }}
      onFocus={() => {
        focus.current = true;
        sync();
      }}
      onBlur={(e) => {
        if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
        focus.current = false;
        sync();
      }}
    >
      {children}
    </div>
  );
}

/** Which headings share a grouped heading's level setting, said from the heading: the others, by name where they have one. */
function fromHint(g: LevelGroup, isOwn: boolean, ownWords: string | null): string {
  const n = g.items.length;
  const plural = g.noun.endsWith('s') ? g.noun : `${g.noun}s`;
  // At Heading 6 the items can go no lower, so they share the setting's level rather than sitting one below it.
  const cap = g.level >= 6 ? ` Heading 6 is the lowest level, so ${n === 1 && !ownWords && !isOwn ? 'it uses' : 'they all use'} it.` : '';
  if (isOwn)
    return `${groupItems(g).charAt(0).toUpperCase() + groupItems(g).slice(1)} ${verb(g, 'shares', 'share')} this setting${cap ? '.' + cap : ', one level below this heading.'}`;
  const others = n - 1;
  const rest = others === 0 ? '' : others === 1 ? `the other ${g.noun}` : `the other ${others} ${plural}`;
  const with_ = [ownWords ? `“${ownWords}”` : '', rest].filter(Boolean).join(' and ');
  const none = ownWords ? '' : `${g.name} has no heading of its own.`;
  return [with_ ? `It shares this setting with ${with_}.` : '', none, cap.trim()].filter(Boolean).join(' ');
}

/**
 * On a heading a section's Heading level sets (its own heading, or a card's title): its level, where it comes from,
 * what else moves with it, and the one step to that setting, which offers the way back here. Nothing here changes the
 * level: the section's field does.
 */
export function HeadingFromSection({
  state,
  group: g,
  outline,
  row,
  selection,
  words
}: {
  state: ProjectState;
  group: LevelGroup;
  outline: PageOutline;
  row: OutlineRow;
  selection: ElementRef;
  words: string;
}) {
  const own = g.own ? outline.rows.find((r) => r.key === g.own) : undefined;
  const isOwn = row.key === g.own;
  const flag = row.extraTitle ? 'A second Heading 1.' : row.skip ? `Skips Heading ${row.skip.suggest ?? 2}.` : null;
  const advice = flag ? groupAdvice(outline, g) : null;
  return (
    <LevelReachField source="part" state={state} group={g} outline={outline}>
      <div className="level-from">
        <div className="level-from-level">Heading {row.heading.level}</div>
        {flag && (
          <Warning>
            {flag}
            {advice && advice.level !== g.level
              ? advice.row.key === g.own
                ? ` Choose Heading ${advice.level} in ${g.name} to make its heading Heading ${advice.level} and ${groupItems(g)} Heading ${advice.items}.`
                : ` Choose Heading ${advice.level} in ${g.name} to make ${groupItems(g)} Heading ${advice.items}.`
              : ''}
          </Warning>
        )}
        {row.extraTitle && row.onlyTitleAt && <div className="field-hint">{keptNote(row)}</div>}
        <div className="field-hint">{fromHint(g, isOwn, own ? headingWords(own.heading) : null)}</div>
        <button
          type="button"
          className="btn btn-sm insp-inline-btn"
          onClick={() =>
            goToLevel(g, {
              ref: selection,
              words,
              // Back returns here, to this step, once the heading's Inspector is drawn again.
              restore: () => {
                requestAnimationFrame(() => document.querySelector<HTMLElement>('.level-from .btn')?.focus());
                return true;
              }
            })
          }
        >
          {row.extraTitle && row.onlyTitleAt ? 'View' : 'Change'} in {g.name}
        </button>
      </div>
    </LevelReachField>
  );
}
