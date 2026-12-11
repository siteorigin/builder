import './StylePaste.css';
import { Fragment, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  ChevronRight,
  CircleCheck,
  ClipboardPaste,
  Eraser,
  Info,
  LayoutGrid,
  Paintbrush,
  Palette,
  SquareMousePointer,
  X
} from 'lucide-react';
import type { ProjectSnapshot } from '@shared/api';
import type { ElementRef, StyleValue, TokenDef } from '@shared/types';
import { STYLE_PROP_MAP, cssRivals } from '@shared/styles';
import {
  RESPONSIVE_SCOPES,
  SCOPE_LABELS,
  SCREEN_SIZES,
  responsiveScopesAt,
  scopeAppliesAt,
  type ResponsiveScope
} from '@shared/responsive-scopes';
import { effectiveTokens } from '@engine/effective-tokens';
import { ChoiceField, Modal, type MenuItem } from '../components/ui';
import { Tooltip } from '../components/Tooltip';
import { ColorChip } from '../components/ColorPick';
import { BlockedNote, useProjectBlock } from '../components/BlockedNote';
import { commitOps, dismissToast, getState, setState, toast, undoAction, useStore, type State } from '../store';
import {
  STATE_LABELS,
  captureStyle,
  changeLabel,
  changeSize,
  pasteRowKey,
  planStylePaste,
  PLACEMENT_PROPS,
  styleSelection,
  type PastePlan,
  type PasteRow,
  type PasteScope,
  type RepeatReach
} from '../lib/style-copy';
import { chosenReach } from '../lib/item-reach';
import { CONTAINER_SCOPES, isContainerScope, styleScopeKey, type StyleState } from '@shared/types';
import { allSizesReach } from '../lib/style-source';
import { isRemoteOpening } from '@shared/remote-snapshot';
import { contentMode } from '../lib/content-mode';
import { treeFor } from '@shared/model';
import { findParent } from '@engine/tree';
import { LIVE_BATCH_MAX_OPERATIONS } from '@shared/live/capabilities';
import { describeStyleValue, isStyleLink, styleLabel, styleSwatch } from './StyleControls';

/** Copy style: take the style changes the selection carries now (one card's own, when Apply to is "This card"). */
export function copyStyle(ref: ElementRef) {
  const snap = getState().snapshot;
  const copy = snap ? captureStyle(snap.state, ref, chosenReach) : null;
  if (!snap || !copy) return;
  if (!copy.sets.length) return toast(`${copy.label} has no style changes of its own to copy.`, 'info');
  setState({ styleCopy: { ...copy, opening: snap.workspaceKey } });
  // A section's copy carries its parts' styles too, and says so.
  const parts = copy.sets.filter((s) => s.part && s.part !== 'root').map((s) => s.label.toLowerCase());
  const what = parts.length ? `${copy.label} and its ${listJoin(parts)}` : copy.label;
  toast(`Copied the style of ${what}. Select another section, part or element and choose Paste style.`, 'info');
}

/** The narrower sizes whose rules reach a size: Desktop's, at Wide. */
const narrowerReaching = (size: ResponsiveScope) =>
  size === 'base' || isContainerScope(size) ? [] : responsiveScopesAt(size).filter((s) => s !== 'base' && s !== size);

const listJoin = (items: string[]) =>
  items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;

function itemsFor(
  ref: ElementRef,
  snap: ProjectSnapshot | null,
  stored: State['styleCopy'],
  editingDesign: boolean,
  copyOnly = false
): MenuItem[] {
  // Edit everywhere styles a component's design, for every placement: a paste there would be a different edit.
  // Content mode (#2403) protects the design, styles included: nothing to copy or paste there.
  if (!snap || editingDesign || contentMode(snap) || !styleSelection(snap.state, ref)) return [];
  const copyItem: MenuItem = { label: 'Copy style', icon: <Paintbrush />, onSelect: () => copyStyle(ref) };
  return copyOnly ? [copyItem] : [copyItem, pasteItem([ref], snap, stored)];
}

/** Paste style onto `refs`, reviewed together and applied as one edit; `label` names several ("3 sections"). */
function pasteItem(
  refs: ElementRef[],
  snap: ProjectSnapshot,
  stored: State['styleCopy'],
  label?: string,
  guard: (open: () => void) => () => void = (open) => open
): MenuItem {
  const copy = stored?.opening === snap.workspaceKey ? stored : null;
  return {
    label: 'Paste style…',
    icon: <ClipboardPaste />,
    // Unavailable, it says why: the project is read-only, or nothing is copied yet.
    hint: snap.readOnly ? 'Read-only' : copy ? `From ${copy.label}` : 'Copy a style first',
    disabled: !copy || !!snap.readOnly,
    onSelect: guard(() => setState({ modal: { kind: 'paste-style', refs, ...(label ? { label } : {}), opening: snap.workspaceKey } }))
  };
}

/** Copy style and Paste style for a selection, for a menu opened now (Layers, the canvas). None for what takes no style here. */
export function styleCopyItems(ref: ElementRef): MenuItem[] {
  const s = getState();
  return itemsFor(ref, s.snapshot, s.styleCopy, !!s.definitionMode);
}

