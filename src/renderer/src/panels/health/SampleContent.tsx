import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { FileText, Image as ImageIcon, PanelBottom, PanelTop, Settings, SquarePen, Type } from 'lucide-react';
import type { Diagnostic } from '@shared/api';
import { keptSampleKey } from '@pipeline/sample-content';
import { Tooltip } from '../../components/Tooltip';
import { getState, keepSampleContent, setState, useStore } from '../../store';
import type { ProjectState } from '@shared/types';
import { aiHandoffOffered, viewRole } from '../../lib/remote-session';
import { destinationForDiagnostic, destinationLabel, diagnosticTarget } from '../../lib/destinations';
import { openEditorDestination } from '../../lib/open-destination';
import { sampleInventory, type SampleArea, type SampleItem } from '../../lib/sample-review';
import { diagnosticHandoff } from '@shared/seoHandoff';
import { AiHandoffButton } from '../../components/AiHandoff';
import { DisclosureMark, ignoreHeldKey } from '../../components/ui';
import { plural } from './status';
import { reachable, reachableTarget, showElement, HealthRow, offeredFix } from './parts';

/** Up to this many sample items, every place is listed open; past it, each is folded to its name and count. */
const SAMPLES_OPEN_UP_TO = 12;

/**
 * Places listed, and items an open place lists, at first and with each Show more (#5315): a large site's sample content
 * is not all drawn as the dialog opens. A folded place draws none of its items.
 */
export const SAMPLES_AT_ONCE = 20;

const AREA_ICONS: Record<SampleArea['kind'], ReactNode> = {
  page: <FileText aria-hidden="true" />,
  header: <PanelTop aria-hidden="true" />,
  footer: <PanelBottom aria-hidden="true" />,
  other: <FileText aria-hidden="true" />,
  site: <Settings aria-hidden="true" />
};

/** Where a place's items are, in a sentence: "on the Home page", "in the shared footer", "in Site settings". */
const AREA_PHRASE: Record<SampleArea['kind'], (name: string) => string> = {
  page: (n) => `on the ${n}`,
  header: () => 'in the shared header',
  footer: () => 'in the shared footer',
  other: (n) => `in ${n}`,
  site: () => 'in Site settings'
};

/** Words quoted in a sentence, cut short at a word. */
const quote = (words: string) =>
  `“${
    words.length > 40
      ? `${words
          .slice(0, 40)
          .replace(/\s+\S*$/, '')
          .replace(/[\s,;:.]+$/, '')}…`
      : words
  }”`;

/**
 * The sample content the website still shows (pipeline/sample-content.ts): words and photos that came with the starter or
 * a section's design. It is the author's to replace or keep, not a fault, so it is listed apart from what needs fixing,
 * after it and flat on the panel. By place (a page, the shared header or footer, Site settings), folded to its name and
 * count once there are many, then by section; each item named in short with what it still shows, the way to its field,
 * and Keep as is. A place's items, or all of them, are kept at once; the dialog's footer offers Undo for the last keep.
 */
