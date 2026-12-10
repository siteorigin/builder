/**
 * The conversation and branch tree switcher (#5173): the chat's title, in its one-row head, is the way to every
 * conversation of the project, each family of branches nested under the conversation it was forked from. It shows the
 * open conversation's name (renamed in place), how many branches its family has, and whether a request works, waits
 * or has something new elsewhere; it opens a popover holding the tree, with forking and starting a new conversation
 * beside it. A fork open in the chat says where it came from in one slim line under the head (LineageBar).
 */
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, ChevronRight, CornerLeftUp, GitBranch, Pencil, Plus, Search } from 'lucide-react';
import type { Conversation, ConversationSummary, RunState } from '@shared/api';
import { cleanTitle, TITLE_MAX } from '@shared/conversations';
import { changeCount, type DesignCounts, type DesignSwatches } from '@shared/design-diff';
import { api, errorText, getState, toast, useStore } from '../../store';
import { renamedConversation } from '../../lib/conversation-edits';
import { Tooltip } from '../../components/Tooltip';
import { openMenus, Spinner } from '../../components/ui';
import { isImeComposing } from '../../lib/ime';
import { runLabel } from '../../lib/conversations';
import { RunBadge } from './RunBadge';
import {
  branchForest,
  familyBranches,
  indentLevel,
  lineageOf,
  pathTo,
  replyPhrase,
  visibleRows,
  type BranchRow
} from '../../lib/branch-tree';
import { plural } from '../../lib/storage';

/** No request going: one object, so the store's selector returns the same value each time it is asked. */
const NO_RUNS: Record<string, RunState> = {};
const NO_UNREAD: Record<string, boolean> = {};
const EDGE = 8;
const GAP = 4;
/** How far each level of the tree is indented. */
const INDENT = 14;

/** Every request's thread and status, as a key: a change in any is a reason to read the list again. */
const runsKey = (runs: Record<string, RunState>) =>
  Object.values(runs)
    .map((r) => `${r.conversationId}:${r.status}`)
    .sort()
    .join(',');

/**
 * The project's conversations as main lists them, for the head (its family's branch count, whether the open fork's
 * parent is still there, whether Design Variations has branches to compare): read again as the open conversation, the
 * list (a rename, a delete, a fork) or the requests going change. Null until read, and for another conversation's or
 * opening's reading.
 */
export function useConversationList(conversation: { id: string } | null, opening: string | null): ConversationSummary[] | null {
  const edited = useStore((s) => s.conversationsEdited);
  const runs = useStore((s) => runsKey(s.aiRuns ?? NO_RUNS));
  const key = conversation && opening ? `${opening}\n${conversation.id}` : null;
  const [known, setKnown] = useState<{ key: string; list: ConversationSummary[] } | null>(null);
  useEffect(() => {
    if (!key) return;
    let live = true;
    void Promise.resolve()
      .then(() => api.ai.conversations())
      .then(
        (r) => live && Array.isArray(r?.list) && setKnown({ key, list: r.list }),
        () => undefined
      );
    return () => {
      live = false;
    };
  }, [key, edited, runs]);
  return key && known?.key === key ? known.list : null;
}

/** What a branch's design changed, in words for a narrow row: “2 colors, 1 font”. */
export function countWords(c: DesignCounts): string[] {
  const words: Array<[number, string, string]> = [
    [c.color, 'color', 'colors'],
    [c.typography, 'type change', 'type changes'],
    [c.spacing, 'spacing change', 'spacing changes'],
    [c.shape, 'shape change', 'shape changes'],
    [c.pages, 'page', 'pages'],
    [c.sections, 'section', 'sections'],
    [c.components, 'component', 'components']
  ];
  return words.filter(([n]) => n > 0).map(([n, one, many]) => plural(n, one, many));
}

/**
 * A branch's design in words (#5431): the short line a row shows beside its swatches, and the whole breakdown (every
 * category it changed, and its fonts) for the row's tooltip and accessible description. Null when it has nothing to say.
 */