/**
 * The same items for an inspector's actions menu, kept current as a copy is taken. With other layers selected with it
 * (`copyOnly`), only Copy style: a paste goes onto all of them, from the group's own item.
 */
export function useStyleCopyItems(ref: ElementRef, copyOnly = false): MenuItem[] {
  const snap = useStore((s) => s.snapshot);
  const stored = useStore((s) => s.styleCopy);
  const editingDesign = useStore((s) => !!s.definitionMode);
  return itemsFor(ref, snap, stored, editingDesign, copyOnly);
}

/**
 * Paste style for layers selected together (#2306), for a menu opened now: one review of the copied style on each of
 * them, applied as one edit. A copy is taken from one layer, so there is no Copy style here. None while a component's
 * design is edited everywhere, or when none of them takes styles; disabled, saying why, when only some do. `guard`
 * wraps opening the review (the menu's check that the same layers are still selected).
 */
function groupItems(
  refs: ElementRef[] | null,
  label: string,
  snap: ProjectSnapshot | null,
  stored: State['styleCopy'],
  editingDesign: boolean,
  guard?: (open: () => void) => () => void
): MenuItem[] {
  if (!refs || refs.length < 2 || !snap || editingDesign || contentMode(snap)) return [];
  const taking = refs.filter((r) => styleSelection(snap.state, r)).length;
  if (!taking) return [];
  const item = pasteItem(refs, snap, stored, label, guard);
  return taking < refs.length ? [{ ...item, disabled: true, hint: `${plural(refs.length - taking, 'takes', 'take')} no style` }] : [item];
}

export function groupStyleItems(refs: ElementRef[], label: string, guard?: (open: () => void) => () => void): MenuItem[] {
  const s = getState();
  return groupItems(refs, label, s.snapshot, s.styleCopy, !!s.definitionMode, guard);
}

export function useGroupStyleItems(refs: ElementRef[] | null, label: string, guard?: (open: () => void) => () => void): MenuItem[] {
  const snap = useStore((s) => s.snapshot);
  const stored = useStore((s) => s.styleCopy);
  const editingDesign = useStore((s) => !!s.definitionMode);
  return groupItems(refs, label, snap, stored, editingDesign, guard);
}

const SCOPE_CHOICES: Array<{ value: PasteScope; label: string }> = [
  { value: 'every', label: 'Match the copy' },
  ...RESPONSIVE_SCOPES.map((scope) => ({ value: scope, label: SCOPE_LABELS[scope] }))
];

