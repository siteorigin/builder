import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { CircleCheck, FileText, Info, PanelBottom, PanelTop, Plus, TriangleAlert } from 'lucide-react';
import { sameRef, type ElementRef, type ProjectState } from '@shared/types';
import { SIZES, sizesText, type Size } from '@shared/layers';
import type { OutlineHeading } from '@generator/checks';
import { applyOps, getState, previewSize, setState, useStore } from '../store';
import { openInsertSearch } from '../lib/insert-focus';
import {
  groupItems,
  headingLevelOps,
  headingTarget,
  headingWords,
  isSelectedHeading,
  atSetting,
  groupAdvice,
  levelField,
  pageOutline,
  selectionGroup,
  selectionPlace,
  warningPreset,
  type LevelGroup,
  type OutlineOwner,
  type PageOutline,
  type OutlinePlace,
  type OutlineRow
} from '@shared/outline';
import { inspectUnlessAi } from '../lib/right-rail';
import { goToLevel, groupTargets, showLevelScope } from '../lib/level-scope';
import { usePanelHidden } from '../lib/hideable';
import { BlockedNote, BlockedStatus, useProjectBlock } from '../components/BlockedNote';
import { Tooltip, quietFocus } from '../components/Tooltip';

const WHERE: Record<string, string> = { header: 'Shared header', footer: 'Shared footer' };

/** What a flagged row is flagged for, for its flag line and its accessible name. */
function rowFlag(r: OutlineRow): string | null {
  if (r.extraTitle)
    return r.heading.repeated && !r.fix
      ? 'Heading 1 shown more than once'
      : `Another Heading 1${r.extraAt ? ` ${sizesText(r.extraAt)}` : ''}`;
  if (r.skip) return `Skips Heading ${r.skip.suggest}`;
  return null;
}

/** A level's name keeps its number on its line: a narrow row never leaves "5" alone under "Skips Heading". */
const unbroken = (text: string) => text.replace(/Heading (\d)/g, 'Heading $1');

/** Why a heading's level is not offered for change here. */
function fixedWhy(h: OutlineHeading): string {
  if (h.rich) return 'A subheading inside rich text: its level is set in the text.';
  if (h.levelSource) return '';
  if (h.levelFromSection)
    return 'Its level is one below its section’s heading: change the section’s Heading level in the Inspector to change it.';
  return h.owner.kind === 'shell'
    ? `Its level is part of the ${(WHERE[h.owner.id] ?? 'Shared header').toLowerCase()}’s design. Edit its component everywhere to change it.`
    : 'Its level is part of the component’s design. Edit the component everywhere to change it.';
}

/** The level that settles a flagged heading. */
const wanted = (r: OutlineRow) => r.skip?.suggest ?? 2;

/** Whether a placement's level field offers the level that settles a flagged heading. */
const offered = (r: OutlineRow) => !r.heading.levels || r.heading.levels.includes(wanted(r));

/**
 * What a section's Heading level sets (#6256), said on each heading it sets: its own heading, when it shows one, and
 * one level below it, its items' titles.
 */
function groupReach(g: LevelGroup, r?: OutlineRow): string {
  return g.own
    ? `${g.name}’s Heading level sets ${r?.key === g.own ? 'this heading' : 'its heading'} and ${groupItems(g)} together.`
    : `${g.name}’s Heading level sets ${groupItems(g)}${g.items.length > 1 ? ' together' : ''}.`;
}

/** For a flagged heading a section's Heading level sets: the level to choose there, and what its items become. */
function groupFix(g: LevelGroup, outline: PageOutline, r?: OutlineRow, stepShown = true): string {
  const advice = groupAdvice(outline, g);
  if (!advice) return '';
  // "There" is the step just above; without it (its section is the selection already), the section by name.
  const where = stepShown ? 'there' : `in ${g.name}`;
  const own = r?.key === g.own ? 'this heading' : 'its heading';
  return advice.row.key === g.own
    ? `Choose Heading ${advice.level} ${where} to make ${own} Heading ${advice.level} and ${groupItems(g)} Heading ${advice.items}.`
    : `Choose Heading ${advice.level} ${where} to make ${groupItems(g)} Heading ${advice.items}.`;
}

/**
 * Put focus back on a heading's row, once the selection that Back restores has drawn: false when the outline isn't in
 * view to take it.
 */
function focusRow(key: string): boolean {
  const row = document.querySelector<HTMLElement>(rowSelector(key));
  if (!row || !row.offsetParent) return false;
  requestAnimationFrame(() => document.querySelector<HTMLElement>(rowSelector(key))?.focus());
  return true;
}