export function SampleContent({
  samples,
  state,
  readOnly,
  focusOnOpen,
  resume
}: {
  samples: Diagnostic[];
  state: ProjectState;
  readOnly: boolean;
  focusOnOpen: boolean;
  /** Set here: lands on where the author left off, if anywhere; false when there is nowhere. */ resume: {
    current: (() => boolean) | null;
  };
}) {
  const headId = useId();
  const baseId = useId();
  // A guest (#1853) replaces what its role reaches; keeping any as it is stays the host's to decide.
  const role = useStore(viewRole);
  const offersAi = useStore(aiHandoffOffered);
  const keeps = !readOnly && !role;
  // A copy editor (#1318) replaces words and pictures while the host has not paused it.
  const copyEditing = useStore((s) => !!s.snapshot?.readOnly?.copyOnly && !s.snapshot.readOnly.copyOnly.paused);
  const areas = useMemo(() => sampleInventory(state, samples), [state, samples]);
  const total = areas.reduce((n, a) => n + a.count, 0);
  const workspaceKey = useStore((s) => s.snapshot?.workspaceKey ?? '');
  // The places the author opened, kept for this opening of the project (store sampleReview): leaving to rewrite a
  // field and coming back finds them as they were. The first time, all open when there are few, folded when many.
  const review = useStore((s) => (s.sampleReview?.workspaceKey === workspaceKey ? s.sampleReview : null));
  const open = useMemo<ReadonlySet<string>>(
    () => new Set(review ? review.open : total <= SAMPLES_OPEN_UP_TO || areas.length === 1 ? areas.map((a) => a.key) : []),
    [review, total, areas]
  );
  const remember = (next: { open?: string[]; at?: { area: string; key: string; index: number } | null }) => {
    const was = getState().sampleReview;
    const now = was?.workspaceKey === workspaceKey ? was : { workspaceKey, open: [...open], at: null };
    setState({ sampleReview: { ...now, ...next } });
  };
  const listRef = useRef<HTMLUListElement>(null);
  // An open place's row stays stuck over the top of the scroller while its items scroll under it. Its height, a wrapped
  // name included, is written on the place, so an item Tab reaches stops below the row rather than behind it
  // (Health.css, .sample-area-body).
  const headSizes = useMemo(
    () =>
      typeof ResizeObserver === 'undefined'
        ? null
        : new ResizeObserver((entries) => {
            for (const e of entries)
              e.target.parentElement?.style.setProperty('--sample-head-h', `${Math.ceil((e.target as HTMLElement).offsetHeight)}px`);
          }),
    []
  );
  useEffect(() => () => headSizes?.disconnect(), [headSizes]);
  // How many places are listed, and how many items each open place lists (#5315), for this opening of the dialog.
  const [placesShown, setPlacesShown] = useState(SAMPLES_AT_ONCE);
  const [itemsShown, setItemsShown] = useState<Record<string, number>>({});
  /** The first item Show more added in a place, to take focus once it is drawn, or the first place it added. */
  const [moreFocus, setMoreFocus] = useState<{ area: string; index: number } | { place: number } | null>(null);
  useEffect(() => {
    if (!moreFocus) return;
    setMoreFocus(null);
    const list = listRef.current;
    if ('place' in moreFocus) return void list?.querySelectorAll<HTMLElement>('.sample-area-toggle')[moreFocus.place]?.focus();
    const area = list?.querySelector<HTMLElement>(`[data-area="${CSS.escape(moreFocus.area)}"]`);
    const row = area?.querySelectorAll<HTMLElement>('.health-row')[moreFocus.index];
    if (!row) return;
    row.tabIndex = -1;
    row.focus();
  }, [moreFocus]);
  /** Make sure the place `area` is listed and its item at `index` drawn, for landing on it. */
  const reach = (area: string, index: number) => {
    const at = areas.findIndex((a) => a.key === area);
    if (at >= placesShown) setPlacesShown(Math.ceil((at + 1) / SAMPLES_AT_ONCE) * SAMPLES_AT_ONCE);
    if (index >= (itemsShown[area] ?? SAMPLES_AT_ONCE))
      setItemsShown((was) => ({ ...was, [area]: Math.ceil((index + 1) / SAMPLES_AT_ONCE) * SAMPLES_AT_ONCE }));
  };
  // Where focus goes once a kept item's row is gone: the item that takes its place, the one before it, or its place.
  const refocus = useRef<{ area: string; index: number } | null>(null);
  const keys = samples.map(keptSampleKey).join('\n');
  useEffect(() => {
    const at = refocus.current;
    const active = document.activeElement;
    if (!at || (active && active !== document.body && active.isConnected)) return;
    refocus.current = null;
    const area = listRef.current?.querySelector<HTMLElement>(`[data-area="${CSS.escape(at.area)}"]`);
    const rows = area ? [...area.querySelectorAll<HTMLElement>('.sample-keep')] : [];
    (
      rows[at.index] ??
      rows[at.index - 1] ??
      area?.querySelector<HTMLElement>('.sample-area-toggle') ??
      document.getElementById(headId)
    )?.focus();
  }, [keys, headId]);
  // Back where the author left off (from the summary's Sample content): that place open, and the item they went to, or
  // the one now in its place once it was replaced or kept, or the place itself once it has none left.
  const landing = useRef<{ area: string; key: string; index: number; from: Element | null } | null>(null);
  // How many renders the landing has waited for its place and item to be drawn: a few at most (#5315).
  const waited = useRef(0);
  resume.current = () => {
    const at = review?.at;
    const area = at && areas.find((a) => a.key === at.area);
    if (!at || !area) return false;
    landing.current = { ...at, from: document.activeElement };
    waited.current = 0;
    // The item may be past what the place lists at first: as far as it, or where it was, is drawn.
    const items = area.sections.flatMap((sec) => sec.items);
    const now = items.findIndex((it) => keptSampleKey(it.d) === at.key);
    reach(at.area, Math.min(now >= 0 ? now : at.index, items.length - 1));
    if (!open.has(at.area)) remember({ open: [...open, at.area] });
    else land();
    return true;
  };
  function land() {
    const at = landing.current;
    if (!at) return;
    // Once the author has moved on, the landing is theirs no longer.
    const focused = document.activeElement;
    if (focused !== at.from && focused !== document.body && focused !== null) {
      landing.current = null;
      return;
    }
    // Until the place is open and drawn as far as the item (resume asks for both), the landing waits for that render;
    // past a few, the list changed meanwhile, and it lands on what there is, or not at all once the place is gone.
    const place = listRef.current?.querySelector<HTMLElement>(`[data-area="${CSS.escape(at.area)}"]`);
    const rows = place ? [...place.querySelectorAll<HTMLElement>('.health-row')] : [];
    const area = areas.find((a) => a.key === at.area);
    const now = area ? area.sections.flatMap((sec) => sec.items).findIndex((it) => keptSampleKey(it.d) === at.key) : -1;
    const reached =
      !area || rows.some((r) => r.dataset.sample === at.key) || rows.length > Math.min(now >= 0 ? now : at.index, area.count - 1);
    const waiting = !place || !reached;
    if (waiting && ++waited.current <= 3) {
      // The item moved past what was drawn (a finding came or went before it): that far is drawn now.
      if (area && now >= rows.length) reach(at.area, now);
      return;
    }
    landing.current = null;
    if (!place) return;
    const row = rows.find((r) => r.dataset.sample === at.key) ?? rows[at.index] ?? rows[rows.length - 1];
    const target = row?.querySelector<HTMLElement>('.health-actions .btn') ?? place.querySelector<HTMLElement>('.sample-area-toggle');
    target?.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    target?.focus({ preventScroll: true });
  }
  useEffect(() => land());
  /** Bulk keeps take focus to Undo, which stays when the rows they kept are gone. */
  const toUndo = () => requestAnimationFrame(() => document.querySelector<HTMLElement>('.health-receipt button')?.focus());
  const toggle = (key: string) => remember({ open: open.has(key) ? [...open].filter((k) => k !== key) : [...open, key] });
  /** What is left once `n` more are kept, said with what was kept. */
  const left = (n: number) => (total - n > 0 ? ` ${plural(total - n, 'sample item')} left.` : '');
  const keepAll = () => {
    keepSampleContent(samples.map(keptSampleKey), `Kept all ${plural(total, 'sample item')} as they are.`);
    toUndo();
  };
  const keepArea = (a: SampleArea) => {
    keepSampleContent(
      a.sections.flatMap((sec) => sec.items.map((it) => keptSampleKey(it.d))),
      a.count === 1
        ? `Kept the sample item ${AREA_PHRASE[a.kind](a.name)} as it is.${left(1)}`
        : `Kept the ${plural(a.count, 'sample item')} ${AREA_PHRASE[a.kind](a.name)} as they are.${left(a.count)}`
    );
    toUndo();
  };
  const keepOne = (item: SampleItem, area: string, index: number) => {
    refocus.current = { area, index };
    keepSampleContent([keptSampleKey(item.d)], `Kept ${item.words ? quote(item.words) : item.what} as it is.${left(1)}`);
  };
  const row = (item: SampleItem, area: string, index: number) => {
    const d = item.d;
    const dest = reachable(destinationForDiagnostic(state, d), role, state);
    const target = dest ? null : reachableTarget(diagnosticTarget(state, d), role, state);
    const fix = offeredFix(offersAi, role, () => diagnosticHandoff(state, d));
    return (
      <HealthRow
        // By its own place and value: one kept never hands the next its row (and its focused Keep as is) by order.
        key={keptSampleKey(d)}
        sample={keptSampleKey(d)}
        rule={d}
        tone="quiet"
        icon={item.photo ? <ImageIcon /> : <Type />}
        actions={
          <>
            {/* Leaving to rewrite it remembers it, so the review carries on from here. */}
            {dest ? (
              <button
                className="btn btn-sm"
                onClick={() => (remember({ at: { area, key: keptSampleKey(d), index } }), openEditorDestination(dest))}
              >
                {destinationLabel(dest)}
              </button>
            ) : target ? (
              <button
                className="btn btn-sm"
                onClick={() => (remember({ at: { area, key: keptSampleKey(d), index } }), showElement(target))}
              >
                Show on page
              </button>
            ) : null}
            {fix && (
              <AiHandoffButton
                label="Fix with AI"
                request={() => (
                  remember({ at: { area, key: keptSampleKey(d), index } }),
                  diagnosticHandoff(getState().snapshot?.state ?? state, d)
                )}
              />
            )}
            {keeps && (
              <button className="btn btn-sm btn-ghost sample-keep" onClick={() => keepOne(item, area, index)} {...ignoreHeldKey}>
                Keep as is
              </button>
            )}
          </>
        }
      >
        <span className="sample-what">{item.what}</span>
        {item.words && (
          // The whole of it is read out and shown on hover; on screen it keeps to the line, its closing quote in view.
          <Tooltip label={item.words}>
            <span className="sample-words">
              {item.photo && 'sample photo '}“<span className="sample-quote">{item.words}</span>”
            </span>
          </Tooltip>
        )}
      </HealthRow>
    );
  };
  return (
    <section className="health-group quiet health-samples" aria-labelledby={headId} data-group="samples">
      <div className="health-group-head">
        <h3 id={headId} tabIndex={-1} data-autofocus={focusOnOpen || undefined}>
          Sample content <span className="health-count">{total}</span>
        </h3>
        {keeps && total > 1 && (
          <button
            className="btn btn-sm btn-ghost"
            aria-label={`Keep all ${plural(total, 'sample item')} as they are`}
            onClick={keepAll}
            {...ignoreHeldKey}
          >
            Keep all
          </button>
        )}
      </div>
      <p className="health-note">
        <SquarePen aria-hidden="true" />
        <span>
          Words and photos the website still shows from the starter or a section’s design.{' '}
          {!role
            ? readOnly
              ? 'You can replace or keep them once the project is editable.'
              : 'Replace them with your own, or keep the ones you mean to publish.'
            : role === 'viewer'
              ? 'The host replaces or keeps them.'
              : `${!readOnly || copyEditing ? 'Replace them with your own.' : 'You can replace them once the host lets you edit again.'} Keeping one as it is is the host’s choice.`}
        </span>
      </p>
      <ul className="health-list" ref={listRef}>
        {areas.slice(0, placesShown).map((a, ai) => {
          const listId = `${baseId}-a${ai}`;
          const shown = open.has(a.key);
          const limit = itemsShown[a.key] ?? SAMPLES_AT_ONCE;
          let index = 0;
          return (
            <li key={a.key} className="health-place sample-area" data-area={a.key}>
              <div className="sample-area-head" ref={(el) => void (el && headSizes?.observe(el))}>
                <h4>
                  <button
                    type="button"
                    className="sample-area-toggle"
                    aria-expanded={shown}
                    aria-controls={listId}
                    onClick={() => toggle(a.key)}
                  >
                    <DisclosureMark />
                    {AREA_ICONS[a.kind]}
                    <span className="sample-area-name">{a.name}</span>
                    <span className="health-count">{a.count}</span>
                  </button>
                </h4>
                {keeps && areas.length > 1 && (
                  // Named by its own words first, then what it keeps.
                  <button
                    className="btn btn-sm btn-ghost"
                    aria-label={
                      a.count === 1
                        ? `Keep it, the sample item ${AREA_PHRASE[a.kind](a.name)}`
                        : `Keep these ${plural(a.count, 'sample item')} ${AREA_PHRASE[a.kind](a.name)}`
                    }
                    onClick={() => keepArea(a)}
                    {...ignoreHeldKey}
                  >
                    {a.count === 1 ? 'Keep it' : 'Keep these'}
                  </button>
                )}
              </div>
              {/* A folded place draws none of its items; an open one its first, and the rest on request. */}
              <div id={listId} className="sample-area-body" hidden={!shown}>
                {shown &&
                  a.sections.map((sec) => {
                    if (index >= limit) return null;
                    const items = sec.items.slice(0, limit - index);
                    return (
                      <div key={sec.key} className="sample-section">
                        {sec.name && <h5>{sec.name}</h5>}
                        <ul>{items.map((item) => row(item, a.key, index++))}</ul>
                      </div>
                    );
                  })}
                {shown && a.count > limit && (
                  <p className="health-more">
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => {
                        setItemsShown((was) => ({ ...was, [a.key]: limit + SAMPLES_AT_ONCE }));
                        setMoreFocus({ area: a.key, index: limit });
                      }}
                    >
                      Show more {AREA_PHRASE[a.kind](a.name)}
                    </button>
                    <span className="health-more-count">
                      {limit} of {a.count} shown
                    </span>
                  </p>
                )}
              </div>
            </li>
          );
        })}
        {areas.length > placesShown && (
          <li className="health-more">
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => {
                setPlacesShown(placesShown + SAMPLES_AT_ONCE);
                setMoreFocus({ place: placesShown });
              }}
            >
              Show more places
            </button>
            <span className="health-more-count">
              {placesShown} of {areas.length} places shown
            </span>
          </li>
        )}
      </ul>
    </section>
  );
}
