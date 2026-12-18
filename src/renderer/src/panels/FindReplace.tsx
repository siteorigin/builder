import { useEffect, useId, useMemo, useRef, useState, type InputHTMLAttributes, type KeyboardEvent } from 'react';
import {
  ArrowRight,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  CircleAlert,
  CircleCheck,
  FileText,
  Globe,
  Link2,
  ListChecks,
  ListX,
  Lock,
  Newspaper,
  PanelBottom,
  PanelRightOpen,
  PanelTop,
  Phone,
  Replace,
  Search,
  SearchX,
  Undo2,
  UserRound
} from 'lucide-react';
import { Facts, Modal, openSection } from '../components/ui';
import { BlockedNote, BlockedStatus, projectBlock, type Blocked } from '../components/BlockedNote';
import { api, commitOps, getState, setState, toast, trackHistory, undoAction, undoAvailable, useStore, type PostTextAt } from '../store';
import { editIndexPage, openLayout, pageOutOfSight, selectPage, showArchiveLayout } from '../lib/actions';
import { openEditorDestination, openEntryField } from '../lib/open-destination';
import { copyEditableTablesOf, copyEditing, copyGrant } from '../lib/copy-only';
import { guestReaches, guestReachesOwner, remoteLeftTabs, viewRole } from '../lib/remote-session';
import type { GuestRole } from '@shared/live/limits';
import type { ProjectState } from '@shared/types';
import {
  contentTarget,
  entryHolds,
  entryTarget,
  entryTextAt,
  literalResult,
  partKey,
  placeKey,
  placeQualifiers,
  type ContactEntry,
  type ContentChange,
  type ContentField,
  type ContentMatch
} from '@shared/find-content';
import { pageShowing, pagesShowing, shellCollections, shellReachWords } from '@shared/page-shell';
import { SAMPLE_CONTACT_VALUES, type SampleContactKind } from '@shared/sample-contact';
import { refKey, type ElementRef } from '@shared/types';
import { Tooltip } from '../components/Tooltip';
import { findSiteContent, type SiteFind } from '../lib/project-worker/queries/find-content';
import { callKey, reviewReplace } from '../lib/project-worker/queries/plan-replace';
import { sameProject, stillHeld, useProjectAnswer, useShownProject } from '../lib/project-worker/use-answer';
import './FindReplace.css';

/** The reveal waiting for the inspector, so a newer one replaces it. */
let pendingReveal = 0;

/**
 * Runs `found` once `find` sees its element, checking each frame for about a second. It stops when a newer reveal
 * starts or the selection moves on, so it never focuses a field of something the author has since chosen.
 */
function whenShown(
  selection: ElementRef,
  find: () => HTMLElement | null | undefined,
  found: (el: HTMLElement) => void,
  onTick?: (frame: number) => void
) {
  const token = ++pendingReveal;
  const key = refKey(selection);
  let frame = 0;
  const tick = () => {
    const now = getState().selection;
    if (token !== pendingReveal || !now || refKey(now) !== key) return;
    const el = find();
    if (el) return found(el);
    onTick?.(frame);
    if (++frame < 60) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

const panel = () => document.getElementById('dock-panel-inspect');
/** The control to type in for a field: its text box (a link's address, not its kind), else its first control. */
const controlIn = (el: Element | null | undefined) =>
  el?.querySelector<HTMLElement>('input:not([type="checkbox"]):not([type="radio"]), textarea, [contenteditable="true"]') ??
  el?.querySelector<HTMLElement>('select, input, button') ??
  null;
const anchor = (name: string) => `[data-field="${CSS.escape(name)}"]`;

/**
 * Show where a match is: its page (for the shared header and footer, the page on screen when it shows them), the
 * element in the inspector with its Content open, and the field itself, focused. A list item's field the selection
 * alone does not show (a code component's) is opened in its list. An entry's title, excerpt or text opens in the writer,
 * at the words when `text` names them, once the post open there is saved: the promise says whether it did (the dialog
 * stays open when it did not).
 */
export function openContentMatch(field: ContentField, text?: PostTextAt): Promise<boolean> | void {
  const s = getState();
  const state = s.snapshot?.state;
  if (!state) return;
  // A live session's guest is never taken where its editor can't go: the dialog stays, and says so.
  const role = viewRole(s);
  if (role && !guestOpens(state, field, role)) return toast(GUEST_CANT_OPEN, 'info');
  if (field.entry) {
    const at = entryTarget(state, field);
    if (!at) return toast('That entry is no longer on the site.', 'error');
    return openEntryField(at.collectionId, at.entryId, at.field, at.picture, text, at.valueName, !!field.alt, at.row);
  }
  // The site's details open in Site settings, a page's search settings in its Search & sharing, each at the field.
  if (field.destination) return openEditorDestination(field.destination);
  const target = contentTarget(state, field, s.pageId);
  if (!target) return toast('That content is no longer on the site.', 'error');
  if (target.layout) {
    // A shared part only a collection's pages show opens on that collection's layout (#6351), brought in front of
    // whatever covers the canvas. Content mode holds layouts back and says so: Find then stays open on its results.
    const { collectionId, archive } = target.layout;
    const entryId = (s.templateMode?.collectionId === collectionId && s.templateMode.entryId) || undefined;
    if (archive ? !showArchiveLayout(collectionId) && !editIndexPage(collectionId) : !openLayout(collectionId, entryId))
      return s.snapshot?.readOnly ? toast('Only a collection’s index shows this, and it can’t be opened here.', 'info') : undefined;
    if (getState().modal) setState({ modal: null });
  } else {
    if (s.modal) setState({ modal: null });
    if (target.pageId && pageOutOfSight(s, target.pageId)) selectPage(target.pageId);
  }
  setState({ mode: 'edit', selection: target.selection, rightTab: 'inspect', dockOpen: true });
  // Content may have been closed: open it once the new selection's inspector is there (and again, in case it was late).
  // A copy editor's Inspector is its own, with one Content section for whatever it selects.
  const section = copyGrant(s.snapshot) ? 'copy-content' : target.section;
  const openContent = (frame: number) => (frame === 1 || frame === 12) && openSection(section);
  const { reveal, focus, table } = target;
  // A copy editor's Inspector shows only a table the host grants it (#3458): for any other, the element is selected, and that is all.
  const grant = copyGrant(s.snapshot);
  if (table && grant && !copyEditableTablesOf(state, grant, target.selection).includes(table.prop)) return;
  if (table) {
    // A cell's value in the grid opens its row with the cell's field focused; a column's name is in the Columns list.
    const at = () => {
      const editor = panel()?.querySelector(`[data-table="${CSS.escape(table.prop)}"]`);
      return table.rowId
        ? editor?.querySelector<HTMLElement>(`td[data-cell="${CSS.escape(`${table.rowId} ${table.columnId}`)}"]`)
        : controlIn(editor?.querySelector(`[data-column="${CSS.escape(table.columnId)}"]`));
    };
    whenShown(
      target.selection,
      () => at() ?? undefined,
      (el) => (table.rowId ? el.click() : el.focus()),
      openContent
    );
    return;
  }
  if (!reveal) {
    if (focus)
      whenShown(
        target.selection,
        () => controlIn(panel()?.querySelector(anchor(focus))),
        (el) => el.focus(),
        openContent
      );
    else
      whenShown(
        target.selection,
        () => (openSection(section), panel()),
        () => undefined
      );
    return;
  }
  const list = () => panel()?.querySelector<HTMLElement>(`[data-list="${CSS.escape(reveal.prop)}"]`);
  whenShown(
    target.selection,
    () => list()?.querySelector<HTMLElement>(`#list-head-${CSS.escape(reveal.itemId!)}`),
    (head) => {
      if (head.getAttribute('aria-expanded') !== 'true') head.click();
      whenShown(
        target.selection,
        () => {
          const body = list()?.querySelector(`#list-item-${CSS.escape(reveal.itemId!)}`);
          return controlIn(reveal.field ? body?.querySelector(anchor(reveal.field)) : body);
        },
        (el) => el.focus()
      );
    },
    openContent
  );
}

const GUEST_CANT_OPEN = 'Only the host can open this. Ask them to change it.';

/**
 * Whether a live session's guest holding `role` can be shown where a field is changed: in the post writer for a role
 * with the Content view (#2187), never the site's details, a page's search settings where its editor has them, and an
 * element on a page or the shared parts.
 */
function guestOpens(state: ProjectState, field: ContentField, role: GuestRole): boolean {
  if (field.entry) return remoteLeftTabs(role).has('posts') && !field.entry.synced;
  // The site's details show in Site styles, but saving them there is the host's: Open would lead to fields that fail.
  if (field.setting?.kind === 'site' || field.setting?.kind === 'identity') return false;
  // A version of a shared part only a collection's pages show is in a layout, which is the host's (#6351).
  if (field.owner.kind === 'shell' && !pageShowing(state, field.owner.id, undefined, field.nodeId)) return false;
  if (field.destination) return guestReaches(field.destination, role, state);
  return field.owner.kind !== 'site' && field.owner.kind !== 'entry' && guestReachesOwner(state, field.owner);
}

/** `projectBlock` for Find and replace: the project's read-only hold, but for a copy editor while it can edit. */
function useFindBlock(action: string): Blocked | null {
  const readOnly = useStore((s) => (copyEditing(s.snapshot) ? null : (s.snapshot?.readOnly?.reason ?? null)));
  const aiBusy = useStore((s) => !!s.snapshot?.aiBusy);
  const runStatus = useStore((s) => s.runStatus);
  return projectBlock({ readOnly: readOnly === null ? null : { reason: readOnly }, aiBusy }, action, runStatus);
}

/** A short fingerprint of text (53-bit cyrb53): equal text, equal fingerprint; different text, almost never. */
function fingerprint(t: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < t.length; i++) {
    const c = t.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return `${t.length}:${(4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36)}`;
}

/** Whether an entry's match cannot be changed in the editor at all: it is synced from a source, or in text the writer cannot show. */
const readOnlyEntry = (m: ContentMatch) => !!m.field.held || !!m.field.entry?.synced || !!m.field.entry?.unreadable;

/** Why a group's held matches are held: "2 read-only" (a synced entry, or text the writer cannot show), "1 needs the writer" or "3 need the inspector". */
function lockedSay(g: { entry: boolean; matches: ContentMatch[] }, locked: number | 'all'): string {
  const held = g.matches.filter((m) => m.blocked);
  if (held.every((m) => m.hostOnly)) return `${locked} for the host only`;
  if (held.every(readOnlyEntry)) return `${locked} read-only`;
  return `${locked} ${locked === 1 ? 'needs' : 'need'} the ${g.entry ? 'writer' : 'inspector'}`;
}

/** Where a field is shown: on its own page, on every page that shows the shared header or footer, or an entry's. */
function reach(f: ContentField): string {
  if (f.entry) {
    const state = [f.entry.draft && 'draft', f.entry.synced && 'synced'].filter(Boolean).join(', ');
    return `${f.section} entry${state ? ` (${state})` : ''}`;
  }
  if (f.setting?.kind === 'author') return 'Every post crediting them';
  if (f.owner.kind === 'site') return 'Whole site';
  if (f.owner.kind === 'template') return 'Every entry’s page';
  if (f.owner.kind === 'archive') return 'Index and category pages';
  if (f.sharedPages === undefined) return 'This page only';
  return `Shared ${f.owner.id} on ${shellReachWords(f.sharedPages, f.sharedCollections)}`;
}

interface MatchGroup {
  key: string;
  where: string;
  reach: string;
  shared: boolean;
  /** A collection entry's title, excerpt and text. */
  entry: boolean;
  /** A collection's shared entry or archive layout. */
  layout?: boolean;
  /** The site's name and default description. */
  site: boolean;
  /** An author of the site's directory: their name, role and bio (#4332). */
  author: boolean;
  shell?: string;
  /** For a shared part: how many pages show it. */
  pages?: number;
  /** For a shared part: the collections whose pages show it too. */
  collections?: string[];
  matches: ContentMatch[];
}

/** The result groups: the site's details, then one per page, shared part or entry, in reading order. */
function groupsOf(matches: ContentMatch[]): MatchGroup[] {
  const out = new Map<string, MatchGroup>();
  for (const m of matches) {
    const key = placeKey(m.field);
    const shared = m.field.sharedPages !== undefined;
    const g = out.get(key) ?? {
      key,
      where: m.field.where,
      reach: reach(m.field),
      shared,
      entry: !!m.field.entry,
      author: m.field.setting?.kind === 'author',
      site: m.field.owner.kind === 'site' && m.field.setting?.kind !== 'author',
      layout: m.field.owner.kind === 'template' || m.field.owner.kind === 'archive',
      ...(shared ? { shell: m.field.owner.id, pages: m.field.sharedPages, collections: m.field.sharedCollections ?? [] } : {}),
      matches: []
    };
    // Each language's own version of a shared part reaches its own collections: the group reaches them all.
    for (const c of m.field.sharedCollections ?? []) if (g.collections && !g.collections.includes(c)) g.collections = [...g.collections, c];
    if (g.shared) g.reach = reach({ ...m.field, sharedCollections: g.collections });
    g.matches.push(m);
    out.set(key, g);
  }
  return [...out.values()];
}

/** Whether the header's and the footer's matches reach the same collections. */
const sameCollections = ([a, b]: MatchGroup[]) => a.collections?.join('\n') === b.collections?.join('\n');

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const clip = (t: string, max = 90) => (t.length > max ? `${t.slice(0, max).replace(/\s+\S*$/, '')}…` : t);
const matchCount = (n: number) => plural(n, 'match', 'matches');

/** A list in words: "a", "a and b", "a, b and c". */
const listed = (items: string[]) =>
  items.length > 1 ? `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}` : (items[0] ?? '');

/**
 * Where the matches are, in words: "on 3 pages, 2 entries, the shared footer and the site details", with how far a
 * shared part reaches if asked. `namePages` names up to three pages instead of counting them ("on the Home and
 * Contact pages"), for a receipt that says where a change landed.
 */
function placesText(groups: MatchGroup[], withReach = false, samePages = false, namePages = false): string {
  const pageGroups = groups.filter((g) => !g.shared && !g.entry && !g.site && !g.author && !g.layout);
  const pages = pageGroups.length;
  const layouts = groups.filter((g) => g.layout).length;
  const entries = groups.filter((g) => g.entry).length;
  const authors = groups.filter((g) => g.author).length;
  const site = groups.some((g) => g.site);
  const shared = groups.filter((g) => g.shared);
  const reachOf = (g: MatchGroup) => (withReach ? ` (shown on ${shellReachWords(g.pages ?? 0, g.collections)})` : '');
  // The header and footer read as one place only when they show on the same pages.
  const sharedPlaces =
    shared.length === 2 && samePages && sameCollections(shared)
      ? [`the shared header and footer${reachOf(shared[0])}`]
      : shared.map((g) => `the shared ${g.shell}${reachOf(g)}`);
  const pagePlace =
    namePages && pages <= 3
      ? `the ${listed(pageGroups.map((g) => clip(g.where, 48)))} ${pages === 1 ? 'page' : 'pages'}`
      : plural(pages, 'page');
  const places = [
    ...(pages ? [pagePlace] : []),
    ...(entries ? [plural(entries, 'entry', 'entries')] : []),
    ...(layouts ? [plural(layouts, 'collection layout')] : []),
    ...sharedPlaces,
    ...(authors ? [plural(authors, 'author')] : []),
    ...(site ? ['the site details'] : [])
  ];
  return `${pages || entries ? 'on' : 'in'} ${listed(places)}`;
}

/** A field's path inside its group, without repeating the group or the section. */
function pathOf(f: ContentField): string {
  if (f.section === f.where || f.label === f.section || f.label.startsWith(`${f.section} › `)) return f.label;
  return `${f.section} › ${f.label}`;
}

/** The one run of words a match sits in: a list's lines count as one field, any other field's parts each as their own. */
const partOf = (m: ContentMatch) => (!m.field.rich && Array.isArray(m.field.value) ? m.field.key : `${m.field.key}\u0000${m.part}`);

/** The words around a match, starting and ending on whole words. */
const fromWord = (t: string) => t.replace(/^…\S*\s+/, '…');
const toWord = (t: string) => t.replace(/\s+\S*…$/, '…');

/**
 * What a removal leaves, said where the words were: the whole field when it is short, otherwise the words either side
 * of the join, so the line shows the seam rather than the field's unchanged opening.
 */
function leavesAround(result: string, before: string, max = 90, joinAt?: number): string {
  const flat = result.replace(/\s+/g, ' ').trim();
  if (flat.length <= max) return flat;
  // Where the words were, in the field as it will read: from the match's own place when that is known, so a phrase that
  // also comes earlier in the field never moves the window there.
  let join: number;
  if (joinAt !== undefined) join = Math.min(flat.length, result.slice(0, joinAt).replace(/\s+/g, ' ').trimStart().length);
  else {
    const tail = before.replace(/^…/, '').replace(/\s+/g, ' ').trimStart().slice(-24);
    const at = tail ? flat.lastIndexOf(tail) : -1;
    if (at < 0) return clip(flat, max);
    join = at + tail.length;
  }
  const start = Math.max(0, Math.min(join - Math.floor(max / 2), flat.length - max));
  const end = Math.min(flat.length, start + max);
  let out = flat.slice(start, end);
  if (start > 0) out = `…${out.replace(/^\S*\s+/, '')}`;
  if (end < flat.length) out = `${out.replace(/\s+\S*$/, '')}…`;
  return out;
}

/** Where Open takes a match, in words: the post writer, Authors, Site settings, the page's settings, or the page and the inspector. */
function opensIn(f: ContentField): string {
  if (f.entry) return 'the post writer';
  if (f.destination?.kind === 'author') return 'Authors';
  if (f.destination?.kind === 'site' || f.destination?.kind === 'siteSection') return 'Site settings';
  if (f.destination?.kind === 'pageSeo') return 'the page’s settings';
  return 'the inspector';
}

function Check({ mixed, ...props }: InputHTMLAttributes<HTMLInputElement> & { mixed?: boolean }) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = !!mixed;
  }, [mixed, props.checked]);
  return (
    <label className="find-check">
      <input ref={ref} type="checkbox" {...props} />
    </label>
  );
}