function designSummary(design: DesignSwatches): { short: string; full: string } | null {
  const total = changeCount(design.counts);
  if (!design.colors.length && !design.fonts.length && !total) return null;
  // Said as what changed, since the chips beside the count show every colour, changed or not.
  const counts = total ? countWords(design.counts).map((w) => (/ colors?$/.test(w) ? `${w} changed` : w)) : [];
  const fonts = design.fonts.length ? `${plural(design.fonts.length, 'font', 'fonts')}: ${design.fonts.join(', ')}` : '';
  // The counts leave out some differences (the site's stylesheet), so no count never says "no changes".
  const short = total ? plural(total, 'change', 'changes') : design.fonts.length ? plural(design.fonts.length, 'font', 'fonts') : '';
  const full = [counts.join(', '), fonts].filter(Boolean).join('. ') || plural(design.colors.length, 'color', 'colors');
  return { short, full };
}

/**
 * A branch's design at a glance (#5171, #5431): the colors its head has and one short count of what it changed, on a
 * single line so several branches fit the popover. The per-category breakdown is the row's tooltip (shown for the
 * pointer and for keyboard focus) and, here, its accessible description, not a pill each.
 */
function DesignGlance({ design, summary }: { design: DesignSwatches; summary: { short: string; full: string } }) {
  return (
    <Tooltip label={summary.full} side="right">
      <span className="branch-design">
        {design.colors.length > 0 && (
          // The colours themselves, for the eye: their values say nothing read aloud, and what changed is in the words.
          <span className="branch-swatches" aria-hidden="true">
            {design.colors.map((c) => (
              <span key={c.id} className={`branch-swatch${c.changed ? ' changed' : ''}`} style={{ background: c.value }} />
            ))}
          </span>
        )}
        {summary.short && (
          <span className="branch-summary" aria-hidden="true">
            {summary.short}
          </span>
        )}
        <span className="sr-only">{summary.full}</span>
      </span>
    </Tooltip>
  );
}

/**
 * What a row says of a request filed in its conversation now (#5169), or of something new in it, from the store: the
 * run in the words every branch surface uses (RunBadge), or something new as plain status, the neutral badge, so a
 * family of settled branches doesn't light up every row (#5180).
 */
function liveBadge(id: string, run: RunState | undefined, unread: boolean, current: boolean): ReactNode {
  if (run && runLabel(id, run)) return <RunBadge id={id} run={run} data-branch-run={run.status ?? undefined} />;
  return unread && !current ? (
    <span className="badge" data-branch-unread>
      Unread
    </span>
  ) : null;
}