/** The next step for a flagged heading that has no one-click fix here. */
function flagHint(r: OutlineRow, titled = false, g?: LevelGroup, outline?: PageOutline, stepShown = true): string | null {
  const h = r.heading;
  if (r.fix || !(r.extraTitle || r.skip)) return null;
  // An index's pages have their own Heading 1 already: each copy of this one is another.
  if (r.extraTitle && h.repeated && titled)
    return 'It repeats on each index page, which has its own Heading 1 already: give it a lower level.';
  if (r.extraTitle && h.repeated)
    return 'It repeats on this page, so each copy counts as another title. Give it a lower level, and the page a title shown once.';
  // The only title at another size: a lower level would leave that size without one, so the overlap is hidden instead.
  if (r.extraTitle && r.onlyTitleAt) return keepHint(r, r.onlyTitleAt);
  const n = wanted(r);
  // Rich text has Heading 3 and 4 subheadings only (Heading 2 in an article's text), set with the buttons above it.
  if (h.rich) {
    if (n === 3)
      return r.sharedLevel
        ? 'This text is shown more than once here, so choosing Heading 3 for its line changes every copy.'
        : 'Where this text is edited, put the cursor in its line and press Heading 3.';
    // Text can't reach Heading 2 itself: a Heading 2 above it settles the skip, with this one made 3 if it is deeper.
    return h.level > 3
      ? `Text holds only Heading 3 and 4 subheadings: add a Heading ${n} above it, then make it Heading 3.`
      : `Text holds only Heading 3 and 4 subheadings: add a Heading ${n} above this one instead.`;
  }
  // A section's Heading level that sets its heading and its items' titles together: what to choose there, and what
  // else it moves.
  if (g && outline) return groupFix(g, outline, r, stepShown) || groupReach(g, r);
  // An item's title follows its section's level, which has no row here while the section's heading is empty.
  if (h.levelFromSection && !h.levelSource)
    return `Its level is one below its section’s heading: set the section’s Heading level to Heading ${Math.max(n - 1, 1)} in the Inspector.`;
  if (!h.levelSource) return fixedWhy(h);
  if (!offered(r)) return `Its design doesn’t offer Heading ${n} here. Edit the component everywhere to allow it.`;
  return r.sharedLevel
    ? `Choose Heading ${n} in the Inspector. ${changesWith(r.sharedWith)}`
    : `Change it to Heading ${n} in the Inspector.`;
}

/** Why a flagged Heading 1 keeps its level, `only` being the sizes a lower one would leave without a title, and what to do instead. */
export function keepHint(r: OutlineRow, only: Size[]): string {
  const lead = r.onlyOnceChanged ? 'Once the other flagged Heading 1s are changed, a lower level' : 'A lower level';
  // In a collection's layout, the only title on some entries' pages: which one titles each is the author's to check.
  if (r.onlyForEntries)
    return `${lead} could leave some entries without a Heading 1${only.length < SIZES.length ? ` ${sizesText(only)}` : ''}, so keep it Heading 1. Check in Preview which heading titles each entry’s page.`;
  // Where it is another title: which of the two should title the page there is the author's to check, not hide blind.
  const both = (r.extraAt ?? r.heading.sizes ?? SIZES).filter((z) => !only.includes(z));
  return `${lead} could leave no Heading 1 ${sizesText(only)}, so keep it Heading 1${both.length ? `. Check in Preview which heading titles the page ${sizesText(both)}` : ''}.`;
}

/** What else changes with a level chosen once for several headings, named where it can be. */
function changesWith(others: string[] = []): string {
  const q = (words: string) => `“${words.length > 40 ? `${words.slice(0, 39).trimEnd()}…` : words}”`;
  if (others.length === 0) return 'Headings that share its setting change with it.';
  if (others.length === 1) return `${q(others[0])} changes with it.`;
  if (others.length === 2) return `${q(others[0])} and ${q(others[1])} change with it.`;
  return `${q(others[0])} and ${others.length - 1} other headings change with it.`;
}

/** Whether a flagged heading's level is changed in a field the Inspector can open with focus on it, so the row leads there. */
const editable = (state: ProjectState, r: OutlineRow) =>
  !r.fix &&
  !!(r.extraTitle || r.skip) &&
  !(r.extraTitle && r.heading.repeated) &&
  !(r.extraTitle && r.onlyTitleAt) &&
  !r.heading.rich &&
  offered(r) &&
  !!levelField(state, r.heading);