/** What a change leaves: the new words, or a plain "removed" when the replacement is empty. */
function Becomes({ to }: { to: string }) {
  return (
    <>
      <ArrowRight className="find-becomes" aria-hidden />
      {to ? (
        <>
          <span className="sr-only"> becomes </span>
          <ins>{to}</ins>
        </>
      ) : (
        <>
          <span className="sr-only"> </span>
          <span className="find-removed">removed</span>
        </>
      )}
    </>
  );
}

/** The match in its words; while reviewing, what it becomes. A removal is struck through in place, and what is left
 *  is spelled out below it, so a removal inside a word can't read as new words. */
function Excerpt({ m, preview, replacement, leaves }: { m: ContentMatch; preview: boolean; replacement: string; leaves?: string | null }) {
  const before = fromWord(m.before);
  const after = toWord(m.after);
  const removal = preview && !replacement;
  // The excerpt stands for the whole field only when neither end was cut.
  const left =
    leaves !== undefined ? leaves : before.startsWith('…') || after.endsWith('…') ? null : `${before}${after}`.replace(/\s+/g, ' ').trim();
  return (
    <>
      <span className="find-excerpt">
        {before}
        {preview ? (
          <>
            <del className={removal ? 'find-gone' : undefined}>{m.match}</del>
            {removal ? <span className="sr-only"> (removed) </span> : <Becomes to={replacement} />}
          </>
        ) : (
          <mark>{m.match}</mark>
        )}
        {after}
      </span>
      {removal && left !== null && <span className="find-note find-leaves">{left ? <>Leaves “{left}”</> : 'Leaves the field empty'}</span>}
    </>
  );
}

/** A field's path, quiet, with the field itself named last and a little stronger. */
function Path({ name }: { name: string }) {
  const parts = name.split(' › ');
  const field = parts.pop();
  return (
    <span className="find-path">
      {parts.map((p, i) => (
        <span key={i}>{p} › </span>
      ))}
      <span className="find-field">{field}</span>
    </span>
  );
}

/** A change elsewhere, by its place and field; a place that shares its title also says where it is. */
function ChangeRow({ c, at }: { c: ContentChange; at?: string }) {
  const { field } = c;
  // A header or footer's own fields leave its name to the path, unless it has to be told apart.
  const name = field.where !== field.section ? `${field.where} › ${pathOf(field)}` : at ? `${field.where} › ${field.label}` : field.label;
  return (
    <li className="find-match">
      <div className="grow find-match-text">
        <span className="find-where">
          {at && <span className="find-address">{at}</span>}
          <Path name={name} />
        </span>
        <span className="find-excerpt">
          <del>{c.before || 'Empty'}</del>
          <ArrowRight className="find-becomes" aria-hidden />
          <span className="sr-only"> becomes </span>
          <ins>{c.after || 'Empty'}</ins>
        </span>
      </div>
    </li>
  );
}

/**
 * A call link the chosen words leave dialling the old number (#6411): chosen, it dials the new one; held, or with no
 * one new number to dial, it says so and is opened instead.
 */
function CallRow({
  m,
  id,
  name,
  alike,
  chosen,
  busy,
  canOpen,
  onChoose,
  onOpen
}: {
  m: ContentMatch;
  id: string;
  name: string;
  /** Which one it is, where others read the same. */
  alike?: string;
  chosen: boolean;
  busy: boolean;
  canOpen: boolean;
  onChoose: (on: boolean) => void;
  onOpen: () => void;
}) {
  const held =
    m.blocked ?? (m.to === undefined ? 'The new words don’t show one phone number for it to call. Open it to change it.' : undefined);
  return (
    <li data-call={m.id} className={`find-match${held ? ' blocked' : chosen ? '' : ' off'}`}>
      {held ? (
        <span className="find-check find-lock">
          <Lock aria-hidden />
        </span>
      ) : (
        <Check aria-labelledby={id} checked={chosen} disabled={busy} onChange={(e) => onChoose(e.target.checked)} />
      )}
      <div className="grow find-match-text" id={id}>
        <span className="find-where">
          <Path name={name.replace(/ › (Destination|Link)$/, '')} />
          {alike && (
            <span className="find-nth">
              <span className="sr-only">, </span>
              {alike}
            </span>
          )}
          <span className="find-kind">
            <span className="sr-only">, </span>
            <Link2 aria-hidden /> Link address
          </span>
        </span>
        <span className="find-excerpt">
          {chosen && !held ? (
            <>
              <del>{m.match}</del>
              <Becomes to={m.to!} />
            </>
          ) : (
            <mark>{m.match}</mark>
          )}
        </span>
        {held && <span className="find-note find-locked">{held}</span>}
      </div>
      <Tooltip state={canOpen ? `Show it in ${opensIn(m.field)}` : GUEST_CANT_OPEN}>
        <button
          className="btn btn-sm btn-ghost"
          disabled={busy || !canOpen}
          aria-label={`Open ${name}${alike ? `, ${alike}` : ''}, in ${opensIn(m.field)}`}
          aria-describedby={canOpen ? id : undefined}
          onClick={onOpen}
        >
          <PanelRightOpen /> Open
        </button>
      </Tooltip>
    </li>
  );
}

/**
 * A label of a chosen call link that would still show the old number (#6815): chosen, it shows the number the link will
 * dial, keeping its other words; left out, it stays as it is; held, it says why and is opened instead.
 */