/** The popover: every conversation as a tree, and forking, starting a new one and managing them beside it. */
function SwitcherPopover({
  anchor,
  switchBlocked,
  manageBlocked,
  open,
  opening,
  forkBlocked,
  newBlocked,
  onPick,
  onFork,
  onNew,
  onManage,
  onHandOff,
  onClose
}: {
  anchor: RefObject<HTMLElement | null>;
  switchBlocked: string | null;
  manageBlocked: string | null;
  open: Pick<Conversation, 'id' | 'title' | 'createdAt' | 'lineage'>;
  opening: string;
  forkBlocked: string | null;
  newBlocked: string | null;
  onPick: (id: string) => void;
  onFork: () => void;
  onNew: () => void;
  onManage: () => void;
  /**
   * Hand fork `c` (a row of the tree, or the open conversation) off to its parent (#5178), with the tree's list as read.
   */
  onHandOff?: (c: HandOffSubject, list: ConversationSummary[] | null) => void;
  onClose: (back: boolean) => void;
}) {
  const id = useId();
  const box = useRef<HTMLDivElement>(null);
  const treeRef = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  const [listed, setListed] = useState<{ list: ConversationSummary[] } | { error: string } | null>(null);
  const runs = useStore((s) => s.aiRuns ?? NO_RUNS);
  const unread = useStore((s) => s.chatUnread) ?? NO_UNREAD;
  const [pos, setPos] = useState<{ left: number; top: number; width: number; maxHeight: number } | null>(null);
  // Read as it opens, with each branch's design (#5171), and again while open as a conversation is made, renamed or
  // deleted, or a request ends (its branch's design may have changed); the rows shown stay until the new ones come.
  const edited = useStore((s) => s.conversationsEdited);
  const ended = Object.keys(runs).sort().join();
  useEffect(() => {
    let live = true;
    void Promise.resolve()
      .then(() => api.ai.conversations({ design: true }))
      .then(
        (r) => live && getState().snapshot?.workspaceKey === opening && setListed({ list: Array.isArray(r?.list) ? r.list : [] }),
        // A read again that fails keeps the rows shown (and the keyboard on them); only a first one says why.
        (e: unknown) =>
          live && setListed((was) => (was && 'list' in was ? was : { error: errorText(e) || 'The conversations couldn’t be listed.' }))
      );
    return () => {
      live = false;
    };
  }, [opening, edited, ended]);
  const list = listed && 'list' in listed ? listed.list : null;
  // The open conversation as the tree knows it: listed, or, new and unsaved, as it is.
  const openRow = useMemo(
    () =>
      ({
        id: open.id,
        title: open.title,
        createdAt: open.createdAt,
        prompts: [],
        replies: [],
        changes: [],
        updatedAt: open.createdAt,
        ...(open.lineage ? { lineage: open.lineage } : {})
      }) as ConversationSummary,
    [open]
  );
  const forest = useMemo(() => (list ? branchForest(list, openRow) : []), [list, openRow]);
  const [expanded, setExpanded] = useState<Set<string> | null>(null);
  // The open conversation shows as the tree opens: every row above it expanded, and its own branches.
  const shownExpanded = useMemo(() => expanded ?? new Set([...pathTo(forest, open.id), open.id]), [expanded, forest, open.id]);
  const rows = useMemo(() => visibleRows(forest, shownExpanded), [forest, shownExpanded]);
  // Each row's place among its siblings, for a screen reader: the tree's rows are one flat list under it (#5180).
  const kin = useMemo(() => {
    const at = new Map<string, { size: number; pos: number }>();
    const walk = (nodes: readonly (typeof forest)[number][]) =>
      nodes.forEach((n, i) => {
        at.set(n.c.id, { size: nodes.length, pos: i + 1 });
        walk(n.children);
      });
    walk(forest);
    return at;
  }, [forest]);
  const [focus, setFocus] = useState<string | null>(null);
  const focused = rows.some((r) => r.node.c.id === focus)
    ? focus
    : (rows.find((r) => r.node.c.id === open.id)?.node.c.id ?? rows[0]?.node.c.id ?? null);
  const byId = useMemo(() => new Map((list ?? []).map((c) => [c.id, c] as const)), [list]);

  // Under the chat's head, as wide as the chat column, kept inside the window.
  useLayoutEffect(() => {
    const el = anchor.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const width = Math.max(240, Math.min(r.width - 2 * EDGE, 420));
    const left = Math.max(EDGE, Math.min(r.left + EDGE, window.innerWidth - width - EDGE));
    const top = r.bottom + GAP;
    const maxHeight = Math.max(160, Math.min(440, window.innerHeight - top - EDGE));
    setPos((p) =>
      p && p.left === left && p.top === top && p.width === width && p.maxHeight === maxHeight ? p : { left, top, width, maxHeight }
    );
  });
  useEffect(() => {
    openMenus.count++;
    const inside = (t: EventTarget | null) => t instanceof Node && (!!box.current?.contains(t) || !!anchor.current?.contains(t));
    const press = (e: PointerEvent) => !inside(e.target) && close.current(false);
    const away = () => close.current(false);
    window.addEventListener('pointerdown', press, true);
    window.addEventListener('resize', away);
    window.addEventListener('blur', away);
    return () => {
      openMenus.count--;
      window.removeEventListener('pointerdown', press, true);
      window.removeEventListener('resize', away);
      window.removeEventListener('blur', away);
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // The keyboard starts on the open conversation once the tree is read; until then, on the popover.
  const placed = useRef(false);
  useEffect(() => {
    if (placed.current) return;
    if (!listed) return void (box.current?.contains(document.activeElement) || box.current?.focus());
    placed.current = true;
    // Moved on meanwhile (to one of its actions): the keyboard stays there.
    if (document.activeElement !== box.current && box.current?.contains(document.activeElement)) return;
    const row = focused && treeRef.current?.querySelector<HTMLElement>(`[data-branch-row="${CSS.escape(focused)}"]`);
    (row || box.current)?.focus();
  }, [listed, focused]);

  // Another conversation waits while a message is being sent: it is sent from this one.
  const pick = (rowId: string) => (switchBlocked && rowId !== open.id ? toast(switchBlocked, 'info') : onPick(rowId));
  const toggle = (rowId: string, to?: boolean) =>
    setExpanded(() => {
      const next = new Set(shownExpanded);
      if (to ?? !next.has(rowId)) next.add(rowId);
      else next.delete(rowId);
      return next;
    });
  const moveTo = (rowId: string | undefined) => {
    if (!rowId) return;
    setFocus(rowId);
    requestAnimationFrame(() => treeRef.current?.querySelector<HTMLElement>(`[data-branch-row="${CSS.escape(rowId)}"]`)?.focus());
  };
  const treeKeys = (e: KeyboardEvent<HTMLDivElement>) => {
    const at = rows.findIndex((r) => r.node.c.id === focused);
    const row = rows[at];
    if (!row) return;
    const has = row.node.children.length > 0;
    const handled = () => (e.preventDefault(), e.stopPropagation());
    if (e.key === 'ArrowDown') return (handled(), moveTo(rows[Math.min(rows.length - 1, at + 1)]?.node.c.id));
    if (e.key === 'ArrowUp') return (handled(), moveTo(rows[Math.max(0, at - 1)]?.node.c.id));
    if (e.key === 'Home') return (handled(), moveTo(rows[0]?.node.c.id));
    if (e.key === 'End') return (handled(), moveTo(rows.at(-1)?.node.c.id));
    if (e.key === 'ArrowRight') {
      handled();
      if (has && !row.expanded) return toggle(row.node.c.id, true);
      if (has) return moveTo(row.node.children[0].c.id);
      return;
    }
    if (e.key === 'ArrowLeft') {
      handled();
      if (row.expanded) return toggle(row.node.c.id, false);
      return moveTo(row.parent ?? undefined);
    }
    if (e.key === 'Enter' || e.key === ' ') return (handled(), pick(row.node.c.id));
  };

  const renderRow = (r: BranchRow<ConversationSummary>) => {
    const c = r.node.c;
    const listedC = byId.get(c.id);
    const current = c.id === open.id;
    const run = Object.values(runs).find((x) => x.conversationId === c.id);
    const l = c.lineage;
    // Under another conversation than the one it was forked from (deleted since): the tree says which it was.
    const reparented = !!l && r.parent !== l.parentId;
    const relation = l
      ? reparented
        ? `Forked from “${l.parentTitle}”, now deleted, at ${replyPhrase(l.turnNumber)}`
        : `Forked at ${replyPhrase(l.turnNumber)}`
      : null;
    const has = r.node.children.length > 0;
    const badge = liveBadge(c.id, run, !!(unread[c.id] || listedC?.unread), current);
    const glance = listedC?.design ? designSummary(listedC.design) : null;
    const about = relation || glance;
    // Named by its title (and how many branches it holds), described by its state and how it is related: never by the
    // hand-off button's words, which are that button's own.
    const rowId = `${id}-row-${c.id}`;
    return (
      // The design's breakdown opens for the keyboard's focus on the row (the pointer's is the design line's own, so
      // moving on to the hand-off button and back brings it again).
      <Tooltip key={c.id} label={glance?.full} side="right" skip={(el) => !el.matches(':focus-visible') || el.matches(':hover')}>
        <div
          role="treeitem"
          aria-labelledby={has ? `${rowId}-t ${rowId}-k` : `${rowId}-t`}
          aria-describedby={[badge ? `${rowId}-s` : '', about ? `${rowId}-a` : ''].filter(Boolean).join(' ') || undefined}
          aria-level={r.depth + 1}
          aria-setsize={kin.get(c.id)?.size}
          aria-posinset={kin.get(c.id)?.pos}
          aria-expanded={has ? r.expanded : undefined}
          aria-selected={current}
          aria-current={current ? 'true' : undefined}
          tabIndex={c.id === focused ? 0 : -1}
          className={`branch-row${current ? ' current' : ''}`}
          data-branch-row={c.id}
          style={{ paddingInlineStart: 2 + indentLevel(r.depth) * INDENT }}
          onClick={() => pick(c.id)}
          onFocus={() => setFocus(c.id)}
        >
          {has ? (
            <button
              type="button"
              className="branch-toggle"
              tabIndex={-1}
              aria-hidden="true"
              onClick={(e) => {
                e.stopPropagation();
                toggle(c.id);
              }}
            >
              {r.expanded ? <ChevronDown /> : <ChevronRight />}
            </button>
          ) : (
            <span className="branch-toggle" aria-hidden="true" />
          )}
          <span className="branch-text">
            <span className="branch-title-row">
              <span className="branch-title" id={`${rowId}-t`}>
                {c.title}
              </span>
              {has && (
                <span className="badge branch-kids" id={`${rowId}-k`} aria-label={plural(r.node.descendants, 'branch', 'branches')}>
                  <GitBranch aria-hidden="true" />
                  {r.node.descendants}
                </span>
              )}
              {badge && <span id={`${rowId}-s`}>{badge}</span>}
            </span>
            {about && (
              <span className="branch-about" id={`${rowId}-a`}>
                {relation && <span className="branch-relation">{relation}</span>}
                {listedC?.design && glance && <DesignGlance design={listedC.design} summary={glance} />}
              </span>
            )}
          </span>
          {/* Not while its request is filed: there is nothing finished to hand on yet. */}
          {onHandOff && l && !(run && runLabel(c.id, run)) && (
            // A fork's work, handed to the conversation it came from in one click (#5178); from the keyboard, the
            // actions below hand off the row in focus.
            <Tooltip label={switchBlocked ?? `Hand “${c.title}” off to the conversation it was forked from`}>
              <button
                type="button"
                className="branch-handoff"
                tabIndex={-1}
                aria-label={`Hand “${c.title}” off to the conversation it was forked from`}
                aria-disabled={switchBlocked ? true : undefined}
                data-branch-handoff={c.id}
                onClick={(e) => {
                  e.stopPropagation();
                  if (!switchBlocked) onHandOff({ id: c.id, title: c.title, lineage: listedC?.lineage ?? l }, list);
                }}
              >
                <CornerLeftUp aria-hidden="true" />
              </button>
            </Tooltip>
          )}
        </div>
      </Tooltip>
    );
  };
  // The footer's Hand off acts on the fork in focus in the tree, or the open one.
  const focusedFork = focused ? byId.get(focused) : undefined;
  const handOffSubject: HandOffSubject | null = focusedFork?.lineage
    ? { id: focusedFork.id, title: focusedFork.title, lineage: focusedFork.lineage }
    : open.lineage
      ? { id: open.id, title: open.title, lineage: byId.get(open.id)?.lineage ?? open.lineage }
      : null;

  // A fork still being made has nothing finished to hand on yet, from the keyboard as from its row.
  const subjectRun = handOffSubject ? Object.values(runs).find((x) => x.conversationId === handOffSubject.id) : undefined;
  const subjectBusy =
    handOffSubject && subjectRun && runLabel(handOffSubject.id, subjectRun) ? `“${handOffSubject.title}” is still being made` : null;

  const action = (label: string, icon: ReactNode, why: string | null, run: () => void, testid: string, tip?: string) => (
    <>
      <Tooltip label={why ? `${label}: ${why}` : undefined} state={why ? undefined : tip}>
        <button
          type="button"
          className="menu-item branch-action"
          aria-disabled={why ? true : undefined}
          aria-describedby={why ? `${id}-${testid}-why` : undefined}
          data-branch-action={testid}
          onClick={() => (why ? toast(why, 'info') : run())}
        >
          {icon}
          <span>{label}</span>
        </button>
      </Tooltip>
      {/* Why it waits, read as its description (never part of its name). */}
      {why && (
        <span id={`${id}-${testid}-why`} hidden>
          {why}
        </span>
      )}
    </>
  );

  return createPortal(
    <div
      ref={box}
      className="menu branch-switcher"
      role="dialog"
      aria-labelledby={`${id}-title`}
      tabIndex={-1}
      style={{
        position: 'fixed',
        left: pos?.left ?? 0,
        top: pos?.top ?? 0,
        width: pos?.width,
        maxHeight: pos?.maxHeight,
        opacity: pos ? undefined : 0
      }}
      onKeyDown={(e) => {
        // Its keys stay in it: never the editor's shortcuts, nor the message's.
        e.stopPropagation();
        if (isImeComposing(e)) return;
        if (e.key === 'Escape') {
          e.preventDefault();
          close.current(true);
          return;
        }
        // Tabbing past either end leaves it as it came, by the switcher, so the head's order goes on from there
        // rather than from where the popover sits in the page.
        if (e.key === 'Tab' && !e.ctrlKey && !e.metaKey && !e.altKey) {
          const stops = [...(box.current?.querySelectorAll<HTMLElement>('[tabindex="0"], button:not([tabindex="-1"])') ?? [])];
          const edge = e.shiftKey ? stops[0] : stops.at(-1);
          // From the popover itself (while the tree loads), into it at that end.
          if (document.activeElement === box.current && stops.length) {
            e.preventDefault();
            (e.shiftKey ? stops.at(-1) : stops[0])?.focus();
          } else if (!stops.length || document.activeElement === edge) {
            e.preventDefault();
            close.current(true);
          }
        }
      }}
      onBlur={(e) => {
        // Tabbing out of it puts it away, as leaving any popover does.
        const to = e.relatedTarget;
        if (to instanceof Node && !box.current?.contains(to) && !anchor.current?.contains(to)) close.current(false);
      }}
    >
      <h3 id={`${id}-title`} className="branch-switcher-head">
        Conversations and branches
      </h3>
      {!listed ? (
        <div className="branch-switcher-note">
          <Spinner decorative /> Listing conversations…
        </div>
      ) : 'error' in listed ? (
        <div className="branch-switcher-note" role="alert">
          {listed.error}
        </div>
      ) : (
        <div ref={treeRef} className="branch-tree" role="tree" aria-label="Conversations and branches" onKeyDown={treeKeys}>
          {rows.map(renderRow)}
        </div>
      )}
      <div className="branch-actions" role="group" aria-label="Conversation actions">
        {action('Fork this conversation', <GitBranch aria-hidden="true" />, forkBlocked, onFork, 'fork')}
        {onHandOff &&
          handOffSubject &&
          action(
            'Hand off to parent',
            <CornerLeftUp aria-hidden="true" />,
            switchBlocked ?? subjectBusy,
            () => onHandOff(handOffSubject, list),
            'handoff',
            `Hand “${handOffSubject.title}” to the conversation it was forked from`
          )}
        {action('New conversation', <Plus aria-hidden="true" />, newBlocked, onNew, 'new')}
        {action('Find, rename or delete…', <Search aria-hidden="true" />, manageBlocked, onManage, 'manage')}
      </div>
    </div>,
    document.body
  );
}

/** A fork to hand off to its parent (#5178): its lineage as listed, with whether that parent is deleted. */
export type HandOffSubject = Pick<ConversationSummary, 'id' | 'title' | 'lineage'>;

/**
 * The chat's head title: the switcher's trigger, its family's branch count and what is going on in other
 * conversations, with Rename beside it, which edits the name in place.
 */
export function ConversationSwitcher({
  conversation,
  title,
  opening,
  list,
  head,
  switchBlocked,
  manageBlocked,
  renameBlocked,
  forkBlocked,
  newBlocked,
  onPick,
  onFork,
  onNew,
  onManage,
  onHandOff
}: {
  conversation: Conversation;
  title: string;
  opening: string;
  /** The project's conversations as the head last read them (useConversationList), or null while unread. */
  list: ConversationSummary[] | null;
  /** The chat's head, which the popover hangs under: read as it opens, since it mounts after the first render. */
  head: RefObject<HTMLElement | null>;
  /** Why another conversation can't be opened now (a message being sent), or null. */
  switchBlocked: string | null;
  /** Why the conversation manager can't be opened now, or null. */
  manageBlocked: string | null;
  renameBlocked: string | null;
  forkBlocked: string | null;
  newBlocked: string | null;
  onPick: (id: string) => void;
  onFork: () => void;
  onNew: () => void;
  onManage: () => void;
  /** Hand a fork's work to its parent, or a new conversation once that is deleted (#5178). */
  onHandOff?: (c: HandOffSubject, list: ConversationSummary[] | null) => void;
}) {
  const [shown, setShown] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const [renaming, setRenaming] = useState<{ id: string; text: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const runs = useStore((s) => s.aiRuns ?? NO_RUNS);
  const unread = useStore((s) => s.chatUnread) ?? NO_UNREAD;
  // The switcher and Rename belong to the conversation and opening they were opened in.
  useEffect(() => {
    setShown(false);
    setRenaming(null);
  }, [conversation.id, opening]);
  const branches = useMemo(
    () => (list ? familyBranches(branchForest(list, conversation as unknown as ConversationSummary), conversation.id) : 0),
    [list, conversation]
  );
  // What goes on in the other conversations, most pressing first: a question waiting, a request working, one queued,
  // something new to read.
  const elsewhere = Object.values(runs).filter((r) => r.conversationId && r.conversationId !== conversation.id);
  const status = elsewhere.some((r) => r.status === 'awaiting-input')
    ? { kind: 'waiting', text: 'A request in another conversation is waiting for your answer' }
    : elsewhere.some((r) => r.status !== 'queued')
      ? { kind: 'running', text: 'The AI is working in another conversation' }
      : elsewhere.length
        ? { kind: 'queued', text: 'A request in another conversation is waiting its turn' }
        : Object.keys(unread).some((k) => unread[k] && k !== conversation.id)
          ? { kind: 'unread', text: 'Another conversation has a reply you haven’t read' }
          : null;

  const startRename = () => {
    if (renameBlocked) return void toast(`Can’t rename this conversation: ${renameBlocked}`, 'info');
    setShown(false);
    setRenaming({ id: conversation.id, text: title });
  };
  const stopRename = () => {
    setRenaming(null);
    // Back to the title, unless the keyboard or a click went somewhere else meanwhile (the blur that saved it).
    requestAnimationFrame(() => {
      const at = document.activeElement;
      if (!at || at === document.body) trigger.current?.focus();
    });
  };
  const saveRename = async () => {
    if (!renaming || saving) return;
    const name = cleanTitle(renaming.text);
    if (!name) return toast(`A conversation’s name needs some text, up to ${TITLE_MAX} characters.`, 'info');
    if (name === title) return stopRename();
    if (renameBlocked) return toast(`Can’t rename this conversation: ${renameBlocked}`, 'info');
    setSaving(true);
    const id = renaming.id;
    const r = await api.ai.renameConversation(id, name, opening).then(
      (v) => ({ ok: true as const, title: v.title }),
      (e: unknown) => ({ ok: false as const, message: errorText(e) })
    );
    setSaving(false);
    if (getState().snapshot?.workspaceKey !== opening) return;
    if (!r.ok) {
      toast(`“${title}” couldn’t be renamed. ${r.message || 'Try again.'}`, 'error');
      return field.current?.focus();
    }
    renamedConversation(id, r.title);
    stopRename();
  };

  if (renaming && renaming.id === conversation.id)
    return (
      <form
        className="chat-rename"
        onSubmit={(e) => {
          e.preventDefault();
          void saveRename();
        }}
      >
        <input
          ref={field}
          className="input"
          aria-label="Conversation name"
          maxLength={TITLE_MAX * 2}
          autoFocus
          value={renaming.text}
          disabled={saving}
          onFocus={(e) => e.currentTarget.select()}
          onChange={(e) => setRenaming({ ...renaming, text: e.target.value })}
          onKeyDown={(e) => {
            if (isImeComposing(e)) return;
            if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              stopRename();
            }
          }}
          onBlur={() => {
            // Away from the field, the name is kept as typed; unchanged, nothing is saved.
            if (!saving) void saveRename();
          }}
        />
      </form>
    );

  return (
    <>
      <Tooltip label={title} state={status ? `${status.text}. Switch conversations and branches` : 'Switch conversations and branches'}>
        <button
          ref={trigger}
          type="button"
          className="chat-switcher"
          aria-haspopup="dialog"
          aria-expanded={shown}
          // Its name is what it does; the conversation open now is what describes it, so a title never reads as another
          // control's name ("New conversation").
          aria-label="Conversations and branches"
          aria-describedby={`${titleId}${branches > 0 ? ` ${titleId}-n` : ''}${status ? ` ${titleId}-e` : ''}`}
          data-conversation-switcher
          onClick={() => setShown((s) => !s)}
        >
          <span id={titleId} className="chat-title">
            {title}
          </span>
          {branches > 0 && (
            <span className="chat-branches" id={`${titleId}-n`} data-branch-count={branches}>
              <GitBranch aria-hidden="true" />
              {branches}
              <span className="sr-only"> {branches === 1 ? 'branch' : 'branches'}</span>
            </span>
          )}
          {status && (
            <span className={`chat-elsewhere ${status.kind}`} data-elsewhere={status.kind}>
              <span className="sr-only" id={`${titleId}-e`}>
                {status.text}
              </span>
            </span>
          )}
          <ChevronDown className="caret" aria-hidden="true" />
        </button>
      </Tooltip>
      <Tooltip label="Rename conversation" state={renameBlocked ? `Can’t rename now: ${renameBlocked}` : undefined}>
        <button
          type="button"
          className="icon-btn sm chat-rename-btn"
          aria-label="Rename conversation"
          aria-disabled={renameBlocked ? true : undefined}
          onClick={startRename}
        >
          <Pencil />
        </button>
      </Tooltip>
      {shown && (
        <SwitcherPopover
          anchor={head}
          switchBlocked={switchBlocked}
          manageBlocked={manageBlocked}
          open={conversation}
          opening={opening}
          forkBlocked={forkBlocked}
          newBlocked={newBlocked}
          onPick={(id) => {
            setShown(false);
            onPick(id);
          }}
          onFork={() => {
            setShown(false);
            onFork();
          }}
          onNew={() => {
            setShown(false);
            onNew();
          }}
          onManage={() => {
            setShown(false);
            onManage();
          }}
          {...(onHandOff
            ? {
                onHandOff: (c, all) => {
                  setShown(false);
                  onHandOff(c, all);
                }
              }
            : {})}
          onClose={(back) => {
            setShown(false);
            if (back) trigger.current?.focus();
          }}
        />
      )}
    </>
  );
}

/**
 * Where the fork open in the chat came from, in one line under the head: its parent, to go back to, at the reply it
 * was forked from, or the parent's name as it was, said to be deleted.
 */
export function LineageBar({
  conversation,
  list,
  switchBlocked,
  onPick,
  onHandOff
}: {
  conversation: Pick<Conversation, 'id' | 'lineage'>;
  list: ConversationSummary[] | null;
  /** Why another conversation can't be opened now (a message being sent), or null. */
  switchBlocked: string | null;
  onPick: (id: string) => void;
  /** Hand this fork's work to its parent, or a new conversation once that is deleted (#5178). */
  onHandOff?: () => void;
}) {
  const from = lineageOf(conversation, list);
  // A fork still being made has nothing finished to hand on yet, here as in the switcher (#5180).
  const busy = useStore((s) => {
    const r = Object.values(s.aiRuns ?? NO_RUNS).find((x) => x.conversationId === conversation.id);
    return !!(r && runLabel(conversation.id, r));
  });
  if (!from) return null;
  const handOffWhy = switchBlocked ?? (busy ? 'This branch is still being made' : null);
  const handOff = onHandOff && (
    <Tooltip
      label={
        from.deleted
          ? 'The parent was deleted: start a new conversation with this branch named (@Branch) in its message box. Nothing is applied or merged.'
          : `Open “${from.title}” with this branch named (@Branch) in its message box. Nothing is applied or merged until you send it.`
      }
      state={handOffWhy ?? undefined}
    >
      <button
        type="button"
        className="link-btn chat-lineage-handoff"
        aria-label="Hand off to parent"
        aria-disabled={handOffWhy ? true : undefined}
        data-lineage-handoff
        onClick={() => (handOffWhy ? toast(handOffWhy, 'info') : onHandOff())}
      >
        Hand off
      </button>
    </Tooltip>
  );
  return (
    <div className="chat-lineage" data-lineage-parent={from.parentId}>
      <CornerLeftUp aria-hidden="true" />
      {/* The parent first, its name the part that gives way (#5180): the reply it was forked at stays whole after it. */}
      {from.deleted ? (
        <span className="chat-lineage-text">
          <span className="chat-lineage-name">From “{from.title}”</span>
          <span className="chat-lineage-at">
            , <span className="chat-lineage-gone">since deleted</span>, at {replyPhrase(from.turnNumber)}
          </span>
        </span>
      ) : (
        <span className="chat-lineage-text">
          <span className="chat-lineage-lead">From&nbsp;</span>
          <Tooltip label={`Open “${from.title}”`} state={switchBlocked ?? undefined}>
            <button
              type="button"
              className="link-btn chat-lineage-parent"
              aria-disabled={switchBlocked ? true : undefined}
              onClick={() => (switchBlocked ? toast(switchBlocked, 'info') : onPick(from.parentId))}
            >
              {from.title}
            </button>
          </Tooltip>
          <span className="chat-lineage-at">&nbsp;at {replyPhrase(from.turnNumber)}</span>
        </span>
      )}
      {handOff}
    </div>
  );
}