/** "A second Heading 1 and a heading that skips a level": the page's flagged headings, counted as headings. */
function diagnosis(rows: OutlineRow[], overlaps: readonly Size[]): string {
  const titles = rows.filter((r) => r.extraTitle).length;
  const skips = rows.filter((r) => r.skip && !r.extraTitle).length;
  // Shown together at some sizes only: where they are.
  const at = overlaps.length && overlaps.length < SIZES.length ? ` ${sizesText([...overlaps])}` : '';
  const parts = [
    titles ? (titles === 1 ? `a second Heading 1${at}` : `${titles} more Heading 1s${at}`) : '',
    skips ? (skips === 1 ? 'a heading that skips a level' : `${skips} headings that skip levels`) : ''
  ].filter(Boolean);
  const text = parts.join(' and ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** How the row standing for a selection that is no heading is marked: its badge, and what its name adds. */
const PLACE: Record<OutlinePlace['where'], { badge: string; name: string }> = {
  inside: { badge: 'In selection', name: 'First heading in the selection' },
  before: { badge: 'Before selection', name: 'Last heading before the selection' },
  near: { badge: 'Near selection', name: 'Heading near the selection' }
};

const rowSelector = (key: string) => `.outline-list .outline-row[data-heading="${CSS.escape(key)}"]`;

/**
 * The current page's headings as visitors' screen readers list them: each with its level and words, indented by
 * level, selectable, and flagged where the page has a second title or skips a level, with a one-step fix that changes
 * the level and never the look.
 *
 * The list is one tab stop, like the Layers tree beside it: the row focus is on (else the selected heading's or the
 * selection's place, else the first) takes Tab; ↑/↓/Home/End and typing a heading's first letters move between rows and select as they go;
 * and Tab from a focused row reaches its own next step before leaving the list.
 */
export function OutlinePanel({
  pageId,
  layout,
  id
}: {
  pageId: string;
  /** A collection's entry or index layout being edited, whose headings are listed instead of the page's. */
  layout?: OutlineOwner | null;
  /** For the Headings tab that shows it. */
  id?: string;
}) {
  const snap = useStore((s) => s.snapshot);
  const selection = useStore((s) => s.selection);
  const mode = useStore((s) => s.mode);
  const state = snap?.state;
  const layoutKind = layout?.kind;
  const layoutId = layout?.id;
  const outline = useMemo(() => {
    if (!state) return null;
    if (layoutKind && layoutId)
      return Object.hasOwn(state.collections ?? {}, layoutId) ? pageOutline(state, { kind: layoutKind, id: layoutId }) : null;
    return Object.hasOwn(state.pages, pageId) ? pageOutline(state, pageId) : null;
  }, [state, pageId, layoutKind, layoutId]);
  // The row focus is on while it is in the list; it takes Tab ahead of the selection, so Tab reaches its own fix.
  const [focused, setFocused] = useState<string | null>(null);
  // The row chosen here, with the selection it made: it stays the marked row only while that selection stands.
  const [picked, setPicked] = useState<{ key: string; selection: ElementRef } | null>(null);
  const uid = useId();
  const typed = useRef({ text: '', at: 0 });
  const listRef = useRef<HTMLOListElement>(null);
  // The selection already brought into view, and the row it was shown at.
  const revealed = useRef<{ selection: ElementRef; key: string } | null>(null);
  // Held (read-only, or the AI changing the site), nothing here can be fixed: why is said once on its own note, and no
  // warning promises a fix.
  const hold = useProjectBlock('change heading levels');
  const hidden = usePanelHidden();
  // The section setting in view here (#6256): its headings are marked on the page while it is. Set during render below,
  // once the chosen row is known, and shown by the effect after it.
  const scopeRef = useRef<{ key: string; refs: ElementRef[] } | null>(null);
  const shownScope = useRef<{ key: string; off: () => void } | null>(null);
  useEffect(() => {
    const want = scopeRef.current;
    if ((shownScope.current?.key ?? '') === (want?.key ?? '')) return;
    shownScope.current?.off();
    shownScope.current = want ? { key: want.key, off: showLevelScope('outline', want.refs) } : null;
  });
  useEffect(
    () => () => {
      shownScope.current?.off();
      shownScope.current = null;
    },
    []
  );
  // The selection's row comes into view as the outline opens and as the selection moves, as in Layers; focus stays
  // where it is. A row picked in the list is left where it is.
  useEffect(() => {
    const list = listRef.current;
    const row = list?.querySelector<HTMLElement>('.outline-row[aria-current]');
    const key = row?.dataset.heading;
    if (!list || !row || !key || !selection) {
      revealed.current = null;
      return;
    }
    if (revealed.current?.selection === selection && revealed.current.key === key) return;
    revealed.current = { selection, key };
    if (list.contains(document.activeElement)) return;
    const item = row.closest<HTMLElement>('.outline-item')!;
    const view = list.closest('.outline-view')!.getBoundingClientRect();
    const box = item.getBoundingClientRect();
    if (box.top >= view.top && box.bottom <= view.bottom) return;
    // A section's first heading opens the view, so the rest of its headings follow it down.
    item.scrollIntoView({ block: row.getAttribute('aria-current') === 'location' ? 'start' : 'nearest' });
  });
  scopeRef.current = null;
  if (!snap || !state || !outline) return null;
  const collectionName = layoutId ? state.collections[layoutId].settings.name : '';
  const subject = layoutId ? `${collectionName} ${layoutKind === 'archive' ? 'index layout' : 'layout'}` : state.pages[pageId].title;
  // Whether what the outline was made for is still the view: the same page, or the same layout open.
  const stillShown = () => {
    const now = getState();
    if (!layoutId) return now.pageId === pageId;
    return now.templateMode?.collectionId === layoutId && !!now.templateMode.archive === (layoutKind === 'archive');
  };
  const { rows, review, titleFix } = outline;
  // Read-only, or held while the AI changes the site: no level can be changed, so no fix is offered.
  const held = !!snap.readOnly || !!snap.aiBusy;
  const revision = snap.revision;

  /**
   * Show a flagged heading where its warning holds (#6079): a canvas at a size where it is hidden, or where it is no
   * second title, moves to the nearest size's preset first, so the selection that follows is revealed there. Only the
   * preview's width changes: no visibility rule and nothing in the project's history.
   */
  const showWarning = (r: OutlineRow) => {
    const preset = warningPreset(r, getState().viewport);
    if (preset) previewSize(preset, { revealSelection: false });
  };
  // Several headings can select one element (subheadings in one text): the row chosen here is the one marked current.
  // Chosen on purpose (a click, Go to warning), a flagged heading is shown where its warning holds; moving through the
  // rows by key leaves the width alone.
  const select = (r: OutlineRow, reveal = false) => {
    if (reveal) showWarning(r);
    const target = headingTarget(state, r.heading);
    setPicked({ key: r.key, selection: target });
    // Scrolled to on the page as Layers shows a layer, also when it is selected already and has scrolled away. Its
    // Inspector comes forward, unless the AI column shows: the heading is then what the AI's next message is about.
    const now = getState();
    setState({ mode: 'edit', selection: target, ...inspectUnlessAi(now), showSelection: now.showSelection + 1 });
  };
  /**
   * Edit a flagged heading's level where it is set: select it, and open the placement's field that sets it in the
   * Inspector with focus on it. A heading in rich text is changed in its text, which the row's hint says how.
   */
  const editLevel = (r: OutlineRow) => {
    const field = levelField(state, r.heading);
    if (!field) return;
    showWarning(r);
    // A heading a section's Heading level sets with others (#6256): the section, with the way back to this heading.
    const g = r.group ? outline.groups[r.group] : undefined;
    if (g) {
      // The section is the selection now, and the outline says so as it does for any selection; this heading is where
      // Back returns to, with focus on its row again. Its step is gone once the section is the selection, and focus with
      // it, so the row is no longer the one focus is on either.
      setPicked(null);
      setFocused(null);
      goToLevel(g, {
        ref: headingTarget(state, r.heading),
        words: headingWords(r.heading),
        restore: () => focusRow(r.key)
      });
      return;
    }
    // The placement whose field it is: the Inspector opens a field only on the placement selected.
    const target: ElementRef = { owner: field.owner, instancePath: [], nodeId: field.nodeId };
    setPicked({ key: r.key, selection: target });
    setState({
      mode: 'edit',
      selection: target,
      rightTab: 'inspect',
      dockOpen: true,
      showSelection: getState().showSelection + 1,
      inspectorFocus: { seq: Date.now(), at: Date.now(), opening: snap.workspaceKey, ...field }
    });
  };
  /**
   * Give a heading another level. Focus stays in the outline, on the same heading's row once it has its new level,
   * unless the edit did not land or another page is shown by then.
   */
  const setLevel = (row: OutlineRow, level: number) => {
    const h = row.heading;
    const ops = headingLevelOps(h, level);
    if (!ops) return;
    const key = row.key;
    void applyOps(ops, `Make “${headingWords(h)}” Heading ${level}`, undefined, revision).then((done) => {
      if (!done || !stillShown()) return;
      // Put back by the app, not moved there by the person: the row's tooltip stays shut.
      requestAnimationFrame(() => {
        const el = document.querySelector<HTMLElement>(rowSelector(key));
        if (el) quietFocus(el);
      });
    });
  };

  const flaggedRows = rows.filter((r) => r.extraTitle || r.skip);
  const flagged = flaggedRows.length;
  // Lead to the first heading to check: select it on the page, and put focus on its row with its next step below.
  const goToFirst = () => {
    const first = flaggedRows[0];
    if (!first) return;
    select(first, true);
    requestAnimationFrame(() => {
      const row = document.querySelector<HTMLElement>(rowSelector(first.key));
      row?.focus();
      // The heading with its next step below it.
      row?.closest('.outline-item')?.scrollIntoView({ block: 'nearest' });
    });
  };

  // The selected heading's row: the one picked here when it is among those that select it, else the first of them.
  const matching = rows.filter((r) => isSelectedHeading(state, r.heading, selection));
  // The row picked here stays marked while the selection it made stands, also when that is its placement (editLevel).
  const pickedRow = picked?.selection === selection ? rows.find((r) => r.key === picked.key) : undefined;
  // Only while that row still selects it, or its level field's placement (editLevel): an edit can move the row's heading.
  const stillPicked =
    pickedRow &&
    (sameRef(selection, headingTarget(state, pickedRow.heading)) ||
      (selection?.instancePath.length === 0 && levelField(state, pickedRow.heading)?.nodeId === selection.nodeId));
  const current = (stillPicked ? pickedRow : undefined) ?? matching[0];
  // A selection that is no heading is shown by the row it sits at, which does not select it.
  const of = { kind: layoutKind ?? ('page' as const), id: layoutId ?? pageId };
  const place = !current && selection ? selectionPlace(state, of, rows, selection) : null;
  // The one row that takes Tab: the one focus is on, else the selection's, else the first.
  const stop = (focused && rows.some((r) => r.key === focused) ? focused : null) ?? current?.key ?? place?.key ?? rows[0]?.key;
  // The section setting that chooses the chosen heading's level with others' (#6256): the heading focus is on, else the
  // selected one, else the section (or a part of it) selected on the page. Its headings are marked together here and
  // on the page, so what a change of it reaches is seen before it is made.
  const focusedRow = focused ? rows.find((r) => r.key === focused) : undefined;
  const activeGroup =
    (focusedRow?.group ? outline.groups[focusedRow.group] : undefined) ??
    (current?.group ? outline.groups[current.group] : undefined) ??
    (current ? null : selectionGroup(outline, selection));
  const scopeKeys = activeGroup ? [...(activeGroup.own ? [activeGroup.own] : []), ...activeGroup.items] : [];
  const scopeRefs = activeGroup && !hidden && mode !== 'preview' ? groupTargets(state, outline, activeGroup) : [];
  scopeRef.current = scopeRefs.length ? { key: JSON.stringify(scopeRefs), refs: scopeRefs } : null;

  const onListKey = (e: React.KeyboardEvent<HTMLOListElement>) => {
    const t = e.target as HTMLElement;
    if (!t.classList.contains('outline-row') || e.altKey || e.metaKey || e.ctrlKey) return;
    const at = rows.findIndex((r) => r.key === t.dataset.heading);
    if (at < 0) return;
    let to = -1;
    if (!e.shiftKey && (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Home' || e.key === 'End')) {
      to =
        e.key === 'Home'
          ? 0
          : e.key === 'End'
            ? rows.length - 1
            : Math.min(rows.length - 1, Math.max(0, at + (e.key === 'ArrowDown' ? 1 : -1)));
    } else if (e.key.length === 1 && (e.key !== ' ' || Date.now() - typed.current.at < 700)) {
      // Typing a heading's first letters jumps to the next one they start; a repeated letter cycles through them.
      const now = Date.now();
      const key = e.key.toLowerCase();
      let text = (now - typed.current.at < 700 ? typed.current.text : '') + key;
      // The same letter again steps to the next heading starting with it, as in Layers, rather than looking for "hh".
      if (text.length > 1 && [...text].every((c) => c === key)) text = key;
      typed.current = { text, at: now };
      const start = text.length === 1 ? at + 1 : at;
      const order = [...rows.slice(start), ...rows.slice(0, start)];
      const hit = order.find((r) => headingWords(r.heading).toLowerCase().startsWith(text));
      if (!hit) return;
      to = rows.indexOf(hit);
    } else return;
    e.preventDefault();
    if (to === at) return;
    const next = rows[to];
    select(next);
    const row = document.querySelector<HTMLElement>(rowSelector(next.key));
    row?.focus();
    // The whole heading, with its next step below it, comes into view once that step is shown.
    requestAnimationFrame(() => row?.closest('.outline-item')?.scrollIntoView({ block: 'nearest' }));
  };
  const onListBlur = (e: React.FocusEvent<HTMLOListElement>) => {
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setFocused(null);
  };

  // A subheading in text is styled by its level: the promise names it as the exception only where one is flagged, and
  // makes it the whole promise only where every flagged heading is one.
  // The missing title's change is one more the promise covers, never in text.
  const richFlags = flaggedRows.filter((r) => r.heading.rich).length;
  const promise = held
    ? ''
    : richFlags === 0
      ? 'Changing a level never changes how a heading looks.'
      : richFlags === flagged + (review.missingTitle ? 1 : 0)
        ? 'A subheading in text takes the look of its new level.'
        : 'Changing a level never changes how a heading looks, except a subheading in text.';
  const goTo =
    flagged > 0 ? (
      <button className="btn btn-sm outline-summary-action" onClick={goToFirst}>
        {flagged === 1 ? 'Go to warning' : 'Go to first warning'}
      </button>
    ) : null;
  // Titles shown at different sizes (a phone hero and a desktop one) are one at each size.
  const eachSize = review.titles.length > 1 ? ' at each screen size' : '';
  // A title missing at some sizes only: where it is missing.
  const gapsAt = review.titleGaps.length < SIZES.length ? ` ${sizesText([...review.titleGaps])}` : '';
  const summary = review.missingTitle ? (
    <div className="scope-note instance outline-check" role="note">
      <TriangleAlert aria-hidden="true" />
      <span className="grow">
        <strong>No main heading{gapsAt}.</strong> Screen readers have no Heading 1 to start from{gapsAt && ' there'}. {promise}
        {!titleFix &&
          !held &&
          rows.length > 0 &&
          (gapsAt
            ? ` Check in Preview which heading titles the page${gapsAt}: if none is a Heading 1, give it one shown only there.`
            : ' In the Inspector, choose Heading 1 for the heading that titles this page, or add a section that starts with a title.')}
        {flagged > 0 && ` The page also has ${diagnosis(rows, review.overlaps).replace(/^A/, 'a')}.`}
        {titleFix && !held ? (
          <button className="btn btn-sm outline-summary-action" onClick={() => setLevel(titleFix, 1)}>
            Make “{headingWords(titleFix.heading)}” Heading 1
          </button>
        ) : (
          goTo
        )}
      </span>
    </div>
  ) : flagged ? (
    <div className="scope-note instance outline-check" role="note">
      <TriangleAlert aria-hidden="true" />
      <span className="grow">
        <strong>{diagnosis(rows, review.overlaps)}.</strong> {promise}
        {goTo}
      </span>
    </div>
  ) : !review.titles.length && outline.uninspected ? (
    <div className="scope-note info" role="note">
      <Info aria-hidden="true" />
      <span className="grow">No Heading 1 is listed. Custom code on this page may show one; check the page in Preview.</span>
    </div>
  ) : !review.titles.length && rows.length > 0 && rows.every((r) => r.heading.owner.kind === 'shell') ? (
    <div className="scope-note info" role="note">
      <Info aria-hidden="true" />
      <span className="grow">
        <strong>No headings of its own yet.</strong> This page’s title should be its one Heading 1.
        {!held && (
          <button className="btn btn-sm outline-summary-action" onClick={openInsertSearch}>
            <Plus aria-hidden="true" /> Add sections
          </button>
        )}
      </span>
    </div>
  ) : review.titles.length || review.titled ? (
    <div className="scope-note info outline-ok" role="note">
      <CircleCheck aria-hidden="true" />
      {/* Custom code's headings are not read here: the verdict covers only those listed, and says so where it is read. */}
      <span className="grow">
        {outline.uninspected
          ? `One main heading${eachSize}, no skipped levels among those listed. Custom code isn’t read here: check it in Preview.`
          : `One main heading${eachSize}, no skipped levels.`}
      </span>
    </div>
  ) : null;

  // "Main heading" only tells the page's title apart where another Heading 1 could be taken for it.
  const titled = rows.some((r) => r.extraTitle);

  return (
    <div
      id={id}
      className="panel-body outline-view"
      {...(id ? { role: 'tabpanel', 'aria-labelledby': `${id}-tab` } : { role: 'region', 'aria-label': `Headings on ${subject}` })}
      tabIndex={-1}
      // Scrolled: the Layers | Headings band above draws its bottom edge, as it does over the Layers tree.
      onScroll={(e) => e.currentTarget.toggleAttribute('data-scrolled', e.currentTarget.scrollTop > 0)}
    >
      {/* A fix that settles the last flag changes the summary while focus stays on the row: it is announced. */}
      {/* Said by its own status, outside the summary's live region, so it is heard once. */}
      <BlockedStatus block={hold} lifted="You can change heading levels now." />
      {hold && <BlockedNote block={hold} live={false} className="outline-held" />}
      <div className="outline-summary" aria-live="polite">
        {summary}
      </div>
      {review.titled && (
        // An index's own Heading 1 (the collection's name), which the website shows above the layout's sections.
        <p className="muted outline-note outline-given">
          Each index page starts with its own Heading 1, the collection’s or category’s name, above this layout.
        </p>
      )}
      {rows.length === 0 ? (
        <div className="outline-empty">
          <p>
            {/* Code whose headings are not read may show the title (#6444), as the note above says: no Heading 1 is asked for on a guess. */}
            <strong>{outline.uninspected && !review.titled ? 'No headings listed.' : 'No headings yet.'}</strong>{' '}
            {outline.uninspected && !review.titled
              ? null
              : review.titled
                ? 'Start each section with a Heading 2.'
                : layoutId
                  ? 'Start with one Heading 1 as each page’s title (the entry’s title, say), then a Heading 2 for each section.'
                  : 'Start with one Heading 1 as the page’s title, then a Heading 2 for each section.'}
          </p>
          {!held && (
            <button className="btn btn-sm" onClick={openInsertSearch}>
              <Plus aria-hidden="true" /> Add sections
            </button>
          )}
        </div>
      ) : (
        <ol ref={listRef} className="outline-list" onKeyDown={onListKey} onBlur={onListBlur}>
          {rows.map((r, i) => {
            const h = r.heading;
            const flag = rowFlag(r);
            const prev = rows[i - 1]?.heading.owner;
            // Labels where the shared header's or footer's headings start, and where the page's own start after the header's.
            const group =
              h.owner.kind === 'shell'
                ? prev?.kind !== 'shell' || prev.id !== h.owner.id
                  ? WHERE[h.owner.id]
                  : null
                : prev?.kind === 'shell'
                  ? 'Page content'
                  : null;
            const words = headingWords(h);
            // The section setting that chooses this heading's level with others' (#6256), and whether it is the one in
            // view: its headings are then marked together, with a rule beside them.
            const g = r.group ? outline.groups[r.group] : undefined;
            const scoped = !!g && g === activeGroup;
            const scopeAt = scoped ? scopeKeys.indexOf(r.key) : -1;
            const scopeEdge =
              scopeAt < 0
                ? undefined
                : scopeKeys.length === 1
                  ? 'only'
                  : scopeAt === 0
                    ? 'start'
                    : scopeAt === scopeKeys.length - 1
                      ? 'end'
                      : 'mid';
            // A held project says why once, above the list, rather than offering edits on every row. A heading a
            // section's Heading level sets with others says so when chosen, flagged or not.
            const hint = held
              ? null
              : (flagHint(r, !!review.titled, g, outline, !g || !atSetting(g, selection)) ?? (g && !flag ? groupReach(g, r) : null));
            const shellName = h.owner.kind === 'shell' ? WHERE[h.owner.id] : null;
            const mainNote = r.title && titled ? 'Main heading' : null;
            const tab = r.key === stop ? 0 : -1;
            const isCurrent = r === current;
            const here = r.key === place?.key ? PLACE[place.where] : null;
            const hintId = hint ? `${uid}-hint-${i}` : undefined;
            // A subheading in text is styled by its level: its fix says so beside it, before it is pressed.
            const lookId = r.fix && h.rich ? `${uid}-look-${i}` : undefined;
            // The fix is a stop only while focus is on its heading, so Shift+Tab into the list reaches the heading first.
            const fixTab = focused === r.key ? 0 : -1;
            // What to do where no one-click fix exists is read on the heading chosen (selected, or focus on it), so a
            // resting outline stays a list of headings; the row is always described by it.
            const open = isCurrent || focused === r.key;
            // A flagged heading's way to its level field shows at rest; a grouped heading's only once chosen, and not
            // while its section is the selection, with its Heading level already in the Inspector.
            const inspect = !held && (g ? open && !atSetting(g, selection) && !!levelField(state, h) : editable(state, r));
            const showNext = !held && (!!r.fix || inspect || (!!hint && open));
            return (
              <li
                key={r.key}
                className={h.owner.kind === 'shell' ? 'shared' : undefined}
                style={{ '--level': h.level } as React.CSSProperties}
              >
                {/* Each of its rows says it is shared, so the label is for the eye only; it matches Layers' own. */}
                {group && (
                  <span className="outline-group" aria-hidden="true">
                    {h.owner.kind === 'page' ? <FileText /> : h.owner.id === 'header' ? <PanelTop /> : <PanelBottom />}
                    {group}
                  </span>
                )}
                <div className="outline-item" data-scope={scopeEdge}>
                  {/* The full words, which a long heading's row clamps, in its tooltip. */}
                  <Tooltip side="right" label={words} clipped>
                    <button
                      className={`outline-row${flag ? ' warn' : ''}`}
                      data-heading={r.key}
                      data-node={h.nodeId}
                      data-level={h.level}
                      tabIndex={tab}
                      aria-current={isCurrent ? 'true' : here ? 'location' : undefined}
                      aria-label={`Heading ${h.level}, ${words}${flag ? `. ${flag}` : mainNote ? `. ${mainNote}` : ''}${h.repeated && !r.extraTitle ? '. Shown more than once' : ''}${shellName ? `. ${shellName}` : ''}${g ? `. Level set by ${g.name}’s Heading level` : ''}${here ? `. ${here.name}` : ''}`}
                      aria-describedby={hintId}
                      onFocus={() => setFocused(r.key)}
                      onClick={() => select(r, true)}
                    >
                      <span className="outline-level" aria-hidden="true">
                        H{h.level}
                      </span>
                      <span className="outline-text">
                        <span className={`outline-words${h.text ? '' : ' empty'}`}>{words}</span>
                        {/* What the heading is flagged for, or the page's title among several: a quiet line under its words. */}
                        {(flag || mainNote) && (
                          <span className={`outline-state${flag ? ' warn' : ''}`} aria-hidden="true">
                            {flag && <TriangleAlert />}
                            {unbroken(flag ?? mainNote ?? '')}
                          </span>
                        )}
                        {here && (
                          <span className="badge outline-here" aria-hidden="true">
                            {here.badge}
                          </span>
                        )}
                      </span>
                    </button>
                  </Tooltip>
                  {!held && (r.fix || hint) && (
                    <div className="outline-next" hidden={!showNext}>
                      {r.fix && (
                        <Tooltip
                          side="right"
                          state={
                            h.rich
                              ? 'Changes the subheading in its text, which takes that level’s look.'
                              : 'Changes the heading’s level in the page outline. It looks the same.'
                          }
                          silent={!!lookId}
                        >
                          <button
                            className="btn btn-sm"
                            tabIndex={fixTab}
                            aria-label={`Make Heading ${r.fix}: ${words}`}
                            aria-describedby={lookId}
                            onClick={() => setLevel(r, r.fix!)}
                          >
                            Make Heading {r.fix}
                          </button>
                        </Tooltip>
                      )}
                      {lookId && (
                        <span className="outline-hint" id={lookId}>
                          This changes how it looks.
                        </span>
                      )}
                      {inspect && (
                        // What to choose there is read under the chosen heading, and on this button from rest.
                        <Tooltip side="right" state={hint ?? undefined} silent={open || !hint}>
                          <button
                            className="btn btn-sm"
                            tabIndex={fixTab}
                            aria-label={g ? undefined : `Open in Inspector: ${words}`}
                            aria-describedby={hint ? hintId : undefined}
                            onClick={() => editLevel(r)}
                          >
                            {g ? `${r.extraTitle && r.onlyTitleAt ? 'View' : 'Change'} in ${g.name}` : 'Open in Inspector'}
                          </button>
                        </Tooltip>
                      )}
                      {hint && (
                        <span className="outline-hint" id={hintId} hidden={!open}>
                          {unbroken(hint)}
                        </span>
                      )}
                    </div>
                  )}
                </div>
              </li>
            );
          })}
        </ol>
      )}
      {outline.uninspected && <p className="muted outline-note">Headings inside custom code components are not listed here.</p>}
    </div>
  );
}