function LabelRow({
  m,
  id,
  name,
  alike,
  chosen,
  busy,
  canOpen,
  onChoose,
  onOpen
}: {
  m: ContentMatch;
  id: string;
  name: string;
  /** Which one it is, where others read the same. */
  alike?: string;
  chosen: boolean;
  busy: boolean;
  canOpen: boolean;
  onChoose: (on: boolean) => void;
  onOpen: () => void;
}) {
  const held = m.blocked ?? (m.to === undefined ? 'Open it to change the number it shows.' : undefined);
  return (
    <li data-label={m.id} className={`find-match${held ? ' blocked' : chosen ? '' : ' off'}`}>
      {held ? (
        <span className="find-check find-lock">
          <Lock aria-hidden />
        </span>
      ) : (
        <Check aria-labelledby={id} checked={chosen} disabled={busy} onChange={(e) => onChoose(e.target.checked)} />
      )}
      <div className="grow find-match-text" id={id}>
        <span className="find-where">
          <Path name={name} />
          {alike && (
            <span className="find-nth">
              <span className="sr-only">, </span>
              {alike}
            </span>
          )}
        </span>
        <Excerpt m={m} preview={chosen && !held} replacement={m.to ?? ''} leaves={null} />
        {held && <span className="find-note find-locked">{held}</span>}
      </div>
      <Tooltip state={canOpen ? `Show it in ${opensIn(m.field)}` : GUEST_CANT_OPEN}>
        <button
          className="btn btn-sm btn-ghost"
          disabled={busy || !canOpen}
          aria-label={`Open ${name}${alike ? `, ${alike}` : ''}, in ${opensIn(m.field)}`}
          aria-describedby={canOpen ? id : undefined}
          onClick={onOpen}
        >
          <PanelRightOpen /> Open
        </button>
      </Tooltip>
    </li>
  );
}

/** The author's choices for one search, and the matches they deliberately left out, which stay out as the search is refined. */
interface Picked {
  search: string;
  ids: Set<string>;
  out: Set<string>;
}

/** The call links left behind that the author chose to change with one search's matches, as callKey names them. */
interface PickedCalls {
  search: string;
  ids: Set<string>;
}

/** What the author had open when they went to look at a match, so coming back carries on from there. */
interface KeptSearch {
  workspaceKey: string;
  query: string;
  sample: SampleSearch | null;
  matchCase: boolean;
  wholeWord: boolean;
  replacement: string;
  replacing: boolean;
  touched: boolean;
  picked: Picked | null;
  calls: PickedCalls | null;
  labels: PickedCalls | null;
  finished: Finished | null;
  collapsed: Set<string>;
  /** The match they opened, shown again where they left it. */
  opened: string;
}
let kept: KeptSearch | null = null;

/** A search opened for one of the starter's sample contact details, and the words it was opened with. */
interface SampleSearch {
  /** The detail's group, by its key (SampleContactGroup.key): `email`, or `email:hello@harbourplumbing.example` for a kit's own. */
  key: string;
  query: string;
}

type Applied = NonNullable<Awaited<ReturnType<typeof commitOps>>>;
interface Finished {
  text: string;
  /** The search it was made from, so "no matches left" is said only of that search. */
  query: string;
  /** The whole search it was made from (with Match case), so Undo brings the review back only to that search. */
  search: string;
  /** The words replaced (each spelling, for a search that ignored case) and what replaced them, shown beside Undo. */
  from: string;
  /** Further spellings changed beyond the ones named. */
  more: number;
  to: string;
  /** Other fields the replacement changed with it (a link's label following its address). */
  also: number;
  /** Matches that were found but not changed: left out by the author, or needing the inspector. */
  leftOut: number;
  /** The old number as each call link left dialling it holds it (#6411), to search for: the words replaced never find them. */
  leftDialling: string[];
  result: Applied;
  phase: 'done' | 'undoing' | 'undone' | 'failed';
  /** The review it was made from, put back by Undo so a typo can be fixed and tried again. */
  review: { replacement: string; touched: boolean; picked: Picked | null; calls: PickedCalls | null; labels: PickedCalls | null };
}

/** What Find and replace searches, said the same way wherever the dialog says it. */
const SCOPE =
  'Search the words on every page, the shared header and footer, and each entry’s title, excerpt and text. Link addresses, the site’s name and description, the title and message of the holding or lock page while it is on, and search titles and descriptions are searched too.';

/** What a search for one of the starter's contact details finds, by its group's key (SampleSearch.key). */
function sampleNote(key: string): string {
  const [kind, ...rest] = key.split(':');
  // One the kit linked to itself is found only in the links that still send to it (#6416).
  if (rest.length)
    return kind === 'email'
      ? 'Every email link on the published website that still sends to the starter’s address.'
      : 'Every phone link on the published website that still dials the starter’s number.';
  return `Every place the published website shows the starter’s sample ${
    kind === 'email' ? 'email address' : kind === 'phone' ? 'phone number, as written and as its links dial it' : 'street address'
  }.`;
}

/** The catalogue's sample a search is for, by its group's key, or null: a kit's own detail is found in links alone. */
const sampleKind = (key: string | null): SampleContactKind | null => SAMPLE_CONTACT_VALUES.find((v) => v.kind === key)?.kind ?? null;
const SAMPLE_NAMES: Record<SampleContactKind, string> = { email: 'email address', phone: 'phone number', address: 'street address' };

/** What goes with a contact detail removed whole: "Removes the whole contact detail, with its label “Studio” and icon." */
function entryNote(e: ContactEntry): string {
  const parts = [e.label ? `label “${e.label}”` : '', e.icon ? 'icon' : '', e.link ? 'link' : ''].filter(Boolean);
  return `Removes the whole contact detail${parts.length ? `, with its ${listed(parts)}` : ''}.`;
}

/** A search as the dialog keys it: what it finds, and how. */
const searchKey = (f: SiteFind) => JSON.stringify([f.sample, f.query, f.matchCase, f.wholeWord]);

const mod = typeof navigator !== 'undefined' && /Mac/.test(navigator.platform) ? '⌘' : 'Ctrl+';

/**
 * `sample` opens the search for one of the starter's sample contact details (from the export's review): while the
 * search is the one it opened with, it finds that detail wherever the published website shows it, written in any
 * way and as its links dial it, so one replacement changes them all. Changing the search goes back to finding words.
 * `replace` opens it ready to replace (the review's "Replace everywhere…"), with focus in Replace with.
 */