/** Rows in the order they came, gathered under the part each lands on. */
function byTarget(rows: PasteRow[]): Array<[string, PasteRow[]]> {
  const groups = new Map<string, PasteRow[]>();
  for (const r of rows) groups.set(r.target, [...(groups.get(r.target) ?? []), r]);
  return [...groups];
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Apply to's choice for every card, as the inspector words it: "All 3 cards", or "The card" in a list of one. */
const allOf = (r: RepeatReach) =>
  r.count === undefined || r.count === 0 ? `Every ${r.partName}` : r.count === 1 ? `The ${r.partName}` : `All ${r.count} ${r.partName}s`;
/** The style every card shares, said as the thing that changes: "The style all 3 cards share". */
const sharedStyle = (r: RepeatReach) =>
  r.count !== undefined && r.count > 1 ? `The style all ${r.count} ${r.partName}s share` : `The style every ${r.itemLabel} shares`;

/**
 * Which cards a paste onto a repeated part changes, in the words of the inspector's Apply to, said with where it goes
 * (the route above names the card): one card, or the style every card shares and the cards that keep values of their
 * own. Then how to choose the other, which is Apply to's to say.
 */
function ReachNote({ reach, keeping, id }: { reach: RepeatReach; keeping: string[]; id: string }) {
  const { partName: part, itemLabel: item } = reach;
  const empty = reach.count === 0;
  const lead = reach.kind === 'item' ? `This ${part} only.` : empty ? `No ${item}s yet.` : `${allOf(reach)}.`;
  const kept = !keeping.length
    ? ''
    : keeping.length < 3
      ? ` ${keeping.join(' and ')} ${keeping.length === 1 ? 'keeps values of its own' : 'keep values of their own'}, noted below.`
      : keeping.length === reach.count
        ? ` Each keeps values of its own, noted below.`
        : ` ${keeping.length} ${item}s keep values of their own, noted below.`;
  const what =
    reach.kind === 'item'
      ? `Anything it doesn’t set follows the style all ${reach.listLabel.toLowerCase()} share.`
      : empty
        ? `${item.charAt(0).toUpperCase()}${item.slice(1)}s added later take this style.`
        : `Changes the style ${reach.count !== undefined && reach.count > 1 ? 'they share' : `every ${item} shares`}, so ${item}s added later take it too.${kept}`;
  // Apply to is the inspector's: the way to the other choice is through it.
  const how =
    reach.kind === 'item'
      ? reach.count === 1
        ? `To change the shared style for this ${part} and ${item}s added later, cancel and choose The ${part} in the Inspector.`
        : `To paste onto every ${part}, cancel and choose ${allOf(reach)} in the Inspector.`
      : reach.oneByOne &&
        !empty &&
        (reach.picked
          ? `To paste onto this ${part} alone, cancel and choose This ${part} in the Inspector.`
          : `To paste onto one ${part}, cancel, pick it on the page and choose This ${part} in the Inspector.`);
  return (
    <div className="scope-note instance paste-reach-note" id={id}>
      {reach.kind === 'item' ? <SquareMousePointer aria-hidden="true" /> : <LayoutGrid aria-hidden="true" />}
      <p>
        <strong>{lead}</strong> {what}
        {how && <span className="paste-reach-how">{how}</span>}
      </p>
    </div>
  );
}

/** A pasted value as the inspector names it, with its colour beside it when it is one. */
function PasteValue({ row, value, tokens, text }: { row: PasteRow; value: StyleValue; tokens: TokenDef[]; text: string }) {
  const def = Object.hasOwn(STYLE_PROP_MAP, row.property) ? STYLE_PROP_MAP[row.property] : undefined;
  const color = def ? styleSwatch(def, value, tokens) : undefined;
  // A Site style carries the inspector's mark: its colour, or the Site styles glyph, and says so to a screen reader.
  const linked = def ? isStyleLink(def, value) : typeof value === 'object' && value !== null;
  return (
    <>
      {color ? <ColorChip color={color} /> : linked && <Palette className="paste-lead" aria-hidden="true" />}
      {text}
      {linked && <span className="sr-only">, from Site styles</span>}
    </>
  );
}

/** The copied style, while one is held for this project: named in the status bar, and let go of there. */
export function HeldStyle() {
  const opening = useStore((s) => s.snapshot?.workspaceKey);
  const held = useStore((s) => s.styleCopy);
  if (!held || !opening || held.opening !== opening) return null;
  return (
    <span className="held-style">
      <Paintbrush aria-hidden="true" />
      <Tooltip side="top" state={`Style copied from ${held.label}. Choose Paste style on another section, part or element.`}>
        <span className="held-style-label">
          <span className="sr-only">Copied style: </span>
          <span aria-hidden="true">Style of </span>
          {held.label}
        </span>
      </Tooltip>
      <Tooltip side="top" label="Forget the copied style">
        <button
          className="held-style-clear"
          aria-label={`Forget the style copied from ${held.label}`}
          onClick={() => setState({ styleCopy: null })}
        >
          <X aria-hidden="true" />
        </button>
      </Tooltip>
    </span>
  );
}

/**
 * Paste style: review what the copied style changes on the selection, at the sizes chosen, then apply it as one edit.
 * Several layers selected together (`targets`, named together by `label`) are reviewed at once, each under its own
 * name, and pasted as one edit, one Undo (#2306).
 */
export function PasteStyleModal({ targets, label, opening }: { targets: ElementRef[]; label?: string; opening: string }) {
  const snap = useStore((s) => s.snapshot);
  const stored = useStore((s) => s.styleCopy);
  const [scope, setScope] = useState<PasteScope>('every');
  const [busy, setBusy] = useState(false);
  // Each change can be left out: the user's choice here, else placement in the parent starts left out.
  const [chosen, setChosen] = useState<Record<string, boolean>>({});
  // Keyed by the layer it lands on as well: two layers can have the same part and property.
  const toggle = (i: number, r: PasteRow) => setChosen((c) => ({ ...c, [`${i}|${pasteRowKey(r)}`]: !!r.left }));
  const several = targets.length > 1;
  // Not pasted folds away under its count while there are changes to read; it is the whole answer when there are none.
  const [skippedOpen, setSkippedOpen] = useState<boolean | null>(null);
  const summaryId = useId();
  const reachId = useId();
  const skippedId = useId();
  const closeRef = useRef<HTMLButtonElement>(null);
  const disclosureRef = useRef<HTMLButtonElement>(null);
  const contextRef = useRef<HTMLDivElement>(null);
  // The Copy style notice has done its job once the review is open; left up, its band would move the footer as it goes.
  useEffect(() => {
    for (const t of getState().toasts) if (t.text.startsWith('Copied the style of ')) dismissToast(t.id);
  }, []);
  // The copy and the selection belong to the opening the dialog was opened in, and to nothing after it.
  const current = !!snap && snap.workspaceKey === opening;
  const copy = current && stored?.opening === opening ? stored : null;
  const state = current ? snap.state : undefined;
  // The theme catalogue, which a reload of development themes (#3781) replaces at the same project revision.
  const loadedPacks = useStore((s) => s.packs);
  // A card picked on the page goes where its Apply to says, as the inspector behind this shows it.
  const plans = useMemo(() => {
    if (!state || !copy) return null;
    return targets.map((target, i) => {
      const full = planStylePaste(state, copy, target, scope, chosenReach);
      const left = new Set(
        full.rows
          .filter((r) => r.status === 'change' && !(chosen[`${i}|${pasteRowKey(r)}`] ?? !PLACEMENT_PROPS.includes(r.property)))
          .map(pasteRowKey)
      );
      return left.size ? planStylePaste(state, copy, target, scope, chosenReach, left) : full;
    });
  }, [state, copy, targets, scope, chosen, loadedPacks]); // eslint-disable-line react-hooks/exhaustive-deps
  const tokens = useMemo(() => (state ? effectiveTokens(state) : []), [state, loadedPacks]); // eslint-disable-line react-hooks/exhaustive-deps
  // Every layer reviewed still takes styles, or none of the review stands.
  const destinations = plans?.map((p) => p.destination) ?? [];
  const allThere = destinations.length > 0 && destinations.every((d) => d !== null);
  const destination = allThere ? destinations[0] : null;
  // What was reviewed is the reach it opened with: one card, or the style every card shares, over a list that keeps
  // its own cards or not. A project change that would move the paste (the list now filled from a collection, say)
  // ends the review for good: it stays ended if the change is undone, so what is pasted is always what was opened.
  // A destination lost after it was reviewed (the card removed) ends it the same way, so an Undo that brings the
  // card back doesn't make a review nobody is reading pressable again.
  const bound = useRef<string | null>(null);
  const ended = useRef<'lost' | 'moved' | null>(null);
  // Several layers were reviewed as the ones selected together: one moved out of their list since (into another grid,
  // say, where a placement style means something else) ends the review as well.
  const listOf = (ref: ElementRef) => {
    const tree = state ? treeFor(state, ref.owner) : undefined;
    const at = tree ? findParent(tree, ref.nodeId) : null;
    return at ? [at.parentId, at.slot ?? null] : null;
  };
  const reachNow = allThere
    ? JSON.stringify(
        destinations.map((d, i) => [d!.repeat?.kind, d!.targets[0]?.itemId, d!.repeat?.oneByOne, ...(several ? [listOf(targets[i])] : [])])
      )
    : null;
  if (bound.current === null && reachNow !== null) bound.current = reachNow;
  if (bound.current !== null && !ended.current) ended.current = reachNow === null ? 'lost' : reachNow !== bound.current ? 'moved' : null;
  const moved = ended.current !== null;
  const rows = plans?.flatMap((p) => p.rows) ?? [];
  const operations = plans?.flatMap((p) => p.operations) ?? [];
  const listed = rows.filter((r) => r.status === 'change');
  const changing = listed.filter((r) => !r.left);
  const same = rows.filter((r) => r.status === 'same');
  const skipped = rows.filter((r) => r.status === 'skip');
  // Onto the style every card shares: the cards that keep a value of their own over something this paste changes.
  const keeping = [...new Map(changing.flatMap((r) => (r.kept ?? []).map((k) => [k.id, k.name] as const))).values()];
  const readOnly = !!snap?.readOnly;
  const aiBusy = !!snap?.aiBusy;
  // A guest's edit in a live session carries at most so many operations: one paste onto many layers can carry more.
  // Content mode turned on while the review is open: the project would refuse the paste, so it says why instead.
  const designProtected = contentMode(snap);
  const overLimit = isRemoteOpening(opening) && operations.length > LIVE_BATCH_MAX_OPERATIONS;
  const canPaste = !!plans && operations.length > 0 && !designProtected && !overLimit && !moved && !busy && !readOnly && !aiBusy;
  const close = () => !busy && setState({ modal: null });
  const show = (r: PasteRow, v: StyleValue) =>
    Object.hasOwn(STYLE_PROP_MAP, r.property) ? describeStyleValue(STYLE_PROP_MAP[r.property], v, tokens) : String(v);
  const paste = async () => {
    // A click handled after another opening took over would otherwise send this review's edits to that project.
    if (!plans || !copy || !destination || moved || !canPaste || getState().snapshot?.workspaceKey !== opening) return;
    setBusy(true);
    let done: Awaited<ReturnType<typeof commitOps>> = null;
    try {
      // Exactly the reviewed edits, on the project as reviewed: if it has moved on, nothing is pasted and the review updates.
      done = await commitOps(operations, 'Paste style', undefined, snap?.revision);
    } finally {
      setBusy(false);
    }
    if (!done || getState().snapshot?.workspaceKey !== opening) return;
    setState({ modal: null });
    // It says where it went, as the review did: one card, or the style the cards share (and so cards added later),
    // and which cards kept values of their own over it.
    // Onto several layers: the ones it changed, by name while that reads easily.
    if (several) {
      // Named as the review named them, so two of the same name are told apart.
      const changed = parts.flatMap((p) => (p.plan.operations.length ? [p.name] : []));
      return toast(
        `Pasted the style of ${copy.label} onto ${changed.length > 3 ? `${changed.length} of the ${label ?? `${targets.length} selected`}` : listJoin(changed)}.`,
        'info',
        undoAction(done)
      );
    }
    const r = destination.repeat;
    const many = r?.count !== undefined && r.count > 1;
    const onto =
      r?.kind === 'item'
        ? `onto ${r.itemName} only.`
        : r
          ? `into the style ${many ? `all ${r.count} ${r.partName}s` : `every ${r.itemLabel}`} in ${r.parent} ${many ? 'share' : 'shares'}.${many ? '' : ` ${r.itemLabel.charAt(0).toUpperCase()}${r.itemLabel.slice(1)}s added later take it too.`}`
          : `onto ${destination.label}.`;
    const kept =
      !r || !keeping.length
        ? ''
        : keeping.length === 1
          ? ` ${keeping[0]} kept values of its own.`
          : ` ${plural(keeping.length, r.itemLabel)} kept values of their own.`;
    toast(`Pasted the style of ${copy.label} ${onto}${kept}`, 'info', undoAction(done));
  };
  // What one layer's review reads: its own destination's parts and styles, and its own rows.
  const viewOf = (plan: PastePlan) => {
    const destination = plan.destination;
    const rows = plan.rows;
    // A section's paste can land on several of its parts: the review groups the changes under each.
    const sectionWide = destination?.kind === 'section';
    // What a size's own value falls back to once cleared: the All sizes value the destination ends with, if any.
    // A state's own size value falls back to the All sizes value for the same state.
    const allSizesAfter = (r: PasteRow, state?: StyleState) => {
      const pasted = r.changes.find((c) => c.scope === 'base' && c.state === state);
      if (pasted) return pasted.to;
      const at =
        destination?.targets.find((t) => t.part === r.part) ?? (destination?.targets.length === 1 ? destination.targets[0] : undefined);
      return at?.styles?.[styleScopeKey('base', state)]?.[r.property];
    };
    // "Uses All sizes" only where the stylesheet carries that value to the size (a multi-column value on a placement
    // skips phones) and no other control writing the same CSS keeps its own value there (Column sizes over Columns).
    const targetOf = (r: PasteRow) =>
      destination?.targets.find((t) => t.part === r.part) ?? (destination?.targets.length === 1 ? destination.targets[0] : undefined);
    // A value at a size as the paste leaves it: what the review writes or clears, else what is there now.
    const valueAfter = (r: PasteRow, property: string, size: PasteRow['changes'][number]['scope'], state?: StyleState) => {
      const planned = rows
        .find((x) => x.part === r.part && x.property === property && x.status === 'change' && !x.left)
        ?.changes.find((c) => c.scope === size && c.state === state);
      return planned ? planned.to : targetOf(r)?.styles?.[styleScopeKey(size, state)]?.[property];
    };
    // What a size with nothing of its own shows now: the All sizes value, where the stylesheet carries it there (as
    // "uses All sizes" reads it once the paste is done).
    const usesNow = (r: PasteRow, size: PasteRow['changes'][number]['scope'], state?: StyleState) => {
      if (size === 'base' || isContainerScope(size)) return undefined;
      const at = targetOf(r);
      const now = (sz: PasteRow['changes'][number]['scope'], property = r.property) => at?.styles?.[styleScopeKey(sz, state)]?.[property];
      const all = now('base');
      if (all === undefined || CONTAINER_SCOPES.some((c) => now(c) !== undefined)) return undefined;
      // A narrower size's own value reaching this one (Desktop's, on a Wide screen) shows there instead.
      if (narrowerReaching(size).some((s) => now(s) !== undefined)) return undefined;
      return cssRivals(r.property).some((rv) => now(size, rv) !== undefined) ||
        !allSizesReach(r.property, all, size, at?.partId !== undefined)
        ? undefined
        : all;
    };
    const fallsToAll = (r: PasteRow, size: PasteRow['changes'][number]['scope'], state?: StyleState) => {
      // A container width's value cleared falls to whatever the screen sizes give, not to All sizes alone; and where a
      // container width has a value of its own once the paste is done (kept, or written by this same paste), that wins
      // over All sizes wherever it holds.
      if (isContainerScope(size)) return false;
      if (CONTAINER_SCOPES.some((c) => valueAfter(r, r.property, c, state) !== undefined)) return false;
      if (narrowerReaching(size).some((s) => valueAfter(r, r.property, s, state) !== undefined)) return false;
      const at = targetOf(r);
      const rivalHere = cssRivals(r.property).some((rv) => valueAfter(r, rv, size, state) !== undefined);
      return !rivalHere && allSizesReach(r.property, allSizesAfter(r, state), size, at?.partId !== undefined);
    };
    // A part inside a repeat is styled once for all of them: its heading says so.
    const reachOf = (where: string) => destination?.targets.find((t) => t.label === where)?.reach;
    return { sectionWide, usesNow, fallsToAll, reachOf };
  };
  const named = (r: PasteRow) => styleLabel(r.property, r.label);
  // Each layer reviewed, under its name: one with the same name as another says which of the selected it is.
  const names = plans?.map((p) => p.destination?.label ?? '') ?? [];
  const parts = (plans ?? []).map((plan, i) => ({
    i,
    plan,
    view: viewOf(plan),
    name: names.filter((n) => n === names[i]).length > 1 ? `${names[i]} (${i + 1} of ${names.length})` : names[i]
  }));
  // Onto several layers, a part's heading sits under the layer's own.
  const PartHeading = several ? 'h5' : 'h4';
  const sameText = parts
    .flatMap(({ plan, view, name }) =>
      plan.rows
        .filter((r) => r.status === 'same')
        .map((r) => {
          const where = [...(view.sectionWide ? [r.target.toLowerCase()] : []), ...(several ? [name] : [])];
          return where.length ? `${named(r).toLowerCase()} (${where.join(', ')})` : named(r).toLowerCase();
        })
    )
    .join(', ');
  // One style's changes on one layer, struck values before and pasted ones after, with its own checkbox.
  const changeRow = (i: number, view: ReturnType<typeof viewOf>, r: PasteRow) => {
    const { usesNow, fallsToAll } = view;
    return (
      <li key={`${r.part}:${r.property}`} className={`paste-row${r.left ? ' paste-left' : ''}`}>
        <label className="paste-prop paste-pick">
          <input type="checkbox" checked={!r.left} disabled={busy} onChange={() => toggle(i, r)} />
          <span>{named(r)}</span>
          {r.left && <span className="paste-part">left out</span>}
        </label>
        <span className="paste-changes">
          {r.changes.map((c) => (
            <span key={styleScopeKey(c.scope, c.state)} className="paste-change">
              <span className="paste-size">
                {changeSize(c)}
                {c.state && <span className="paste-state"> ({STATE_LABELS[c.state]})</span>}
              </span>
              <span className="paste-values">
                {/* Before and after: what this size has of its own now, or that it has nothing of its own. */}
                {c.from !== undefined ? (
                  <del className="paste-from">
                    <PasteValue row={r} value={c.from} tokens={tokens} text={show(r, c.from)} />
                  </del>
                ) : c.shared !== undefined ? (
                  // One card with nothing of its own here: the shared value it shows now, not struck, as it stays shared.
                  <span className="paste-shared">
                    <PasteValue row={r} value={c.shared} tokens={tokens} text={show(r, c.shared)} />
                    <span className="paste-source">
                      <span className="sr-only">, </span>shared
                    </span>
                  </span>
                ) : usesNow(r, c.scope, c.state) !== undefined ? (
                  // A size with nothing of its own: the All sizes value it shows now, quiet and not struck.
                  <span className="paste-shared">
                    <PasteValue
                      row={r}
                      value={usesNow(r, c.scope, c.state)!}
                      tokens={tokens}
                      text={show(r, usesNow(r, c.scope, c.state)!)}
                    />
                    <span className="paste-source">
                      <span className="sr-only">, from </span>All sizes
                    </span>
                  </span>
                ) : (
                  <span className="paste-unset">not set</span>
                )}
                {/* The arrow goes with the new value, so a row that has to wrap breaks before it. */}
                <span className="paste-after">
                  <ArrowRight className="paste-arrow" aria-hidden="true" />
                  <span className="sr-only"> becomes </span>
                  {c.to !== undefined ? (
                    <ins className="paste-to">
                      <PasteValue row={r} value={c.to} tokens={tokens} text={show(r, c.to)} />
                    </ins>
                  ) : (
                    // A removal is drawn as one, not as a new value: a quiet ringed token, then what the size uses instead.
                    <>
                      <span className="paste-cleared">
                        <Eraser aria-hidden="true" />
                        cleared
                      </span>
                      {c.shared !== undefined ? (
                        // One card's own value cleared: the shared value it shows instead.
                        <span className="paste-fallback">
                          uses shared <PasteValue row={r} value={c.shared} tokens={tokens} text={show(r, c.shared)} />
                        </span>
                      ) : (
                        c.scope !== 'base' && fallsToAll(r, c.scope, c.state) && <span className="paste-fallback">uses All sizes</span>
                      )}
                    </>
                  )}
                </span>
              </span>
            </span>
          ))}
        </span>
        {/* Onto every card: the cards that keep a value of their own for this style don't take it. */}
        {r.kept && (
          <span className="paste-kept">
            {r.kept.map((k) => (
              <span key={`${k.id}:${styleScopeKey(k.scope, k.state)}`} className="paste-kept-card">
                {k.name} keeps <PasteValue row={r} value={k.value} tokens={tokens} text={show(r, k.value)} />
                {(k.scope !== 'base' || k.state) && <span className="paste-kept-size">for {changeLabel(k)}</span>}
              </span>
            ))}
          </span>
        )}
      </li>
    );
  };
  // The wider sizes a size's values reach where they set nothing of their own: Desktop's reach Wide screens.
  const reachedBy = (at: ResponsiveScope) => {
    const wider = SCREEN_SIZES.filter((s) => s !== at && at !== 'base' && scopeAppliesAt(at, s));
    return wider.length
      ? ` ${listJoin(wider.map((s) => SCOPE_LABELS[s]))} ${wider.length > 1 ? 'use' : 'uses'} them too, unless set there.`
      : '';
  };
  const cleared = changing.reduce((n, r) => n + r.changes.filter((c) => c.to === undefined).length, 0);
  // What the chosen sizes do, in one line, with this paste's own consequence: how many values it clears.
  const scopeHint =
    scope === 'every'
      ? cleared
        ? `Matches the copy at every size, and clears ${plural(cleared, 'value')} the copy doesn’t have.`
        : 'Matches the copy at every size. Nothing set here is cleared.'
      : scope === 'base'
        ? 'Pastes the All sizes values. Other sizes use them, unless they have values of their own.'
        : `Pastes only what the copy sets for ${SCOPE_LABELS[scope]}.${reachedBy(scope)} Other sizes stay as they are.`;
  // What a screen reader hears when the sizes change the review: the counts, or that nothing will change.
  const status = !destination
    ? ''
    : changing.length
      ? `${changing.length === 1 ? '1 style changes' : `${changing.length} styles change`}${cleared ? `, ${plural(cleared, 'value')} cleared` : ''}${skipped.length ? `, ${skipped.length} not pasted` : ''}.`
      : `Nothing to change${scope === 'every' ? '' : ` for ${SCOPE_LABELS[scope]}`}.`;
  // An empty review says why, for the sizes chosen, and of what was compared: one card's own style, or the shared one.
  const reach = several ? undefined : destination?.repeat;
  // Several layers are named together, as the menu named them: "The 3 sections already have this style."
  const groupName = `The ${label ?? `${targets.length} selected`}`;
  const subject = several ? groupName : reach?.kind === 'every' ? sharedStyle(reach) : destination?.label;
  const verb = (one: string, many: string) => (several ? many : one);
  const empty =
    scope === 'every'
      ? same.length
        ? skipped.length
          ? `${subject} already ${verb('has', 'have')} the styles that apply here.`
          : `${subject} already ${reach?.kind === 'every' ? 'matches the copy' : verb('has this style', 'have this style')}.`
        : 'None of the copied style applies here.'
      : same.length
        ? `${subject} already ${verb('matches', 'match')} for ${SCOPE_LABELS[scope]}.`
        : `The copy has no changes for ${SCOPE_LABELS[scope]} that apply here.`;
  // Why Paste style can't be pressed, said once: read-only or the AI at work on a row of its own above the buttons,
  // anything else beside them.
  // Held only while there is something to paste: with nothing to change, that is what the footer says instead.
  const projectHold = useProjectBlock('paste');
  const hold = changing.length ? projectHold : null;
  const heldId = useId();
  const blocked =
    hold ??
    (designProtected
      ? { icon: <Info aria-hidden="true" />, text: 'Styles are protected in Content mode.' }
      : overLimit
        ? {
            icon: <Info aria-hidden="true" />,
            text: `Too many changes for one edit in a live session. Leave some out${several ? ' or select fewer layers' : ''}.`
          }
        : destination && !changing.length
          ? { icon: <Info aria-hidden="true" />, text: listed.length ? 'Choose at least one style to paste.' : empty }
          : null);
  const showSkipped = skippedOpen ?? !listed.length;
  // The copy is gone, or the selection takes no style now: there is nothing to review, only the reason and a way out.
  const gone = !copy
    ? 'Nothing copied is available to paste. Choose Copy style on a section, part or element first.'
    : !destination || ended.current === 'lost'
      ? 'This selection can no longer take styles. Close this and choose another selection.'
      : moved
        ? several
          ? 'The layers selected have changed place since this opened. Close this and choose Paste style again.'
          : `Which ${destination.repeat?.itemLabel ?? 'item'}s this paste reaches has changed since it opened. Close this and choose Paste style again.`
        : null;
  // One live region for the whole dialog, so a screen reader hears why Paste style stops (or starts) being available.
  const announced = gone ?? (blocked ? blocked.text : status);
  // When the review gives way to a reason, focus goes to the one way out rather than being lost with the review.
  useEffect(() => {
    if (!gone) return;
    requestAnimationFrame(() => {
      const at = document.activeElement;
      if (!at || at === document.body || !at.isConnected) closeRef.current?.focus();
    });
  }, [gone]);
  // "5 not pasted" opens the list it counts, brings its heading up under the pinned strip and puts focus on it.
  const showSkippedList = () => {
    setSkippedOpen(true);
    requestAnimationFrame(() => {
      disclosureRef.current?.focus({ preventScroll: true });
      disclosureRef.current?.scrollIntoView({ block: 'start' });
    });
  };
  // The pinned strip's height, for the scroller: what is scrolled to or focused lands below it, and a property's name
  // stays beside its sizes while they scroll under it.
  const hasContext = !!copy && !!destination;
  useLayoutEffect(() => {
    const strip = contextRef.current;
    const body = strip?.closest<HTMLElement>('.modal-body');
    if (!strip || !body) return;
    const set = () => body.style.setProperty('--paste-pin', `${strip.offsetHeight}px`);
    set();
    const watch = new ResizeObserver(set);
    watch.observe(strip);
    return () => {
      watch.disconnect();
      body.style.removeProperty('--paste-pin');
    };
  }, [hasContext]);

  return (
    <Modal
      title="Paste style"
      icon={<ClipboardPaste />}
      onClose={close}
      busy={busy}
      describedBy={`${summaryId}${!gone && !several && destination?.repeat && copy ? ` ${reachId}` : ''}${!gone && hold ? ` ${heldId}` : ''}`}
      footer={
        gone ? (
          <button ref={closeRef} className="btn" onClick={close}>
            Close
          </button>
        ) : (
          <>
            {hold && <BlockedNote block={hold} id={heldId} live={false} className="foot-blocked" />}
            {blocked && 'icon' in blocked && (
              <span className="paste-foot-note grow">
                {blocked.icon}
                {blocked.text}
              </span>
            )}
            {hold && <span className="grow" />}
            <button className="btn" onClick={close} disabled={busy}>
              Cancel
            </button>
            <button
              className="btn btn-primary paste-go"
              disabled={!canPaste}
              aria-describedby={hold ? heldId : undefined}
              onClick={() => void paste()}
            >
              {busy ? 'Pasting…' : changing.length ? `Paste ${plural(changing.length, 'style')}` : 'Paste style'}
            </button>
          </>
        )
      }
    >
      <div className="paste-body">
        <p className="sr-only" role="status">
          {announced}
        </p>
        {gone || !copy || !destination ? (
          <div className="scope-note info paste-gone" id={summaryId}>
            <Info aria-hidden="true" />
            <span>{gone}</span>
          </div>
        ) : (
          <>
            {/* Where it comes from and goes, and the sizes it goes at: kept in view however long the review runs. */}
            <div ref={contextRef} className="paste-context">
              <p className="paste-route" id={summaryId}>
                <strong>{copy.label}</strong>
                <ArrowRight className="paste-route-arrow" aria-hidden="true" />
                <span className="sr-only"> onto </span>
                <strong>{several ? (label ?? `${targets.length} selected`) : destination.label}</strong>{' '}
                <span className="faint">{destination.where}</span>
              </p>
              {!several && destination.repeat && <ReachNote reach={destination.repeat} keeping={keeping} id={reachId} />}
              <ChoiceField
                label="Sizes"
                hint={scopeHint}
                value={scope}
                full
                options={SCOPE_CHOICES.map((c) => ({ value: c.value, label: c.label, disabled: busy }))}
                onChange={(v) => !busy && setScope(v)}
              />
            </div>
            <section className="paste-section" aria-label="Changes">
              <h3 className="paste-heading">
                {listed.length ? `Changes to ${plural(changing.length, 'style')}` : 'Nothing to change'}
                {(cleared > 0 || (listed.length > 0 && skipped.length > 0)) && (
                  <span className="paste-heading-note">
                    {cleared > 0 && `${plural(cleared, 'value')} cleared`}
                    {cleared > 0 && listed.length > 0 && skipped.length > 0 && ', '}
                    {listed.length > 0 && skipped.length > 0 && (
                      <button type="button" className="paste-heading-link" aria-controls={skippedId} onClick={showSkippedList}>
                        {skipped.length} not pasted
                      </button>
                    )}
                  </span>
                )}
              </h3>
              {listed.length
                ? parts.map(({ i, plan, view, name }) => {
                    const mine = plan.rows.filter((r) => r.status === 'change');
                    if (!mine.length) return null;
                    const groups = byTarget(mine).map(([where, list]) => (
                      <div key={where} className="paste-group">
                        {view.sectionWide && (
                          <PartHeading className="paste-target">
                            {where}
                            {view.reachOf(where) && <span className="paste-reach"> on {view.reachOf(where)}</span>}
                          </PartHeading>
                        )}
                        <ul className="paste-list">{list.map((r) => changeRow(i, view, r))}</ul>
                      </div>
                    ));
                    return several ? (
                      <div key={i} className="paste-dest">
                        <h4 className="paste-dest-name">{name}</h4>
                        {groups}
                      </div>
                    ) : (
                      <Fragment key={i}>{groups}</Fragment>
                    );
                  })
                : null}
              {/* Onto several, the layers that already match are named even when nothing changes on the others. */}
              {(listed.length > 0 || several) && same.length > 0 && (
                <p className="paste-same">
                  <CircleCheck aria-hidden="true" />
                  <span>Already the same: {sameText}.</span>
                </p>
              )}
            </section>
            {skipped.length > 0 && (
              <section className="paste-section paste-skipped" aria-label="Not pasted">
                <h3 className="paste-heading">
                  <button
                    ref={disclosureRef}
                    type="button"
                    className="paste-disclosure"
                    aria-expanded={showSkipped}
                    aria-controls={skippedId}
                    onClick={() => setSkippedOpen(!showSkipped)}
                  >
                    <ChevronRight className="chev" aria-hidden="true" />
                    {`Not pasted: ${plural(skipped.length, 'style')}`}
                  </button>
                </h3>
                <div id={skippedId} hidden={!showSkipped}>
                  {parts.map(({ i, plan, view, name }) => {
                    const mine = plan.rows.filter((r) => r.status === 'skip');
                    if (!mine.length) return null;
                    const groups = byTarget(mine).map(([where, list]) => (
                      <div key={where} className="paste-group">
                        {view.sectionWide && <PartHeading className="paste-target">{where}</PartHeading>}
                        <ul className="paste-skip-list">
                          {list.map((r) => (
                            <li key={`${r.part}:${r.property}`} className="paste-skip">
                              <span className="paste-prop">
                                {named(r)}
                                {/* Onto one part or element, a skipped row names the copied part it came from. */}
                                {!view.sectionWide && r.part !== null && <span className="paste-part">{r.target}</span>}
                              </span>
                              <span className="paste-reason">{r.reason}</span>
                            </li>
                          ))}
                        </ul>
                      </div>
                    ));
                    return several ? (
                      <div key={i} className="paste-dest">
                        <h4 className="paste-dest-name">{name}</h4>
                        {groups}
                      </div>
                    ) : (
                      <Fragment key={i}>{groups}</Fragment>
                    );
                  })}
                </div>
              </section>
            )}
            <p className="faint paste-note">Only styles are pasted. Content, links and design options stay as they are.</p>
          </>
        )}
      </div>
    </Modal>
  );
}