export function FindReplaceModal({
  initial,
  sample: forSample,
  replace: forReplace
}: {
  initial?: string;
  sample?: string;
  replace?: boolean;
}) {
  const snap = useStore((s) => s.snapshot);
  // A live session's guest (#2189): the matches outside its role are held, and the places it can't go aren't offered.
  const role = useStore(viewRole);
  const grant = copyGrant(snap);
  // Back from looking at a match in the same project: the search, replacement and choices are as they were.
  const [resumed] = useState(() => (initial === undefined && kept?.workspaceKey === getState().snapshot?.workspaceKey ? kept : null));
  const [sample] = useState<SampleSearch | null>(() =>
    forSample && initial !== undefined ? { key: forSample, query: initial } : (resumed?.sample ?? null)
  );
  const [query, setQuery] = useState(initial ?? resumed?.query ?? '');
  const [matchCase, setMatchCase] = useState(resumed?.matchCase ?? false);
  const [wholeWord, setWholeWord] = useState(resumed?.wholeWord ?? false);
  const [replacement, setReplacement] = useState(resumed?.replacement ?? '');
  // A sample's "Replace everywhere…" lands ready to type the replacement; the picked matches follow once the search settles.
  const [openedToReplace] = useState(() => !!forReplace && forSample !== undefined && initial !== undefined && !resumed);
  const [replacing, setReplacing] = useState(resumed?.replacing ?? openedToReplace);
  // An empty replacement removes the words, so it counts only once the author has asked for that.
  const [touched, setTouched] = useState(resumed?.touched ?? false);
  // The matches the author chose, for one search. Opening the replace step fixes the choice, so a match the site
  // gains later (or one an edit moves) starts unticked.
  const [picked, setPicked] = useState<Picked | null>(resumed?.picked ?? null);
  // The call links chosen with them. None is until the author chooses it: replacing only the words stays what Replace does.
  const [pickedCalls, setPickedCalls] = useState<PickedCalls | null>(resumed?.calls ?? null);
  // The labels of chosen call links the author left out (#6815): every other one shows the new number with its link.
  const [labelsLeftOut, setLabelsLeftOut] = useState<PickedCalls | null>(resumed?.labels ?? null);
  const [collapsed, setCollapsed] = useState<Set<string>>(() => resumed?.collapsed ?? new Set());
  const [opened, setOpened] = useState(resumed?.opened ?? null);
  const [finished, setFinished] = useState<Finished | null>(resumed?.finished ?? null);
  const [busy, setBusy] = useState(false);
  const [applyFailed, setApplyFailed] = useState(false);
  // Once a search has started, the dialog keeps its full height for the rest of the session.
  const [expanded, setExpanded] = useState(() => !!resumed);
  const findRef = useRef<HTMLInputElement>(null);
  const replaceRef = useRef<HTMLInputElement>(null);
  /** An entry's Open waiting for the post writer to switch posts. */
  const entryOpening = useRef(false);
  const actionRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef('');
  const findId = useId();
  const replaceId = useId();
  const summaryId = useId();
  const errorId = useId();
  const state = snap?.state;
  // The project this render shows: every answer of the project worker is taken only for it.
  const shown = useShownProject();
  // The search as typed right now. The site is searched away from the editor's thread (#4299): the list shows the last
  // search answered, under "Searching…", until this one's matches come.
  const asked: SiteFind = {
    query,
    matchCase,
    wholeWord,
    sample: sample && query === sample.query ? sample.key : null,
    role: role ?? null,
    grant
  };
  // Blank words find nothing, without asking.
  const blank = !asked.sample && !query.trim();
  const findKey = JSON.stringify([searchKey(asked), asked.role, grant]);
  const [findAnswer, retryFind] = useProjectAnswer(findSiteContent, blank ? null : asked, findKey, shown);
  // Another opening's matches are never shown, and a blank search shows none.
  const answered = !blank && findAnswer && findAnswer.of.workspaceKey === shown?.workspaceKey ? findAnswer : null;
  const findCurrent = blank || (!!answered && answered.key === findKey && sameProject(answered.of, shown));
  const findFailed = findCurrent && !blank ? (answered?.failed ?? null) : null;
  // What the list shows: the search answered last (the one typed, once settled).
  const showing = blank || !answered ? asked : answered.input;
  const searched = showing.query;
  const sampleShown = !blank && !!showing.sample;
  // Removing one of the catalogue's samples takes the contact details that show only it whole (#6832).
  const removes = sampleShown ? sampleKind(showing.sample) : null;
  const matches = useMemo(() => (blank ? [] : (answered?.value?.matches ?? [])), [blank, answered]);
  const search = searchKey(showing);
  // The match opened last is marked only in the search it was opened from, and only until a replace changes the site.
  const openedIn = useRef(search);
  const recent = opened && search === openedIn.current ? opened : null;
  // The search as typed right now (not as last settled), so Undo and stale notes compare against what the author sees.
  const liveSearch = searchKey(asked);
  searchRef.current = liveSearch;
  // The list must show the search as typed, of the project as it is: Replace never applies the matches of a search
  // being replaced, or of a site that has changed since.
  const settled = findCurrent && !findFailed;
  // A choice holds for one match as the author saw it: if its field or its reach changes, it has to be made again.
  const shownOn = useMemo(
    () =>
      state
        ? {
            // A collection's pages show both parts (#6351): a choice made for them holds only while they still do.
            header: [...pagesShowing(state, 'header').map((p) => p.id), ...shellCollections(state, 'header').map((c) => c.id)].join(),
            footer: [...pagesShowing(state, 'footer').map((p) => p.id), ...shellCollections(state, 'footer').map((c) => c.id)].join()
          }
        : { header: '', footer: '' },
    [state]
  );
  const choiceKeys = useMemo(() => {
    // Each field's value as a short fingerprint, worked out once however many matches it holds: a long post's text can
    // hold thousands, and a key carrying the whole text for each would fill memory.
    const values = new Map<string, string>();
    const valueOf = (f: ContentField) => values.get(f.key) ?? values.set(f.key, fingerprint(JSON.stringify(f.value))).get(f.key)!;
    return new Map(
      matches.map((m) => [
        m.id,
        `${m.id}\u0001${m.field.owner.kind !== 'shell' ? '' : m.field.owner.id === 'footer' ? shownOn.footer : shownOn.header}\u0001${valueOf(m.field)}`
      ])
    );
  }, [matches, shownOn]);
  const keyOf = (m: ContentMatch) => choiceKeys.get(m.id) ?? m.id;
  const samePages = shownOn.header === shownOn.footer;
  const replaceableKeys = useMemo(() => matches.filter((m) => !m.blocked).map((m) => choiceKeys.get(m.id) ?? m.id), [matches, choiceKeys]);
  // A refined search keeps what the author left out: a match they unticked stays unticked while it is still found.
  const ticked = useMemo(
    () =>
      new Set(
        picked?.search === search ? replaceableKeys.filter((k) => picked.ids.has(k)) : replaceableKeys.filter((k) => !picked?.out.has(k))
      ),
    [picked, search, replaceableKeys]
  );
  const chosen = useMemo(
    () => matches.filter((m) => !m.blocked && ticked.has(choiceKeys.get(m.id) ?? m.id)),
    [matches, ticked, choiceKeys]
  );
  const needAnotherLook = picked?.search === search ? [...picked.ids].filter((k) => !replaceableKeys.includes(k)).length : 0;
  const preview = replacing && (touched || replacement !== '');
  // The review is dry-run by the project worker on the project the matches were found in, as this render shows it
  // (#4299); Replace applies exactly that, or nothing. With it come the links the project refuses to empty, each tried
  // alone, whether the rest would go through without them, and a guest's batch the host would refuse.
  const choiceKey = JSON.stringify([findKey, chosen.map((m) => m.id)]);
  const wantedCalls = useMemo(() => (pickedCalls?.search === search ? [...pickedCalls.ids].sort() : []), [pickedCalls, search]);
  const labelsOff = useMemo(() => (labelsLeftOut?.search === search ? [...labelsLeftOut.ids].sort() : []), [labelsLeftOut, search]);
  const reviewKey = settled && preview && chosen.length ? JSON.stringify([choiceKey, replacement, wantedCalls, labelsOff]) : null;
  const [reviewAnswer, retryReview] = useProjectAnswer(
    reviewReplace,
    reviewKey
      ? {
          chosen,
          replacement,
          listed: matches.filter((m) => m.kind === 'link').map(partKey),
          listedWords: matches.filter((m) => m.kind === 'text').map((m): [string, number, number] => [partKey(m), m.start, m.end]),
          calls: wantedCalls,
          labelsOff,
          sample: removes,
          role: role ?? null,
          grant
        }
      : null,
    reviewKey ?? '',
    shown
  );
  const reviewFor = (key: string | null) =>
    !!key && !!reviewAnswer && reviewAnswer.key === key && sameProject(reviewAnswer.of, shown) ? reviewAnswer : null;
  // The review of this very replacement: the only one Replace makes.
  const review = reviewFor(reviewKey);
  const reviewed = review && !review.failed ? review : null;
  const reviewFailed = review?.failed ?? null;
  // While the next replacement is dry-run, the one before it of the same choice stays on show, so the preview does not
  // blink at each letter typed. It is never the one made.
  const sameChoice = (key: string) => (JSON.parse(key) as [string, string, string[]])[0];
  const held =
    !review &&
    reviewKey &&
    reviewAnswer &&
    !reviewAnswer.failed &&
    sameProject(reviewAnswer.of, shown) &&
    sameChoice(reviewAnswer.key) === sameChoice(reviewKey)
      ? reviewAnswer
      : null;
  const onShow = reviewed ?? held;
  const plan = onShow?.value ? { ...onShow.value.plan, revision: onShow.of.revision, workspaceKey: onShow.of.workspaceKey } : null;
  // The call links the chosen words leave behind. The last ones stay on show while another choice of the same search is
  // checked, so the list below them does not jump as matches are ticked.
  const sameSearch = (key: string) => (JSON.parse(sameChoice(key)) as [string, string[]])[0] === findKey;
  const callsFrom =
    onShow ??
    (reviewKey && !review && reviewAnswer && !reviewAnswer.failed && sameProject(reviewAnswer.of, shown) && sameSearch(reviewAnswer.key)
      ? reviewAnswer
      : null);
  const calls = preview ? (callsFrom?.value?.calls ?? []) : [];
  const keyOfCall = (m: ContentMatch) => (state ? callKey(state, m) : m.id);
  const callOn = (m: ContentMatch) => !m.blocked && m.to !== undefined && wantedCalls.includes(keyOfCall(m));
  const callsFree = calls.filter((m) => !m.blocked && m.to !== undefined);
  const callsOn = calls.filter(callOn);
  const labels = preview ? (callsFrom?.value?.labels ?? []) : [];
  const labelOn = (m: ContentMatch) => !m.blocked && m.to !== undefined && !labelsOff.includes(keyOfCall(m));
  const labelsFree = labels.filter((m) => !m.blocked && m.to !== undefined);
  const labelsOn = labels.filter(labelOn);
  // A label is chosen or left out only on the review of the matches chosen now: one still on show from the choice before
  // may belong to a link no longer chosen.
  const labelsBusy = busy || !reviewed || finished?.phase === 'undoing';
  const refused = useMemo(() => new Set(onShow?.value?.refused ?? []), [onShow]);
  const groups = groupsOf(matches);
  const replaceable = matches.filter((m) => !m.blocked).length;
  // A synced entry's match is read-only: it changes at the source, not in the inspector. So is one in text the writer
  // cannot show.
  const syncedOnly = matches.filter((m) => m.blocked && !m.hostOnly && readOnlyEntry(m)).length;
  // Any other entry's held match (part of it linked, say) is changed in the post writer.
  const needWriter = matches.filter((m) => m.blocked && !m.hostOnly && m.field.entry && !readOnlyEntry(m)).length;
  // A live session's guest leaves what its role does not reach to the host.
  const hostOnly = matches.filter((m) => m.hostOnly).length;
  const needInspector = matches.length - replaceable - syncedOnly - needWriter - hostOnly;
  // A copy editor's project is read-only but for its words and pictures, which it changes here while it can edit.
  const readOnly = !!snap?.readOnly && !copyEditing(snap);
  const aiBusy = !!snap?.aiBusy;
  // Read-only or the AI at work holds every replacement: said once, on its own row above the buttons.
  const block = useFindBlock(matches.length === 1 ? 'replace it' : 'replace these');
  const undoBlock = useFindBlock('undo it');
  const inspectBlock = useFindBlock('change them in the inspector');
  // Where one field holds several matches, each row says which one it is.
  const nth = useMemo(() => {
    const seen = new Map<string, string[]>();
    for (const m of matches) {
      // A list's lines (opening periods) are one field: counted together.
      const k = partOf(m);
      const ids = seen.get(k);
      if (ids) ids.push(m.id);
      else seen.set(k, [m.id]);
    }
    const out = new Map<string, string>();
    for (const ids of seen.values()) if (ids.length > 1) ids.forEach((id, i) => out.set(id, `${i + 1} of ${ids.length} in this field`));
    return out;
  }, [matches]);
  // Two fields of one place that read the same (two sections alike) say which is which, in the order they come.
  const twin = useMemo(() => {
    const seen = new Map<string, string[]>();
    for (const m of matches) {
      const k = `${placeKey(m.field)}\u0000${m.kind}\u0000${pathOf(m.field)}`;
      const keys = seen.get(k) ?? [];
      if (!keys.includes(partOf(m))) keys.push(partOf(m));
      seen.set(k, keys);
    }
    const out = new Map<string, string>();
    for (const m of matches) {
      const keys = seen.get(`${placeKey(m.field)}\u0000${m.kind}\u0000${pathOf(m.field)}`)!;
      if (keys.length > 1) out.set(m.id, `${keys.indexOf(partOf(m)) + 1} of ${keys.length} with this name`);
    }
    return out;
  }, [matches]);

  useEffect(() => {
    kept = null;
  }, []);
  // Back from the inspector: the match that was opened is where the author left it, once its search is answered again.
  const scrolledBack = useRef(false);
  useEffect(() => {
    if (scrolledBack.current || !recent || !settled) return;
    scrolledBack.current = true;
    requestAnimationFrame(() =>
      listRef.current?.querySelector(`[data-match="${CSS.escape(recent)}"]`)?.scrollIntoView({ block: 'nearest' })
    );
  }, [recent, settled]);
  useEffect(() => {
    if (replacing && settled && picked?.search !== search)
      setPicked({ search, ids: new Set(replaceableKeys.filter((k) => !picked?.out.has(k))), out: picked?.out ?? new Set() });
  }, [replacing, settled, picked?.search, picked?.out, search, replaceableKeys]);
  // An update took away the row that had focus: keep the keyboard in the dialog.
  useEffect(() => {
    if (document.activeElement === document.body) findRef.current?.focus();
  }, [matches]);
  // A finished undo stops being news once the author moves on; a replacement keeps its Undo while they check it.
  useEffect(() => {
    setFinished((f) => (f && (f.phase === 'undone' || f.phase === 'failed') && f.search !== liveSearch ? null : f));
    setApplyFailed(false);
  }, [liveSearch]);
  // A new search needs its own decision to remove words: "remove these words" covers only the matches it was asked for.
  const removalFor = useRef(search);
  useEffect(() => {
    if (removalFor.current === search) return;
    removalFor.current = search;
    if (!replacement) setTouched(false);
  }, [search, replacement]);

  // What the plan really changes, per field: a chosen match outside it already reads as the replacement.
  const changedFields = useMemo(
    () => new Set((plan?.changes ?? []).filter((c) => !c.knockOn).map((c) => `${c.field.key}:${c.kind}`)),
    [plan]
  );
  const unchanged = (m: ContentMatch) =>
    !!plan && !plan.error && (!changedFields.has(`${m.field.key}:${m.kind}`) || (m.match === replacement && !/\s/.test(m.match)));
  const removing = preview && replacement === '';
  // Leaving the refused links out is offered only when what is left would really go through.
  const remainderOk = !!onShow?.value?.remainderOk;
  const canLeaveOutLinks = removing && !!plan?.error && refused.size > 0 && remainderOk;
  // The count is what will change: matches that already read this way, and links the project refuses to empty, are
  // never in it, whether or not leaving those links out would help.
  const hasRefused = removing && !!plan?.error && refused.size > 0;
  // The contact details a sample's removal takes whole, by each chosen match in them.
  const entries = removing ? (onShow?.value?.entries ?? []) : [];
  const entryOf = new Map(entries.flatMap((e) => e.matches.map((id) => [id, e] as const)));
  const entryWith = (f: ContentField) => entries.find((e) => entryHolds(e, f));
  const effective = plan && !plan.error ? chosen.filter((m) => !unchanged(m)).length : chosen.length - (hasRefused ? refused.size : 0);
  // What the action changes, as its button and the receipt say it: the matches, and the call links and labels chosen with them.
  const loose = effective - entryOf.size;
  const matchesGoing = listed(
    [entries.length ? plural(entries.length, 'contact detail') : '', loose > 0 || !entries.length ? matchCount(loose) : ''].filter(Boolean)
  );
  const actionCount = listed(
    [
      matchesGoing,
      callsOn.length ? plural(callsOn.length, 'call link') : '',
      labelsOn.length ? plural(labelsOn.length, 'label') : ''
    ].filter(Boolean)
  );
  const knockOns = plan && !plan.error ? plan.changes.filter((c) => c.knockOn) : [];
  // What goes with a contact detail removed whole is said on its own row.
  const alsoChanges = knockOns.filter((c) => !entryWith(c.field));
  // Places listed under one title say their addresses: in their heading, its checkbox and the jump strip alike.
  const addresses = state
    ? placeQualifiers(state, [
        ...matches.map((m) => m.field),
        ...alsoChanges.map((c) => c.field),
        ...calls.map((m) => m.field),
        ...labels.map((m) => m.field)
      ])
    : new Map<string, string>();
  const placeName = (g: MatchGroup) => (addresses.has(g.key) ? `${g.where}, ${addresses.get(g.key)}` : g.where);
  /** A call link's place and field, as its row names it. */
  const callName = ({ field }: ContentMatch) => {
    const at = addresses.get(placeKey(field));
    return field.where === field.section && !at ? field.label : `${field.where}${at ? `, ${at}` : ''} › ${pathOf(field)}`;
  };
  const knockOnFor = (m: ContentMatch) => knockOns.find((c) => c.field.key === m.field.key && c.kind === m.kind);
  const noteFor = (m: ContentMatch) => {
    const c = plan?.changes.find((x) => !x.knockOn && x.field.key === m.field.key && x.kind === m.kind);
    if (!c) return undefined;
    if (c.after === 'Not shown') return 'This field stops showing on the page.';
    if (c.after === 'No link') return 'This link will be removed.';
    if (c.after.endsWith('(spacing changed)')) return 'Only the spacing changes.';
    const literal = literalResult(m, chosen, replacement);
    if (literal === undefined) return undefined;
    const flat = (t: string) => t.replace(/\s+/g, ' ').trim();
    const differs = m.kind === 'text' ? flat(c.after) !== flat(literal) : !c.after.includes(flat(literal).replace(/^#/, ''));
    return differs ? `Will show as: ${c.after}` : undefined;
  };
  const verb = removing ? 'Remove' : 'Replace';
  // A guest's batch the host would refuse by its edits alone is not sent: the host refuses all of it, not just one.
  const guestRefusal = onShow?.value?.guestRefusal ?? null;
  const canReplace =
    !!plan &&
    !!reviewed &&
    settled &&
    !plan.error &&
    !guestRefusal &&
    plan.operations.length > 0 &&
    !busy &&
    !readOnly &&
    !aiBusy &&
    finished?.phase !== 'undoing';
  const undoTarget = finished ? undoAction(finished.result)?.undoes : undefined;
  const canUndo = !!undoTarget && undoAvailable(undoTarget, snap ?? null);
  // Matches only the inspector can change: while held they can still be opened, just not changed there.
  const inspectorOnly = matches.length > 0 && !replaceable && settled;
  // What a hold stops now: the replacement being chosen, the Undo of the one just made, or edits in the inspector.
  const footBlock = replacing
    ? inspectorOnly
      ? inspectBlock
      : block
    : finished?.phase === 'done' && canUndo
      ? undoBlock
      : inspectorOnly
        ? inspectBlock
        : null;
  const filled = expanded || !!query.trim() || !!finished;
  useEffect(() => {
    if (filled && !expanded) setExpanded(true);
  }, [filled, expanded]);

  /** Leaving the dialog with a replacement just made: its Undo moves to the toast, which can show it once this closes. */
  const handOffUndo = () => {
    if (finished?.phase === 'done' && canUndo) toast(finished.text, 'info', undoAction(finished.result));
  };
  const close = () => {
    if (busy) return;
    handOffUndo();
    setState({ modal: null });
  };
  /** Whether Open can show this match: anywhere on the host's own project, and where a guest's editor goes. */
  const opens = (m: ContentMatch) => !role || !state || guestOpens(state, m.field, role);
  const openMatch = (m: ContentMatch) => {
    // While an entry waits for the open post to save, another Open would be overtaken when that save lands.
    if (entryOpening.current) return;
    const opening = openContentMatch(m.field, entryTextAt(m));
    // An entry opens once the post open in the writer is saved; one that cannot be leaves the dialog as it is.
    if (opening) {
      entryOpening.current = true;
      return void opening.then((ok) => ok && openedMatch(m)).finally(() => (entryOpening.current = false));
    }
    // A match that has gone says so and leaves the dialog open, with nothing to hand over.
    if (getState().modal) return;
    openedMatch(m);
  };
  const openedMatch = (m: ContentMatch) => {
    handOffUndo();
    // A replacement's Undo has gone to the toast and the site may change in the inspector, so no receipt comes back.
    kept = snap?.workspaceKey
      ? {
          workspaceKey: snap.workspaceKey,
          query,
          sample,
          matchCase,
          wholeWord,
          replacement,
          replacing,
          touched,
          picked,
          calls: pickedCalls,
          labels: labelsLeftOut,
          finished: null,
          collapsed,
          opened: m.id
        }
      : null;
  };
  /** Tick or untick matches; an unticked one is remembered as left out, so refining the search does not bring it back. */
  const setMany = (list: ContentMatch[], on: boolean) => {
    const ids = new Set(ticked);
    const out = new Set(picked?.out);
    for (const m of list) {
      if (m.blocked) continue;
      const k = keyOf(m);
      if (on) {
        ids.add(k);
        out.delete(k);
      } else {
        ids.delete(k);
        out.add(k);
      }
    }
    setPicked({ search, ids, out });
    setFinished((f) => (f?.phase === 'undone' ? null : f));
    setApplyFailed(false);
  };
  /** Choose call links to change with the matches, or leave them as they are. */
  const setCalls = (list: ContentMatch[], on: boolean) => {
    const ids = new Set(wantedCalls);
    for (const m of list)
      if (on) ids.add(keyOfCall(m));
      else ids.delete(keyOfCall(m));
    setPickedCalls({ search, ids });
    setFinished((f) => (f?.phase === 'undone' ? null : f));
    setApplyFailed(false);
  };
  /** Leave labels as they are while their call links change, or change them with their links again. */
  const setLabels = (list: ContentMatch[], on: boolean) => {
    const ids = new Set(labelsOff);
    for (const m of list)
      if (on) ids.delete(keyOfCall(m));
      else ids.add(keyOfCall(m));
    setLabelsLeftOut({ search, ids });
    setFinished((f) => (f?.phase === 'undone' ? null : f));
    setApplyFailed(false);
  };
  const startReplacing = () => {
    setPicked({ search, ids: new Set(replaceableKeys), out: new Set() });
    setPickedCalls(null);
    setLabelsLeftOut(null);
    // Every chosen match is on show when the review opens: a group folded in Find would hide what is about to change.
    setCollapsed(new Set());
    setReplacing(true);
    requestAnimationFrame(() => replaceRef.current?.focus());
  };
  const replace = async () => {
    setOpened(null);
    if (!reviewed?.value || !canReplace) return;
    // Checked again as it is sent: the project the review was dry-run on must be the one the editor holds now, or
    // nothing goes. A change since brings a new search and a new review, made again before anything is replaced.
    if (!stillHeld(reviewed.of)) return;
    const { operations } = reviewed.value.plan;
    const { revision, workspaceKey } = reviewed.of;
    // The button disables itself while this runs, so the keyboard waits in the field.
    replaceRef.current?.focus();
    setBusy(true);
    setApplyFailed(false);
    setFinished((f) => (f?.phase === 'done' ? f : null));
    let done: Awaited<ReturnType<typeof commitOps>> = null;
    try {
      done = await commitOps(
        operations,
        removing ? `Remove “${searched.trim()}”` : `Replace “${searched.trim()}” with “${replacement}”`,
        undefined,
        revision
      );
    } finally {
      setBusy(false);
    }
    if (getState().snapshot?.workspaceKey !== workspaceKey) return;
    if (!done) {
      setApplyFailed(true);
      replaceRef.current?.focus();
      return;
    }
    const changed = chosen.filter((m) => !unchanged(m));
    const uncalled = calls.filter((m) => !callOn(m));
    const unlabelled = labels.filter((m) => !labelOn(m));
    const spellings = [...new Set(changed.map((m) => m.match))];
    setFinished({
      text: `${removing ? 'Removed' : 'Replaced'} ${actionCount} ${placesText(groupsOf([...changed, ...callsOn, ...labelsOn]), true, samePages, true)}.${
        uncalled.length
          ? ` ${uncalled.length === 1 ? '1 call link still dials' : `${uncalled.length} call links still dial`} the old number.`
          : ''
      }${
        unlabelled.length
          ? ` ${unlabelled.length === 1 ? '1 label still shows' : `${unlabelled.length} labels still show`} the old number.`
          : ''
      }`,
      query: searched.trim(),
      search,
      from: spellings.slice(0, 3).join(' / '),
      more: Math.max(0, spellings.length - 3),
      to: replacement,
      also: alsoChanges.length,
      leftOut: matches.filter((m) => !changed.includes(m) && !knockOnFor(m) && !entryWith(m.field)).length,
      leftDialling: [...new Set(uncalled.map((m) => m.match))],
      result: done,
      phase: 'done',
      review: { replacement, touched, picked, calls: pickedCalls, labels: labelsLeftOut }
    });
    // Done: what is left (matches left unticked, or ones the edit made) waits for a new choice.
    setReplacing(false);
    // The next batch starts from an empty replacement, so it can't commit the last one's words by accident.
    setReplacement('');
    setTouched(false);
    setPicked(null);
    setPickedCalls(null);
    setLabelsLeftOut(null);
    findRef.current?.focus();
  };
  const undo = async () => {
    const entryId = finished?.result.entryId;
    if (!finished || !entryId || undoBlock) return;
    findRef.current?.focus();
    setFinished({ ...finished, phase: 'undoing' });
    let ok = false;
    try {
      ok = (await trackHistory(() => api.project.undoEntry(entryId, finished.result.workspaceKey))).ok;
    } catch {
      ok = false;
    }
    setFinished((f) => f && { ...f, phase: ok ? 'undone' : 'failed' });
    // Undone while still on the same search: the review comes back as it was, so a typo can be fixed and tried again.
    if (ok && searchRef.current === finished.search) {
      setReplacement(finished.review.replacement);
      setTouched(finished.review.touched);
      setPicked(finished.review.picked);
      setPickedCalls(finished.review.calls);
      setLabelsLeftOut(finished.review.labels);
      setReplacing(true);
      requestAnimationFrame(() => replaceRef.current?.focus());
    } else findRef.current?.focus();
  };
  /** Enter in Find goes to the results (or on to the replacement); Enter in Replace with goes to the action. */
  const toResults = () => {
    const list = listRef.current;
    (
      list?.querySelector<HTMLElement>('ul:not([hidden]) .find-match :is(button, input):not(:disabled, [aria-disabled="true"])') ??
      list?.querySelector<HTMLElement>('.find-toggle') ??
      list?.querySelector<HTMLElement>('.find-empty button:not(:disabled)')
    )?.focus();
  };
  // Enter pressed while the search is still settling is honoured once the results it asked for are there, and only
  // those: words typed after it wait for an Enter of their own.
  const enterWaiting = useRef<string | null>(null);
  useEffect(() => {
    if (!settled || enterWaiting.current === null) return;
    const waited = enterWaiting.current === liveSearch;
    enterWaiting.current = null;
    if (waited && document.activeElement === findRef.current) requestAnimationFrame(toResults);
  }, [settled, matches, liveSearch]);
  const onFindKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'Enter' || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || e.nativeEvent.isComposing) return;
    e.preventDefault();
    if (replacing) return replaceRef.current?.focus();
    if (!settled) enterWaiting.current = liveSearch;
    else toResults();
  };
  const onReplaceKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'Enter' || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || e.nativeEvent.isComposing) return;
    e.preventDefault();
    if (canReplace) actionRef.current?.focus();
  };
  /** ⌘Enter anywhere in the dialog, header and footer included, takes the next step: review a replacement, then make it. */
  const nextStep = useRef<() => void>(() => undefined);
  nextStep.current = () => {
    if (replacing) void replace();
    else if (replaceable && settled && !busy && finished?.phase !== 'undoing') startReplacing();
  };
  useEffect(() => {
    const dialog = findRef.current?.closest<HTMLElement>('.modal');
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Enter' || !(e.metaKey || e.ctrlKey) || e.isComposing) return;
      e.preventDefault();
      nextStep.current();
    };
    dialog?.addEventListener('keydown', onKey);
    return () => dialog?.removeEventListener('keydown', onKey);
  }, []);

  const result = !finished
    ? ''
    : finished.phase === 'undone'
      ? finished.search === liveSearch
        ? 'Undone. The site is back as it was, and the review is below to try again.'
        : 'Undone. The site is back as it was.'
      : finished.phase === 'failed'
        ? 'That replacement could not be undone. History shows what changed since.'
        : finished.phase === 'undoing'
          ? 'Undoing…'
          : finished.text;
  const doneHere = (finished?.phase === 'done' || finished?.phase === 'undoing') && finished.search === search;
  const q = searched.trim();
  const empty = !!q && settled && !matches.length;
  // Nothing found with Match case on: how many it would find without it, so the way out is only offered when it leads somewhere.
  // The worker searched again without Match case when it found nothing with it.
  const caselessFound = empty ? answered?.value?.caseless : null;
  const caseless = caselessFound?.count ?? 0;
  const differIn = caselessFound?.capitalsOnly !== false ? 'capitals' : 'capitals or accents';
  // Left out means left as it is: an unticked match that changes anyway (it follows a chosen one) is not among them.
  const leftOut = matches.filter((m) => !m.blocked && !ticked.has(keyOf(m)) && !knockOnFor(m) && !entryWith(m.field)).length;
  const already = plan && !plan.error ? chosen.filter((m) => unchanged(m)).length : 0;
  const refusedCount = hasRefused ? refused.size : 0;
  // While reviewing, one account of the batch: everything found, then what happens to it.
  const facts = replacing
    ? [
        !replaceable
          ? ''
          : chosen.length < replaceable
            ? `${chosen.length} of ${replaceable} chosen`
            : replaceable > 1
              ? `All ${replaceable} chosen`
              : '1 chosen',
        // "4 of 5 chosen" already says one is left out, unless one of the unticked changes anyway.
        leftOut > 0 && chosen.length > 0 && leftOut !== replaceable - chosen.length
          ? `${leftOut} left as ${leftOut === 1 ? 'it is' : 'they are'}`
          : '',
        alsoChanges.length ? `also changes ${plural(alsoChanges.length, 'other field')}` : '',
        already ? `${already} already ${already === 1 ? 'reads' : 'read'} this way` : '',
        needInspector ? `${needInspector} ${needInspector === 1 ? 'needs' : 'need'} the inspector` : '',
        needWriter ? `${needWriter} ${needWriter === 1 ? 'needs' : 'need'} the writer` : '',
        syncedOnly ? `${syncedOnly} read-only` : '',
        hostOnly ? `${hostOnly} for the host only` : '',
        refusedCount ? `${plural(refusedCount, 'link')} ${refusedCount === 1 ? 'needs' : 'need'} an address` : '',
        needAnotherLook
          ? `the site changed, so ${needAnotherLook === 1 ? '1 choice needs' : `${needAnotherLook} choices need`} another look`
          : ''
      ].filter(Boolean)
    : [];
  const emptyHead = doneHere ? `No matches left for “${q}”.` : `Nothing on the site matches “${q}”.`;
  const summary = !q ? (
    SCOPE
  ) : findFailed ? (
    <>
      The site could not be searched: {findFailed}{' '}
      <button type="button" className="btn btn-sm" onClick={retryFind}>
        Try again
      </button>
    </>
  ) : !settled ? (
    'Searching…'
  ) : !matches.length ? (
    caseless && !doneHere ? (
      `${emptyHead} ${matchCount(caseless)} ${caseless === 1 ? 'differs' : 'differ'} only in ${differIn}.`
    ) : (
      emptyHead
    )
  ) : (
    <>
      {/* Where the matches are, then on a line of its own while reviewing, what happens to them. The reach of a shared
          part is said once the review is open by its badge and the footer, so the first line stays one line. */}
      <strong>{matchCount(matches.length)}</strong> {placesText(groups, !replacing, samePages)}.
      {facts.length > 0 && (
        <span className="find-facts">
          <Facts>
            {facts.map((f, i) => (
              <span key={f} className={`find-fact${i === 0 && replaceable ? ' find-fact-chosen' : ''}`}>
                {f}
              </span>
            ))}
          </Facts>
        </span>
      )}
    </>
  );
  const allCollapsed = groups.length > 0 && groups.every((g) => collapsed.has(g.key));

  /** Leave the links the project refuses to empty out of the batch, so the rest can go ahead. */
  const leaveOutLinks = () => {
    setMany(
      chosen.filter((m) => refused.has(m.id)),
      false
    );
    requestAnimationFrame(() => (actionRef.current && !actionRef.current.disabled ? actionRef.current : replaceRef.current)?.focus());
  };
  // The footer says what the action will do, or what it is waiting for.
  const sharedChosen =
    plan && !plan.error ? groupsOf([...chosen.filter((m) => !unchanged(m)), ...callsOn, ...labelsOn]).filter((g) => g.shared) : [];
  const inspectorHint = (
    <span className="find-foot-note">
      <Lock aria-hidden />
      {matches.every((m) => m.hostOnly)
        ? 'Only the host can change these.'
        : matches.every((m) => m.field.entry?.synced)
          ? 'These are synced from an external source. Change them there.'
          : !needInspector && needWriter
            ? 'Open each match to change it in the writer.'
            : !needInspector
              ? 'These can’t be changed here. Open each match to see why.'
              : inspectBlock
                ? 'Open each match to see it in the inspector.'
                : 'Open each match to change it in the inspector.'}
    </span>
  );
  const footNote = !replacing ? (
    inspectorOnly ? (
      inspectorHint
    ) : null
  ) : inspectorOnly ? (
    inspectorHint
  ) : block ? null : reviewFailed ? (
    <span className="find-foot-note find-foot-refused">
      <CircleAlert aria-hidden />
      The replacement could not be checked: {reviewFailed}{' '}
      <button type="button" className="btn btn-sm" onClick={retryReview}>
        Try again
      </button>
    </span>
  ) : guestRefusal ? (
    <span className="find-foot-note find-foot-refused">
      <CircleAlert aria-hidden />
      {guestRefusal} Leave that match out, or ask the host.
    </span>
  ) : replaceable && !chosen.length && settled ? (
    <span className="find-foot-note">Choose at least one match to {verb.toLowerCase()}.</span>
  ) : hasRefused && !canLeaveOutLinks ? (
    <span className="find-foot-note find-foot-refused">
      <CircleAlert aria-hidden />
      Type a new address for {refused.size === 1 ? 'this link' : `these ${refused.size} links`}.
    </span>
  ) : canLeaveOutLinks ? (
    // The way past the refusal is the button beside the one it unblocks; this says what that one will then do.
    <span className="find-foot-note">
      {matchesGoing} can be {removing ? 'removed' : 'replaced'} without {refused.size === 1 ? 'the link' : 'the links'}.
    </span>
  ) : plan && !plan.error && chosen.length && !effective ? (
    <span className="find-foot-note">
      <CircleCheck aria-hidden />
      Every chosen match already reads this way.
    </span>
  ) : sharedChosen.length ? (
    <span className="find-foot-note find-foot-shared">
      {sharedChosen.length === 1 && sharedChosen[0].shell === 'footer' ? <PanelBottom aria-hidden /> : <PanelTop aria-hidden />}
      {sharedChosen.length === 2 && samePages && sameCollections(sharedChosen)
        ? `Changes the shared header and footer on ${shellReachWords(sharedChosen[0].pages ?? 0, sharedChosen[0].collections)}.`
        : `Changes ${sharedChosen.map((g) => `the shared ${g.shell} on ${shellReachWords(g.pages ?? 0, g.collections)}`).join(' and ')}.`}
    </span>
  ) : null;
  const footId = `${summaryId}-foot`;
  // What the footer's status says as a hold lifts: only what can really be done then.
  const footLifted =
    inspectorOnly && !(!replacing && finished?.phase === 'done' && canUndo)
      ? 'You can change them in the inspector now.'
      : !replacing
        ? 'You can undo it now.'
        : plan && !plan.error && plan.operations.length > 0
          ? `You can ${verb.toLowerCase()} the chosen matches now.`
          : `${removing ? 'Removing' : 'Replacing'} is available again.`;
  // A long list gets a row of its places, so every page is one click away without scrolling past the first.
  const dense = settled && groups.length > 2 && (matches.length > 10 || groups.length > 6);
  const jumpTo = (key: string) => {
    setCollapsed((c) => {
      const next = new Set(c);
      next.delete(key);
      return next;
    });
    requestAnimationFrame(() => {
      const list = listRef.current;
      const section = list?.querySelector<HTMLElement>(`[data-group="${CSS.escape(key)}"]`);
      if (!list || !section) return;
      // Scrolled so the group's own heading is the one held at the top, not the previous group's.
      list.scrollTop += section.getBoundingClientRect().top - list.getBoundingClientRect().top - 12;
      section.querySelector<HTMLElement>('.find-toggle')?.focus({ preventScroll: true });
    });
  };

  return (
    <Modal
      title="Find and replace"
      icon={<Replace />}
      wide
      onClose={close}
      busy={busy}
      describedBy={`${summaryId}${footBlock ? ` ${footId}-held` : ''}`}
      footer={
        <>
          {footBlock && <BlockedNote block={footBlock} id={`${footId}-held`} live={false} className="foot-blocked" />}
          <BlockedStatus block={footBlock} lifted={footLifted} />
          <span className="grow find-foot" id={footId}>
            {footNote}
          </span>
          {replacing && canLeaveOutLinks && !block && (
            <button className="btn" onClick={leaveOutLinks}>
              Leave out {refused.size === 1 ? 'the link' : `the ${refused.size} links`}
            </button>
          )}
          <button className="btn" onClick={close} disabled={busy}>
            Close
          </button>
          {replacing ? (
            <Tooltip state={`${verb} the chosen matches. ${mod}↩ does it from anywhere in the dialog.`}>
              <button
                ref={actionRef}
                className="btn btn-primary"
                disabled={!canReplace}
                onClick={() => void replace()}
                aria-describedby={[block && `${footId}-held`, footNote && footId].filter(Boolean).join(' ') || undefined}
              >
                {busy ? (removing ? 'Removing…' : 'Replacing…') : `${verb} ${actionCount}`}
              </button>
            </Tooltip>
          ) : (
            <Tooltip state={`Choose matches and what replaces them. ${mod}↩ does it from anywhere in the dialog.`}>
              <button
                className="btn btn-primary"
                disabled={!replaceable || !settled || finished?.phase === 'undoing'}
                onClick={startReplacing}
                aria-describedby={footNote ? footId : undefined}
              >
                Replace…
              </button>
            </Tooltip>
          )}
        </>
      }
    >
      <div className={`col find-body${filled ? ' filled' : ''}${replacing ? ' replacing' : ''}`}>
        <div className="find-fields">
          <label className="find-label" htmlFor={findId}>
            Find
          </label>
          <input
            id={findId}
            ref={findRef}
            className="input find-input"
            autoFocus={!openedToReplace}
            value={query}
            readOnly={busy}
            placeholder="Words or an address, such as books@example.org"
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={onFindKey}
          />
          <div className="find-options">
            <label className="find-case">
              <input type="checkbox" checked={matchCase} disabled={sampleShown || busy} onChange={(e) => setMatchCase(e.target.checked)} />{' '}
              Match case
            </label>
            <label className="find-case">
              <input type="checkbox" checked={wholeWord} disabled={sampleShown || busy} onChange={(e) => setWholeWord(e.target.checked)} />{' '}
              Whole word
            </label>
          </div>
          {sampleShown && (
            <p className="find-hint" data-testid="find-sample-note">
              {sampleNote(sample!.key)} Change the search to find anything else.
            </p>
          )}
          {replacing && (
            <>
              <label className="find-label" htmlFor={replaceId}>
                Replace with
              </label>
              <input
                id={replaceId}
                ref={replaceRef}
                className="input find-input"
                data-autofocus={openedToReplace ? '' : undefined}
                value={replacement}
                readOnly={busy}
                placeholder={
                  touched
                    ? `Empty: the ${removes ? SAMPLE_NAMES[removes] : 'words'} will be removed`
                    : `The new ${removes ? SAMPLE_NAMES[removes] : 'words'}`
                }
                aria-invalid={!!plan?.error}
                aria-describedby={plan?.error ? errorId : undefined}
                onKeyDown={onReplaceKey}
                onChange={(e) => {
                  setApplyFailed(false);
                  // Clearing the field is not a request to remove the words: only "remove these words" is.
                  if (!e.target.value) setTouched(false);
                  setReplacement(e.target.value);
                  setFinished((f) => (f?.phase === 'undone' ? null : f));
                }}
              />
            </>
          )}
          {replacing && !preview && replaceable > 0 && (
            <p className="find-hint">
              Type the new {removes ? SAMPLE_NAMES[removes] : 'words'}, or{' '}
              <button
                className="link-btn"
                onClick={() => {
                  setApplyFailed(false);
                  setTouched(true);
                  replaceRef.current?.focus();
                }}
              >
                {removes ? `remove this ${SAMPLE_NAMES[removes]}` : 'remove these words'}
              </button>{' '}
              instead.
            </p>
          )}
          {/* Mounted throughout, so a refusal that appears as the author types is announced. */}
          <div className={`find-error${plan && !plan.error && plan.notice ? ' is-notice' : ''}`} id={errorId} role="status">
            {preview && plan && !plan.error && plan.notice && (
              <>
                <CircleAlert aria-hidden />
                <span className="grow">{plan.notice}</span>
              </>
            )}
            {preview && plan?.error && (
              <>
                <CircleAlert aria-hidden />
                <span className="grow">
                  {canLeaveOutLinks
                    ? `${refused.size === 1 ? 'A link' : `${refused.size} links`} can’t be left empty. Type a new address, or leave ${refused.size === 1 ? 'it' : 'them'} out to remove ${entries.length ? 'the rest' : 'only the words'}.`
                    : plan.error}
                </span>
              </>
            )}
          </div>
          <div className="find-error" role="alert">
            {applyFailed && (
              <>
                <CircleAlert aria-hidden />
                <span className="grow">The {removing ? 'removal' : 'replacement'} didn’t go through. Check the matches and try again.</span>
              </>
            )}
          </div>
        </div>
        <div className={`find-result${finished ? ' on' : ''}${finished?.phase === 'failed' ? ' failed' : ''}`}>
          {finished &&
            (finished.phase === 'failed' ? (
              <CircleAlert aria-hidden />
            ) : finished.phase === 'done' ? (
              <CircleCheck aria-hidden />
            ) : (
              <Undo2 aria-hidden />
            ))}
          <div className="find-result-text">
            <p role="status">{result}</p>
            {finished?.phase === 'done' && (
              <span className="find-excerpt find-result-change" id={`${summaryId}-change`}>
                <del>{finished.from}</del>
                {finished.more > 0 && <span className="find-result-left"> and {finished.more} more</span>}
                <Becomes to={finished.to} />
                {/* What else the batch did, in one aside: the other fields changed, the matches left as they were. */}
                {(finished.also > 0 || finished.leftOut > 0) && (
                  <span className="find-result-left">
                    {' '}
                    (
                    {[
                      finished.also > 0 ? `also in ${plural(finished.also, 'other field')}` : '',
                      finished.leftOut > 0
                        ? finished.leftOut === 1
                          ? '1 match left as it was'
                          : `${finished.leftOut} matches left as they were`
                        : ''
                    ]
                      .filter(Boolean)
                      .join(', ')}
                    )
                  </span>
                )}
              </span>
            )}
            {finished?.phase === 'done' && finished.leftDialling.length > 0 && (
              <span className="find-result-calls" data-testid="find-result-calls">
                {finished.leftDialling.map((t) => (
                  <button
                    key={t}
                    className="btn btn-sm"
                    disabled={busy}
                    onClick={() => {
                      setQuery(t);
                      findRef.current?.focus();
                    }}
                  >
                    <Search aria-hidden /> Find {t}
                  </button>
                ))}
              </span>
            )}
          </div>
          {finished?.phase === 'done' && canUndo && (
            <button
              className="btn btn-sm"
              disabled={busy || !!undoBlock}
              onClick={() => void undo()}
              aria-describedby={`${summaryId}-change${undoBlock ? ` ${footId}-held` : ''}`}
            >
              <Undo2 /> Undo
            </button>
          )}
          {finished?.phase === 'failed' && finished.result.entryId && (
            <button
              className="btn btn-sm"
              disabled={busy}
              onClick={() => setState({ modal: { kind: 'history', entryId: finished.result.entryId } })}
            >
              Open History
            </button>
          )}
        </div>
        <div className={`find-status${empty || (filled && !q) ? ' quiet' : ''}`}>
          <p className="find-summary" id={summaryId} role="status">
            {summary}
          </p>
          {/* Both bulk choices while reviewing, so a mixed choice can go either way in one press. The one that would change
              nothing is drawn unavailable but stays put, so the other never moves and focus never falls out of the dialog. */}
          {replacing && replaceable > 1 && (
            <>
              <button
                className="btn btn-sm btn-ghost"
                disabled={!settled || busy}
                aria-disabled={chosen.length === replaceable || undefined}
                onClick={() => chosen.length < replaceable && setMany(matches, true)}
              >
                <ListChecks aria-hidden />
                Choose all
              </button>
              <button
                className="btn btn-sm btn-ghost"
                disabled={!settled || busy}
                aria-disabled={!chosen.length || undefined}
                onClick={() => chosen.length > 0 && setMany(matches, false)}
              >
                <ListX aria-hidden />
                Choose none
              </button>
            </>
          )}
          {groups.length > 1 && (
            <button
              className="btn btn-sm btn-ghost"
              disabled={!settled}
              onClick={() => setCollapsed(allCollapsed ? new Set() : new Set(groups.map((g) => g.key)))}
            >
              {allCollapsed ? <ChevronsUpDown aria-hidden /> : <ChevronsDownUp aria-hidden />}
              {allCollapsed ? 'Expand all' : 'Collapse all'}
            </button>
          )}
        </div>
        {dense && (
          <nav className="find-jump" aria-label="Places with matches">
            {groups.map((g) => {
              const allLocked = g.matches.every((m) => m.blocked);
              const JumpIcon = allLocked
                ? Lock
                : g.entry
                  ? Newspaper
                  : g.author
                    ? UserRound
                    : g.site
                      ? Globe
                      : !g.shared
                        ? FileText
                        : g.shell === 'footer'
                          ? PanelBottom
                          : PanelTop;
              const at = addresses.get(g.key);
              return (
                <Tooltip key={g.key} label={placeName(g)} side="right">
                  <button
                    className={`find-jump-item${g.shared ? ' shared' : g.site ? ' site' : ''}${at ? ' addressed' : ''}`}
                    disabled={!settled}
                    onClick={() => jumpTo(g.key)}
                    aria-label={`${placeName(g)}, ${matchCount(g.matches.length)}${allLocked ? `, ${lockedSay(g, 'all')}` : ''}`}
                  >
                    <JumpIcon aria-hidden />
                    <span className="find-jump-name">{g.where}</span>
                    {at && <span className="find-address">{at}</span>}
                    <span className="find-jump-count">{g.matches.length}</span>
                  </button>
                </Tooltip>
              );
            })}
          </nav>
        )}
        {filled && (
          <div ref={listRef} className="find-results scroll" aria-busy={!settled} inert={!settled || undefined}>
            {filled && !q && (
              <div className="find-empty">
                <Search aria-hidden />
                <p className="find-empty-head">Search the whole site</p>
                <p>{SCOPE}</p>
              </div>
            )}
            {empty && (
              <div className="find-empty">
                {!doneHere && <SearchX aria-hidden />}
                <p className="find-empty-head" aria-hidden>
                  {emptyHead}
                </p>
                <p>
                  {doneHere
                    ? finished?.to.trim()
                      ? 'Search for the new words to see each place they landed.'
                      : finished?.to
                        ? 'Every match you chose has been replaced.'
                        : 'Every match you chose has been removed.'
                    : caseless
                      ? `${matchCount(caseless)} ${caseless === 1 ? 'differs' : 'differ'} only in ${differIn}.`
                      : 'Check the spelling, or try fewer words.'}
                </p>
                {doneHere && finished?.phase === 'done' && finished.to.trim() && (
                  <button
                    className="btn btn-sm"
                    onClick={() => {
                      setQuery(finished.to);
                      findRef.current?.focus();
                    }}
                  >
                    Search for “{finished.to}”
                  </button>
                )}
                {!doneHere && caseless > 0 && (
                  <button className="btn btn-sm" onClick={() => setMatchCase(false)}>
                    Turn off Match case
                  </button>
                )}
              </div>
            )}
            {alsoChanges.length > 0 && (
              <section className="find-group" aria-label="Also changes">
                <h3 className="find-group-head">
                  <CircleAlert className="find-group-icon" aria-hidden />
                  <span className="grow find-group-name">Also changes</span>
                  <span className="find-count">{plural(alsoChanges.length, 'field')}</span>
                </h3>
                <ul>
                  {alsoChanges.map((c, i) => (
                    <ChangeRow key={i} c={c} at={addresses.get(placeKey(c.field))} />
                  ))}
                </ul>
              </section>
            )}
            {calls.length > 0 && (
              <section className="find-group" aria-label="Call links that still dial the old number" data-testid="find-calls">
                <h3 className="find-group-head">
                  {callsFree.length > 0 && (
                    <Check
                      aria-label={
                        callsFree.length < calls.length ? 'Choose the call links that can be changed here' : 'Choose all call links'
                      }
                      checked={callsOn.length === callsFree.length}
                      mixed={callsOn.length > 0 && callsOn.length < callsFree.length}
                      disabled={busy}
                      onChange={(e) => setCalls(callsFree, e.target.checked)}
                    />
                  )}
                  <Phone className="find-group-icon" aria-hidden />
                  <span className="grow find-group-name">Call links that still dial the old number</span>
                  <span className="find-count">
                    {callsFree.length ? `${callsOn.length} of ${callsFree.length} chosen` : plural(calls.length, 'link')}
                  </span>
                </h3>
                <p className="find-note find-calls-note">
                  {removing ? 'Removing' : 'Replacing'} the words leaves these links as they are.
                  {callsFree.length > 0 && ' Choose the ones that should dial the new number too.'}
                </p>
                <ul>
                  {calls.map((m, i) => {
                    const name = callName(m);
                    const same = calls.filter((c) => callName(c) === name);
                    return (
                      <CallRow
                        key={keyOfCall(m)}
                        m={m}
                        id={`${summaryId}-call-${i}`}
                        name={name}
                        alike={same.length > 1 ? `${same.indexOf(m) + 1} of ${same.length} with this name` : undefined}
                        chosen={callOn(m)}
                        busy={busy || finished?.phase === 'undoing'}
                        canOpen={opens(m)}
                        onChoose={(on) => setCalls([m], on)}
                        onOpen={() => openMatch(m)}
                      />
                    );
                  })}
                </ul>
              </section>
            )}
            {labels.length > 0 && (
              <section className="find-group" aria-label="Labels that still show the old number" data-testid="find-labels">
                <h3 className="find-group-head">
                  {labelsFree.length > 0 && (
                    <Check
                      aria-label={labelsFree.length < labels.length ? 'Choose the labels that can be changed here' : 'Choose all labels'}
                      checked={labelsOn.length === labelsFree.length}
                      mixed={labelsOn.length > 0 && labelsOn.length < labelsFree.length}
                      disabled={labelsBusy}
                      onChange={(e) => setLabels(labelsFree, e.target.checked)}
                    />
                  )}
                  <Phone className="find-group-icon" aria-hidden />
                  <span className="grow find-group-name">Labels that still show the old number</span>
                  <span className="find-count">
                    {labelsFree.length ? `${labelsOn.length} of ${labelsFree.length} chosen` : plural(labels.length, 'label')}
                  </span>
                </h3>
                <p className="find-note find-calls-note">
                  Their links will dial the new number.
                  {labelsFree.length > 0 &&
                    ' The chosen labels show it too, with the rest of their words kept. Leave a label out to keep it as it is.'}
                </p>
                <ul>
                  {labels.map((m, i) => {
                    const name = callName(m);
                    const same = labels.filter((c) => callName(c) === name);
                    return (
                      <LabelRow
                        key={keyOfCall(m)}
                        m={m}
                        id={`${summaryId}-label-${i}`}
                        name={name}
                        alike={same.length > 1 ? `${same.indexOf(m) + 1} of ${same.length} with this name` : undefined}
                        chosen={labelOn(m)}
                        busy={labelsBusy}
                        canOpen={opens(m)}
                        onChoose={(on) => setLabels([m], on)}
                        onOpen={() => openMatch(m)}
                      />
                    );
                  })}
                </ul>
              </section>
            )}
            {groups.map((g, gi) => {
              const open = !collapsed.has(g.key);
              const listId = `${summaryId}-list-${gi}`;
              const eligible = g.matches.filter((m) => !m.blocked);
              const on = eligible.filter((m) => ticked.has(keyOf(m))).length;
              const locked = g.matches.length - eligible.length;
              // A synced entry is read-only; another entry's held match is changed in the writer.
              const lockedText = lockedSay(g, locked);
              const refusedIn = hasRefused ? g.matches.filter((m) => refused.has(m.id)).length : 0;
              const count = !replacing
                ? matchCount(g.matches.length)
                : !eligible.length
                  ? lockedText
                  : `${on} of ${eligible.length} chosen${locked ? `, ${lockedText}` : ''}${refusedIn ? `, ${refusedIn} ${refusedIn === 1 ? 'needs' : 'need'} an address` : ''}`;
              const at = addresses.get(g.key);
              const GroupIcon = g.entry
                ? Newspaper
                : g.author
                  ? UserRound
                  : g.site
                    ? Globe
                    : !g.shared
                      ? FileText
                      : g.shell === 'footer'
                        ? PanelBottom
                        : PanelTop;
              // Held matches that are all held for the same reason say it once, under the heading, not on every row.
              const reasons = new Set(g.matches.flatMap((m) => (m.blocked ? [m.blocked] : [])));
              const groupReason =
                replacing && locked > 1 && reasons.size === 1
                  ? [...reasons][0].replace(/^This /, eligible.length ? 'Each one with a lock ' : 'Each of these ')
                  : null;
              return (
                <section key={g.key} data-group={g.key} className="find-group" aria-label={`${placeName(g)}, ${g.reach.toLowerCase()}`}>
                  <h3 className={`find-group-head${!eligible.length ? ' locked' : ''}`}>
                    {replacing &&
                      (eligible.length ? (
                        <Check
                          aria-label={`Choose ${locked ? 'the replaceable' : 'all'} matches in ${placeName(g)}`}
                          checked={on === eligible.length}
                          mixed={on > 0 && on < eligible.length}
                          disabled={busy}
                          onChange={(e) => setMany(eligible, e.target.checked)}
                        />
                      ) : (
                        <span className="find-check find-lock">
                          <Lock aria-hidden />
                        </span>
                      ))}
                    <button
                      className="find-toggle grow"
                      aria-expanded={open}
                      aria-controls={listId}
                      onClick={() => {
                        const next = new Set(collapsed);
                        if (open) next.add(g.key);
                        else next.delete(g.key);
                        setCollapsed(next);
                      }}
                    >
                      <ChevronRight className="find-chevron" aria-hidden />
                      <GroupIcon className="find-group-icon" aria-hidden />
                      <span className="find-group-name">
                        {g.where}
                        {at && (
                          <>
                            {' '}
                            <span className="find-address">{at}</span>
                          </>
                        )}
                      </span>
                      <span className="find-count">{count}</span>
                    </button>
                    {(g.entry || g.layout || g.author) && <span className="badge">{g.reach}</span>}
                    {g.site && (
                      <span className="badge amber">
                        <Globe aria-hidden />
                        {g.reach}
                      </span>
                    )}
                    {g.shared && (
                      <span className="badge green">
                        <GroupIcon aria-hidden />
                        {g.reach}
                      </span>
                    )}
                  </h3>
                  {groupReason && (
                    <p className="find-note find-locked find-group-note" hidden={!open}>
                      <Lock aria-hidden />
                      {groupReason}
                    </p>
                  )}
                  <ul id={listId} hidden={!open}>
                    {g.matches.map((m, mi) => {
                      const name = pathOf(m.field);
                      // The tag says it is a link address, so the path need not end in the same words.
                      const shownName = m.kind === 'link' ? name.replace(/ › (Destination|Link)$/, '') : name;
                      // Each row's words name its checkbox and describe its Open, so two matches in one field differ.
                      const rowId = `${summaryId}-${gi}-${mi}`;
                      const isOn = !m.blocked && ticked.has(keyOf(m));
                      const same = isOn && unchanged(m);
                      // A refused edit is not shown as if it will happen: only what the project accepts is previewed.
                      const refusedLink = isOn && refused.has(m.id);
                      const showDiff = preview && !!plan && isOn && !same && !refusedLink && (!plan.error || canLeaveOutLinks);
                      const entry = showDiff ? entryOf.get(m.id) : undefined;
                      const note = entry
                        ? m.kind === 'link'
                          ? 'Goes with its contact detail.'
                          : entryNote(entry)
                        : isOn && !same && !plan?.error
                          ? noteFor(m)
                          : undefined;
                      const which = nth.get(m.id);
                      const alike = twin.get(m.id);
                      // A removal says what the field is left with, worked out for every chosen match in it together.
                      const result = showDiff && !replacement ? literalResult(m, chosen, '') : undefined;
                      // A list's lines (opening periods) are said together: what the list is left with.
                      const shared =
                        showDiff &&
                        !replacement &&
                        chosen.filter(
                          (c) => c.field.key === m.field.key && (c.part === m.part || (!m.field.rich && Array.isArray(m.field.value)))
                        ).length > 1;
                      // A plain field's words before this match, less the chosen ones before it that go too, is where the seam falls.
                      const joinAt =
                        result !== undefined && (m.part === 't' || m.part === 'l')
                          ? m.start -
                            chosen
                              .filter((c) => c.field.key === m.field.key && c.part === m.part && c.end <= m.start)
                              .reduce((n, c) => n + c.end - c.start, 0)
                          : undefined;
                      const leaves = note
                        ? null
                        : result !== undefined
                          ? leavesAround(result, fromWord(m.before), 90, joinAt)
                          : shared
                            ? null
                            : undefined;
                      // An unticked match that changes anyway, because it follows one that was chosen.
                      // Or because it is in a contact detail that goes whole, held or not.
                      const goesToo = replacing && !isOn && (!plan?.error || canLeaveOutLinks) && !!entryWith(m.field);
                      const follows = replacing && !isOn && !m.blocked && !goesToo ? knockOnFor(m) : undefined;
                      return (
                        <li
                          key={m.id}
                          data-match={m.id}
                          aria-current={m.id === recent ? 'location' : undefined}
                          className={`find-match${m.blocked ? ' blocked' : ''}${replacing && !m.blocked && !isOn ? ' off' : ''}${refusedLink ? ' refused' : ''}${m.id === recent ? ' recent' : ''}`}
                        >
                          {replacing &&
                            (m.blocked ? (
                              <span className="find-check find-lock">
                                <Lock aria-hidden />
                              </span>
                            ) : (
                              <Check
                                aria-labelledby={rowId}
                                checked={isOn}
                                disabled={busy}
                                onChange={(e) => setMany([m], e.target.checked)}
                              />
                            ))}
                          <div className="grow find-match-text" id={rowId}>
                            <span className="find-where">
                              <Path name={shownName} />
                              {/* Where in the field, as one quieter phrase after the path; a screen reader hears a comma before it. */}
                              {(alike || which) && (
                                <span className="find-nth">
                                  <span className="sr-only">, </span>
                                  {[alike, which].filter(Boolean).join(', ')}
                                </span>
                              )}
                              {/* What was matched, then the row's state, each a chip with a pause before it when read. */}
                              {m.kind === 'link' && (
                                <span className="find-kind">
                                  <span className="sr-only">, </span>
                                  <Link2 aria-hidden /> Link address
                                </span>
                              )}
                              {replacing && !m.blocked && !isOn && !follows && !goesToo && chosen.length > 0 && (
                                <span className="find-kind">
                                  <span className="sr-only">, </span>
                                  Left as it is
                                </span>
                              )}
                              {m.id === recent && (
                                <span className="find-kind find-recent">
                                  <span className="sr-only">, </span>
                                  Last opened
                                </span>
                              )}
                            </span>
                            <Excerpt m={m} preview={showDiff} replacement={replacement} leaves={leaves} />
                            {same && <span className="find-note">Already reads this way.</span>}
                            {goesToo && <span className="find-note find-follows">Goes anyway, with its contact detail.</span>}
                            {follows && (
                              <span className="find-note find-follows">
                                Changes anyway, with a match you chose:{' '}
                                <span className="find-excerpt">
                                  <del>{follows.before}</del>
                                  <Becomes to={follows.after} />
                                </span>
                              </span>
                            )}
                            {refusedLink && (
                              <span className="find-note find-refused">
                                <CircleAlert aria-hidden /> A link needs an address.
                              </span>
                            )}
                            {note && <span className="find-note">{note}</span>}
                            {m.blocked && groupReason ? (
                              <span className="sr-only">{m.blocked}</span>
                            ) : (
                              m.blocked && (
                                <span className="find-note find-locked">
                                  {!replacing && <Lock aria-hidden />}
                                  {m.blocked}
                                </span>
                              )
                            )}
                          </div>
                          <Tooltip
                            state={
                              !opens(m)
                                ? GUEST_CANT_OPEN
                                : opensIn(m.field) === 'the inspector'
                                  ? 'Show it on the page and in the inspector'
                                  : `Show it in ${opensIn(m.field)}`
                            }
                          >
                            <button
                              className="btn btn-sm btn-ghost"
                              disabled={busy || finished?.phase === 'undoing' || !opens(m)}
                              aria-label={`Open ${placeName(g)}, ${name}${alike ? `, ${alike}` : ''}${which ? `, match ${which.replace(' in this field', '')}` : ''}, in ${opensIn(m.field)}`}
                              aria-describedby={opens(m) ? rowId : undefined}
                              onClick={() => openMatch(m)}
                            >
                              <PanelRightOpen /> Open
                            </button>
                          </Tooltip>
                        </li>
                      );
                    })}
                  </ul>
                </section>
              );
            })}
          </div>
        )}
      </div>
    </Modal>
  );
}
