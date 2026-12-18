import {
  Fragment,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
  type ReactNode
} from 'react';
import { FileText, Newspaper, PanelBottom, PanelTop, Settings, SquarePen } from 'lucide-react';
import type { Diagnostic } from '@shared/api';
import { keptSampleKey, samplePlace } from '@pipeline/sample-content';
import { commitOps, getState, keepSampleContent, setState, shownAt, useStore, type SampleSpot } from '../../store';
import type { ProjectState } from '@shared/types';
import { aiHandoffOffered, viewRole } from '../../lib/remote-session';
import { destinationForDiagnostic, destinationLabel, diagnosticTarget, sampleFieldDestination } from '../../lib/destinations';
import { openEditorDestination } from '../../lib/open-destination';
import { listOf } from '../../lib/list-of';
import { contentMode } from '../../lib/content-mode';
import { afterLanding } from '../../lib/pending';
import { ASKED_FOR, requestDraft, sampleRetired } from '../../lib/page-settings';
import { draftableSampleEntries, draftedPageText, retirablePage, sampleEntriesDraft, untouchedStarterPage } from '../../lib/sample-retire';
import { sampleInventory, splitQuotedName, type SampleArea, type SampleItem } from '../../lib/sample-review';
import { entryNounLower, inSentence } from '@shared/collections';
import { pluralNoun } from '@shared/content';
import { diagnosticHandoff } from '@shared/seoHandoff';
import { AiHandoffButton } from '../../components/AiHandoff';
import { DisclosureMark, ignoreHeldKey } from '../../components/ui';
import { Thumb } from '../../components/AssetPicture';
import { GroupRulesMenu } from './HealthRules';
import { plural } from './status';
import { reachable, reachableTarget, showElement, HealthRow, offeredFix } from './parts';

/**
 * What the website shows, on up to three lines at rest. Where that cuts it short (measured, as it renders), a button under
 * it shows the rest, and hides it again: the end of a sentence can be the part that needs checking, by pointer or keyboard.
 */
function SampleWords({ words, label, what }: { words: string; label: string; what: ReactNode }) {
  const ref = useRef<HTMLSpanElement>(null);
  const id = useId();
  const [cut, setCut] = useState(false);
  const [all, setAll] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || all) return;
    const measure = () => setCut(el.scrollHeight > el.clientHeight + 1);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [words, all]);
  return (
    <>
      <span ref={ref} id={id} className={`sample-words${all ? ' all' : ''}`}>
        {words}
      </span>
      <span className="sample-what">
        <span className="sr-only">, </span>
        {what}
        {(cut || all) && (
          <button
            type="button"
            className="link-btn sample-more"
            aria-expanded={all}
            aria-controls={id}
            aria-label={`${all ? 'Show less' : 'Show all'}, ${label}`}
            onClick={() => setAll(!all)}
          >
            {all ? 'Show less' : 'Show all'}
          </button>
        )}
      </span>
    </>
  );
}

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
  collection: <Newspaper aria-hidden="true" />,
  site: <Settings aria-hidden="true" />
};

/** Where a place's items are, in a sentence: "on the Home page", "in the shared footer", "in Site settings". */
const AREA_PHRASE: Record<SampleArea['kind'], (name: string) => string> = {
  page: (n) => `on the ${n}`,
  header: () => 'in the shared header',
  footer: () => 'in the shared footer',
  other: (n) => `in ${n}`,
  collection: (n) => `in ${n}`,
  site: () => 'in Site settings'
};

/** A place as it is said: its name, and for a page sharing its name with another, its address. */
const placeName = (a: SampleArea) => (a.where ? `${a.name}, ${a.where}` : a.name);

/** A place's Keep all, as it reads: "Keep all 31 on this page", "Keep all 2". */
const keepAllLabel = (a: SampleArea) => `Keep all ${a.count}${a.kind === 'page' ? ' on this page' : ''}`;

/** What an item's actions take with its words: " and 3 other details", or nothing. */
const others = (item: SampleItem) => (item.also.length ? ` and ${plural(item.also.length, 'other detail')}` : '');

/** An item named for its actions: what holds it and its words ("Supporting text “Four steps…”"). */
const itemName = (item: SampleItem) => (item.words ? `${item.what} ${quote(item.words)}${others(item)}` : item.what);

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
 * Places whose retirement has been asked for and not answered yet (#6940), by project and place: asked once, from the
 * click until the project shows the change (or ASKED_FOR has passed), however often Project health closes and opens
 * meanwhile.
 */
const asking = new Set<string>();
/** Each Sample content drawn, to draw its places' buttons again as one is asked for or answered, the one that asked gone or not. */
const askingSeen = new Set<() => void>();
let askingAt = 0;
const askingChanged = () => {
  askingAt++;
  askingSeen.forEach((seen) => seen());
};
const seeAsking = (seen: () => void) => {
  askingSeen.add(seen);
  return () => void askingSeen.delete(seen);
};

/** A retirement under way in Sample content (#6940): see SampleContent's `retired`. */
type RetireHandOff = { opening: string; keys: Set<string>; area: string; placeIndex: number; text?: string };

/** Focus let go of: nowhere, or caught by Project health's summary, where the dialog puts it once its control goes. */
const dropped = (el: Element | null) => !el || el === document.body || !el.isConnected || el.classList.contains('health-summary');

/**
 * Once a retirement (#6940) has left nothing in the sample review: focus on the footer's Undo of it (the receipt saying
 * `text`, when given) as soon as it is offered, while Project health is open on the project it was made in and focus is
 * let go of, or still on `from` (where the dialog put it as it opened). The reply can come a moment after the findings.
 */
export function focusRetireUndo(opening: string, text?: string, from?: Element | null): void {
  const until = Date.now() + 3000;
  const wait = () => {
    const s = getState();
    const at = document.activeElement;
    if (s.modal?.kind !== 'health' || s.snapshot?.workspaceKey !== opening || (!dropped(at) && (!from || at !== from))) return;
    const said = s.healthRuleReceipt?.workspaceKey === opening && (!text || s.healthRuleReceipt.text === text);
    const undo = said ? document.querySelector<HTMLElement>('.health-receipt .health-receipt-undo') : null;
    if (undo) undo.focus();
    else if (Date.now() < until) requestAnimationFrame(wait);
  };
  requestAnimationFrame(wait);
}

/**
 * The sample content the website still shows (pipeline/sample-content.ts): words and photos that came with the starter or
 * a section's design. It is the author's to replace or keep, not a fault, so it is listed apart from what needs fixing,
 * after it and flat on the panel. By place (a page, the shared header or footer, Site settings), folded to its name and
 * count once there are many, then by section; each item named in short with what it still shows, the way to its field,
 * and Keep as is. A place's items, or all of them, are kept at once; the dialog's footer offers Undo for the last keep.
 * A page the business has no use for is deleted or made a draft from its place, and a collection's sample entries are
 * moved to drafts from theirs (#6940), each as one step the footer offers back.
 */
export function SampleContent({
  samples,
  state,
  readOnly,
  focusOnOpen,
  resume,
  onArrowKeys
}: {
  samples: Diagnostic[];
  state: ProjectState;
  readOnly: boolean;
  focusOnOpen: boolean;
  /**
   * Set here: lands on `to` (an Undo's), or else where the author left off, if anywhere; false when there is nowhere.
   */
  resume: {
    current: ((to?: SampleSpot) => boolean) | null;
  };
  /** Called as the keyboard first reaches an item's actions, for the hint the dialog's footer gives about Up and Down. */
  onArrowKeys?: () => void;
}) {
  const headId = useId();
  const baseId = useId();
  // A guest (#1853) replaces what its role reaches; keeping any as it is stays the host's to decide.
  const role = useStore(viewRole);
  const offersAi = useStore(aiHandoffOffered);
  const keeps = !readOnly && !role;
  // Content mode (#2403) keeps how the site is arranged: no page is deleted or made a draft, so none is offered here.
  const arranges = useStore((s) => !contentMode(s.snapshot));
  // A copy editor (#1318) replaces words and pictures while the host has not paused it.
  const copyEditing = useStore((s) => !!s.snapshot?.readOnly?.copyOnly && !s.snapshot.readOnly.copyOnly.paused);
  const areas = useMemo(() => sampleInventory(state, samples), [state, samples]);
  const total = areas.reduce((n, a) => n + a.count, 0);
  const workspaceKey = useStore((s) => s.snapshot?.workspaceKey ?? '');
  // Photos are shown as themselves, from the local preview, once it runs.
  const devUrl = useStore((s) => (s.runtime.state === 'ready' ? s.runtime.url : null));
  // Each item's name for its actions, and where two would say the same, what tells them apart, as little as does: the
  // place, then the section by its full name, then its position in the place, then, for places of one name, a number.
  const names = useMemo(() => {
    const all = areas.flatMap((a) => {
      let n = 0;
      return a.sections.flatMap((sec) => sec.items.map((item) => ({ item, a, sec: sec.name ?? '', n: n++ })));
    });
    const steps: Array<(x: (typeof all)[number]) => string> = [
      (x) => `, ${x.a.kind === 'page' ? `the ${placeName(x.a)}` : AREA_PHRASE[x.a.kind](placeName(x.a))}`,
      (x) => {
        if (!x.sec) return '';
        const t = splitQuotedName(x.sec, []);
        return `, ${t.words ? `${t.kind} ${quote(t.words)}` : t.kind}`;
      },
      (x) => `, item ${x.n + 1}`
    ];
    const counted = (labels: string[]) => {
      const n = new Map<string, number>();
      for (const l of labels) n.set(l, (n.get(l) ?? 0) + 1);
      return n;
    };
    let labels = all.map((x) => itemName(x.item));
    for (const step of steps) {
      const n = counted(labels);
      labels = labels.map((l, i) => (n.get(l)! > 1 ? l + step(all[i]) : l));
    }
    const n = counted(labels);
    const seen = new Map<string, number>();
    labels = labels.map((l) => (n.get(l)! > 1 ? `${l}, ${seen.set(l, (seen.get(l) ?? 0) + 1).get(l)}` : l));
    return new Map(all.map((x, i) => [x.item, labels[i]]));
  }, [areas]);
  /** The checks this group's items come from, for its one menu of check options. */
  const codes = useMemo(() => [...new Set(samples.map((d) => d.code))], [samples]);
  // The places the author opened, kept for this opening of the project (store sampleReview): leaving to rewrite a
  // field and coming back finds them as they were. The first time, all open when there are few, folded when many.
  const review = useStore((s) => (s.sampleReview?.workspaceKey === workspaceKey ? s.sampleReview : null));
  const open = useMemo<ReadonlySet<string>>(
    () => new Set(review ? review.open : total <= SAMPLES_OPEN_UP_TO || areas.length === 1 ? areas.map((a) => a.key) : []),
    [review, total, areas]
  );
  const remember = (next: { open?: string[]; at?: (SampleSpot & { placeIndex?: number; retired?: true }) | null }) => {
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
            // A section's name, stuck under it, likewise on the section (--sample-sec-h).
            for (const e of entries)
              e.target.parentElement?.style.setProperty(
                e.target.tagName === 'H5' ? '--sample-sec-h' : '--sample-head-h',
                `${Math.ceil((e.target as HTMLElement).offsetHeight)}px`
              );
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
    // Its first action, so Tab and the arrows carry on from there; a row with none is focused itself.
    const action = row.querySelector<HTMLElement>('.health-actions button');
    if (!action) row.tabIndex = -1;
    (action ?? row).focus();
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
  const sampleKeys = samples.map(keptSampleKey);
  const keys = sampleKeys.join('\n');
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
  // An Undo's landing (`until`) waits on the clock rather than renders: what it brought back is listed once the project
  // says so, and lands on that or on the heading, never on another item.
  const landing = useRef<(SampleSpot & { from: Element | null; until?: number }) | null>(null);
  // How many renders the landing has waited for its place and item to be drawn: a few at most (#5315).
  const waited = useRef(0);
  resume.current = (to) => {
    const at = to ?? review?.at;
    if (!at) return false;
    let area = areas.find((a) => a.key === at.area);
    // A place retired from a dialog (#6940) is passed over once, on the way back: landed on for now while it is still
    // listed (its findings come a moment after the change), and handed on once they have gone.
    if (!to && review?.at?.retired) {
      remember({ at: { ...review.at, retired: undefined } });
      if (area && review.at.placeIndex !== undefined) handOff(area, review.at.placeIndex, undefined, getState().healthRuleReceipt?.text);
    }
    if (!area && !to) {
      // Its place has nothing left (the last of it was rewritten): the place that took its row, or the last one.
      const placeIndex = review?.at?.placeIndex;
      area = placeIndex === undefined ? undefined : areas[Math.min(placeIndex, areas.length - 1)];
      if (!area) return false;
      landing.current = { area: area.key, key: '', index: 0, place: true, from: document.activeElement };
      waited.current = 0;
      reach(area.key, 0);
      land();
      return true;
    }
    // An Undo lands on what it brought back, once it is listed again: the item's Keep, or the place, open or folded as
    // it was, where it was on screen.
    // An Undo queued while Sample content was gone brings the rest of its own two seconds.
    const until = to ? (to.until ?? Date.now() + 2000) : undefined;
    landing.current = { ...at, from: document.activeElement, ...(until ? { until } : {}) };
    waited.current = 0;
    if (until) window.setTimeout(land, Math.max(0, until - Date.now()) + 50);
    if (!area || at.place) {
      if (area) reach(at.area, 0);
      land();
      return true;
    }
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
    const back = rows.find((r) => r.dataset.sample === at.key);
    const reached = at.place || !!back || (!at.until && (!area || rows.length > Math.min(now >= 0 ? now : at.index, area.count - 1)));
    const waiting = !place || !reached;
    if (waiting && (at.until ? Date.now() < at.until : ++waited.current <= 3)) {
      // Its place, or the item, is past what was drawn (a finding came or went before it): that far is drawn now.
      if (area && !place) reach(at.area, 0);
      else if (area && now >= rows.length) reach(at.area, now);
      return;
    }
    landing.current = null;
    const row = at.place ? null : at.until ? back : (back ?? rows[at.index] ?? rows[rows.length - 1]);
    const target = !place
      ? null
      : at.until
        ? at.place
          ? place.querySelector<HTMLElement>('.sample-area-toggle')
          : (row?.querySelector<HTMLElement>('.sample-keep') ?? row?.querySelector<HTMLElement>('.health-actions button'))
        : (row?.querySelector<HTMLElement>('.health-actions button') ?? place.querySelector<HTMLElement>('.sample-area-toggle'));
    // An Undo whose item never came back (replaced meanwhile) lands on Sample content's heading.
    if (!target) return void (at.until && document.getElementById(headId)?.focus());
    const scroller = target.closest<HTMLElement>('.health-body');
    const mark = (at.place ? place : row) ?? target;
    if (at.until && at.top !== undefined && scroller) {
      // Back where it was on screen, as if it had never gone.
      scroller.scrollTop += mark.getBoundingClientRect().top - scroller.getBoundingClientRect().top - at.top;
      target.focus({ preventScroll: true });
      target.scrollIntoView({ block: 'nearest' });
      return;
    }
    target.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    target.focus({ preventScroll: true });
  }
  useEffect(() => land());
  useEffect(
    () => () => {
      resume.current = null;
    },
    [resume]
  );
  /** Bulk keeps take focus to Undo, which stays when the rows they kept are gone. */
  const toUndo = () => requestAnimationFrame(() => document.querySelector<HTMLElement>('.health-receipt .sample-undo')?.focus());
  const toggle = (key: string) => remember({ open: open.has(key) ? [...open].filter((k) => k !== key) : [...open, key] });
  /** What is left once `n` more are kept, said with what was kept. */
  const left = (n: number) => (total - n > 0 ? ` ${plural(total - n, 'sample item')} left.` : '');
  const keepAll = () => {
    keepSampleContent(
      samples.map(keptSampleKey),
      `Kept all ${plural(total, 'sample item')} as they are.`,
      undefined,
      `Listed all ${plural(total, 'sample item')} again.`
    );
    toUndo();
  };
  // Where focus goes once a kept place's row is gone: the place that takes its row, the one before it, or the heading.
  const placeFocus = useRef<number | null>(null);
  useEffect(() => {
    const at = placeFocus.current;
    if (at === null) return;
    placeFocus.current = null;
    const toggles = [...(listRef.current?.querySelectorAll<HTMLElement>('.sample-area-toggle') ?? [])];
    const to = toggles[at] ?? toggles[at - 1] ?? document.getElementById(headId);
    to?.focus({ preventScroll: true });
    to?.scrollIntoView({ block: 'nearest' });
  }, [keys, headId]);
  /** How far down the dialog's scroller `el` is, for an Undo to put what it brings back there again. */
  const offset = (el: Element | null | undefined) => {
    const scroller = el?.closest('.health-body');
    return el && scroller ? el.getBoundingClientRect().top - scroller.getBoundingClientRect().top : undefined;
  };
  const keepArea = (a: SampleArea, index: number) => {
    keepSampleContent(
      a.sections.flatMap((sec) => sec.items.map((it) => keptSampleKey(it.d))),
      a.count === 1
        ? `Kept the sample item ${AREA_PHRASE[a.kind](placeName(a))} as it is.${left(1)}`
        : `Kept the ${plural(a.count, 'sample item')} ${AREA_PHRASE[a.kind](placeName(a))} as they are.${left(a.count)}`,
      { area: a.key, key: '', index: 0, place: true, top: offset(listRef.current?.querySelector(`[data-area="${CSS.escape(a.key)}"]`)) },
      a.count === 1
        ? `Listed the sample item ${AREA_PHRASE[a.kind](placeName(a))} again.`
        : `Listed the ${plural(a.count, 'sample item')} ${AREA_PHRASE[a.kind](placeName(a))} again.`
    );
    // The review carries on at the next place; once nothing is left, at Undo.
    if (a.count >= total) toUndo();
    else placeFocus.current = index;
  };
  const keepOne = (item: SampleItem, place: SampleArea, placeIndex: number, index: number) => {
    // The next item takes focus; the last of a place hands it to the next place, and the last of all to Undo.
    if (total <= 1) toUndo();
    else if (place.count <= 1) placeFocus.current = placeIndex;
    else refocus.current = { area: place.key, index };
    const key = keptSampleKey(item.d);
    const top = offset(listRef.current?.querySelector(`[data-area="${CSS.escape(place.key)}"] [data-sample="${CSS.escape(key)}"]`));
    const said = `${item.words ? quote(item.words) : item.what}${others(item)}`;
    keepSampleContent(
      [key],
      `Kept ${said} as ${item.also.length ? 'they are' : 'it is'}.${left(1)}`,
      { area: place.key, key, index, top },
      `Listed ${said} again.`
    );
  };
  /**
   * A retirement under way (#6940): the findings it takes out of the review, where they are listed and that place's
   * row, so focus carries on once they have gone (whenever the project says so, before or after its reply): at the
   * place's first item left, or the place that takes its row. Only while focus is still on that place, or let go of;
   * the author moving elsewhere meanwhile ends it. `text`: what the footer says of it once it is made.
   */
  const retired = useRef<RetireHandOff | null>(null);
  const handOff = (
    a: SampleArea,
    placeIndex: number,
    keys = a.sections.flatMap((sec) => sec.items.map((it) => keptSampleKey(it.d))),
    text?: string
  ): RetireHandOff =>
    (retired.current = { opening: workspaceKey, keys: new Set(keys), area: a.key, placeIndex, ...(text ? { text } : {}) });
  // Places of this project whose retirement is asked for and not answered yet (see `asking`), drawn held meanwhile.
  useSyncExternalStore(seeAsking, () => askingAt);
  const held = (key: string) => asking.has(`${workspaceKey}\n${key}`);
  const ask = (key: string) => {
    if (held(key)) return false;
    asking.add(`${workspaceKey}\n${key}`);
    askingChanged();
    return true;
  };
  const answered = (key: string, opening = workspaceKey) => {
    if (asking.delete(`${opening}\n${key}`)) askingChanged();
  };
  /** A retirement asked for takes over from where a keep before it was still to send focus; a keep after it, never. */
  const takeOver = () => {
    placeFocus.current = null;
    refocus.current = null;
  };
  // The author moving focus to anything but the place (or to where the dialog catches focus let go of) ends it.
  useEffect(() => {
    const moved = (e: FocusEvent) => {
      const r = retired.current;
      const to = e.target instanceof Element ? e.target : null;
      if (!r || dropped(to) || landing.current?.area === r.area) return;
      if (!listRef.current?.querySelector(`[data-area="${CSS.escape(r.area)}"]`)?.contains(to)) retired.current = null;
    };
    document.addEventListener('focusin', moved);
    return () => document.removeEventListener('focusin', moved);
  }, []);
  useEffect(() => {
    const r = retired.current;
    if (!r) return;
    const list = listRef.current;
    const place = list?.querySelector<HTMLElement>(`[data-area="${CSS.escape(r.area)}"]`);
    const active = document.activeElement;
    // A landing on its way to the place (resume, on the way back from a dialog) counts as on it.
    const ours = dropped(active) || !!place?.contains(active) || landing.current?.area === r.area;
    if (!ours || r.opening !== workspaceKey) return void (retired.current = null);
    if (sampleKeys.some((k) => r.keys.has(k))) return;
    // The place, with items of its own left, or the one that takes its row: drawn first when it is past those listed.
    const stays = areas.some((a) => a.key === r.area);
    const next = stays ? r.area : areas[Math.min(r.placeIndex, areas.length - 1)]?.key;
    const to = next ? list?.querySelector<HTMLElement>(`[data-area="${CSS.escape(next)}"]`) : null;
    if (next && !to && areas.findIndex((a) => a.key === next) >= placesShown) return reach(next, 0);
    retired.current = null;
    const target = !to
      ? document.getElementById(headId)
      : ((stays ? to.querySelector<HTMLElement>('.sample-keep') : null) ?? to.querySelector<HTMLElement>('.sample-area-toggle'));
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: 'nearest' });
  }, [keys, placesShown, workspaceKey]); // eslint-disable-line react-hooks/exhaustive-deps
  // Nothing left in the review: Sample content goes while Project health stays, and focus goes to the footer's Undo.
  useEffect(
    () => () => {
      const r = retired.current;
      if (!r) return;
      retired.current = null;
      focusRetireUndo(r.opening, r.text);
    },
    []
  );
  /**
   * Deleting a page, or making it a draft, from its place (#6940), through the same review as Pages: the dialog asks
   * what its links, menu items and old addresses do, and comes back here, carrying on at the next place. A draft that
   * no link holds back is made at once, as in Pages, and said in the footer with its Undo.
   */
  const retirePage = (a: SampleArea, placeIndex: number, how: 'delete' | 'draft') => {
    const page = a.pageId && Object.hasOwn(state.pages, a.pageId) ? state.pages[a.pageId] : null;
    if (!page || held(a.key)) return;
    takeOver();
    remember({ at: { area: a.key, key: '', index: 0, place: true, placeIndex } });
    if (how === 'delete') return setState({ modal: { kind: 'delete-page', pageId: page.id, back: 'samples' } });
    // Made at once when no link holds it back; else its dialog takes over, and the way back hands on (resume).
    const text = draftedPageText(page.title);
    const opening = workspaceKey;
    ask(a.key);
    const mine = handOff(a, placeIndex, undefined, text);
    requestDraft(page.id, `Make page ${page.title} a draft`, {
      text,
      answered: (made) => {
        answered(a.key, opening);
        if (!made && retired.current === mine) retired.current = null;
      }
    });
  };
  /**
   * Moving the sample entries a collection's place lists to drafts, in one step (#6940): those still the starter's and
   * on the website once any field being written has landed, in the project as it is then. The footer says which pages
   * still lead to the collection, with the step's Undo.
   */
  const moveEntries = (a: SampleArea, placeIndex: number) => {
    const collectionId = a.collectionId;
    if (!collectionId || !ask(a.key)) return;
    const listed = a.sections.flatMap((sec) => sec.items.map((it) => it.d));
    const opening = workspaceKey;
    takeOver();
    afterLanding(() => {
      const s = getState();
      const snap = s.snapshot;
      if (!snap || snap.workspaceKey !== opening || !Object.hasOwn(snap.state.collections ?? {}, collectionId))
        return void answered(a.key, opening);
      const collection = snap.state.collections[collectionId];
      // One kept as it is meanwhile stays where it is.
      const kept = new Set(s.keptSampleContent);
      const still = listed.filter((d) => !kept.has(keptSampleKey(d)));
      const plan = sampleEntriesDraft(snap.state, collection, draftableSampleEntries(snap.state, collectionId, still));
      if (!plan) return void answered(a.key, opening);
      const moved = new Set(plan.ids);
      const mine = handOff(
        a,
        placeIndex,
        still
          .filter((d) => {
            const at = samplePlace(d);
            return at?.kind === 'entry' && moved.has(at.entryId);
          })
          .map(keptSampleKey),
        plan.text
      );
      void commitOps(plan.operations, plan.label, undefined, snap.revision).then(async (r) => {
        if (r?.ok) {
          sampleRetired(plan.text, r);
          // Answered once the project shows it, so a second ask sees the entries drafts.
          await shownAt(r.revision, r.workspaceKey, ASKED_FOR);
        } else if (retired.current === mine) retired.current = null;
        answered(a.key, opening);
      });
    });
  };
  /**
   * What an open place can retire, read once for each state of the project, as a place first draws: whether its page is
   * the starter's as a whole and can be retired, or how many of its collection's entries can be moved to drafts.
   */
  const retiring = useMemo(() => {
    const read = new Map<string, { whole: boolean; retirable: boolean } | { entries: number } | null>();
    return (a: SampleArea) => {
      if (!read.has(a.key))
        read.set(
          a.key,
          a.kind === 'page' && a.pageId
            ? { whole: untouchedStarterPage(state, a.pageId), retirable: retirablePage(state, a.pageId) }
            : a.kind === 'collection' && a.collectionId
              ? {
                  entries: draftableSampleEntries(
                    state,
                    a.collectionId,
                    a.sections.flatMap((sec) => sec.items.map((it) => it.d))
                  ).length
                }
              : null
        );
      return read.get(a.key)!;
    };
  }, [state, areas]);
  /**
   * A page's or a collection's way to retire what the starter put there, at the top of its open place (#6940), where
   * Keep is offered. A page still the starter's as a whole says so wherever it is listed, Home and a read-only project too.
   */
  const retireBar = (a: SampleArea, placeIndex: number) => {
    const can = retiring(a);
    if (a.kind === 'page' && a.pageId) {
      const whole = !!can && 'whole' in can && can.whole;
      const acts = keeps && arranges && !!can && 'retirable' in can && can.retirable;
      if (!whole && !acts) return null;
      const name = `the ${placeName(a)}`;
      return (
        <div className="sample-retire">
          <p className="sample-retire-note">
            {whole &&
              'Every section on this page and its search settings are still as the starter made them, so the whole page is sample content. '}
            {acts && 'Taking a page out of the menu leaves it on the website.'}
          </p>
          {acts && (
            <span className="sample-retire-actions">
              <button
                type="button"
                className="btn btn-sm sample-retire-act"
                aria-disabled={held(a.key) || undefined}
                aria-label={`Make draft, ${name}`}
                onClick={() => retirePage(a, placeIndex, 'draft')}
                {...ignoreHeldKey}
              >
                Make draft
              </button>
              <button
                type="button"
                className="btn btn-sm sample-retire-act"
                aria-disabled={held(a.key) || undefined}
                aria-label={`Delete page, ${name}`}
                onClick={() => retirePage(a, placeIndex, 'delete')}
                {...ignoreHeldKey}
              >
                Delete page…
              </button>
            </span>
          )}
        </div>
      );
    }
    const n = keeps && can && 'entries' in can ? can.entries : 0;
    if (!n || !a.collectionId || !Object.hasOwn(state.collections ?? {}, a.collectionId)) return null;
    const noun = entryNounLower(state.collections[a.collectionId]);
    const label = n === 1 ? `Move the ${noun} to drafts` : `Move ${n === a.count ? 'all ' : ''}${n} ${pluralNoun(noun)} to drafts`;
    return (
      <div className="sample-retire">
        <p className="sample-retire-note">Drafts stay in Content and leave the website.</p>
        <span className="sample-retire-actions">
          <button
            type="button"
            className="btn btn-sm sample-retire-act"
            aria-disabled={held(a.key) || undefined}
            aria-label={`${label}, ${AREA_PHRASE[a.kind](placeName(a))}`}
            onClick={() => moveEntries(a, placeIndex)}
            {...ignoreHeldKey}
          >
            {label}
          </button>
        </span>
      </div>
    );
  };
  const row = (item: SampleItem, place: SampleArea, placeIndex: number, index: number) => {
    const area = place.key;
    const at = { area, key: keptSampleKey(item.d), index, placeIndex };
    const d = item.d;
    const entry = samplePlace(d);
    const dest = reachable(destinationForDiagnostic(state, d), role, state);
    const target = dest ? null : reachableTarget(diagnosticTarget(state, d), role, state);
    const fix = offeredFix(offersAi, role, () => diagnosticHandoff(state, d));
    // Each action named by its item as well, since every row has them: "Keep as is, Supporting text “Four steps…”".
    const name = names.get(item) ?? itemName(item);
    const asset = item.photo && Object.hasOwn(state.assets.assets, item.photo) ? state.assets.assets[item.photo] : null;
    // An entry is opened by what its collection calls it: "Open project".
    const go = dest ? (dest.kind === 'entry' ? `Open ${inSentence(item.what)}` : destinationLabel(dest)) : target ? 'Show on page' : null;
    return (
      <HealthRow
        // By its own place and value: one kept never hands the next its row (and its focused Keep) by order.
        key={keptSampleKey(d)}
        sample={keptSampleKey(d)}
        tone="quiet"
        actionsLabel={name}
        actions={
          <>
            {/* Leaving to rewrite it remembers it, so the review carries on from here. */}
            {go && (
              <button
                className="btn btn-sm sample-go"
                aria-label={`${go}, ${name}`}
                onClick={() => (remember({ at }), dest ? openEditorDestination(dest) : target && showElement(target))}
                // Opening the review lands here: the Enter that opened it, still held, doesn't leave it again.
                {...ignoreHeldKey}
              >
                {go}
              </button>
            )}
            {fix && (
              <AiHandoffButton
                label="Fix with AI"
                name={`Fix with AI, ${name}`}
                iconOnly
                className="icon-btn md sample-ai"
                request={() => (remember({ at }), diagnosticHandoff(getState().snapshot?.state ?? state, d))}
              />
            )}
            {keeps && (
              <button
                className="btn btn-sm btn-ghost sample-keep"
                aria-label={`Keep as is, ${name}`}
                onClick={() => keepOne(item, place, placeIndex, index)}
                {...ignoreHeldKey}
              >
                Keep
              </button>
            )}
          </>
        }
      >
        {item.photo && <Thumb a={asset} devUrl={devUrl} />}
        <span className="sample-body">
          {/* What the website shows first, then what holds it. */}
          {item.words ? (
            <SampleWords
              words={item.words}
              label={name}
              what={
                <>
                  {item.what}
                  {item.photo && <span className="sr-only">, a sample photo</span>}
                </>
              }
            />
          ) : (
            <span className="sample-words">
              {item.what}
              {item.photo && <span className="sr-only">, a sample photo</span>}
            </span>
          )}
          {item.also.length > 0 && (
            <span className="sample-what sample-also">
              <span className="sr-only">. </span>
              Other sample details: {listOf(item.also.map((a) => `${a.label} “${a.words}”`))}
            </span>
          )}
          {item.fields.length > 0 && (
            <span className="sample-what sample-fields">
              <span className="sr-only">. </span>
              Still from the starter:{' '}
              {item.fields.map((f, i) => {
                const to = entry?.kind === 'entry' ? reachable(sampleFieldDestination(state, entry, f.at), role, state) : null;
                return (
                  <Fragment key={JSON.stringify(f.at)}>
                    {i === 0 ? '' : i === item.fields.length - 1 ? ' and ' : ', '}
                    {to ? (
                      <button
                        type="button"
                        className="link-btn linked-text"
                        aria-label={`${f.label}, ${name}`}
                        onClick={() => (remember({ at }), openEditorDestination(to))}
                        {...ignoreHeldKey}
                      >
                        {f.label}
                      </button>
                    ) : (
                      f.label
                    )}
                  </Fragment>
                );
              })}
            </span>
          )}
        </span>
      </HealthRow>
    );
  };
  /**
   * Up and Down, as Tab goes across: from a place to its items and on to the next place, and from an item's action to
   * the same action on the item above or below. Fix with AI goes on to the next item that offers it in the place, past
   * pictures; the others visit every item.
   */
  const onListKey = (e: KeyboardEvent<HTMLUListElement>) => {
    if ((e.key !== 'ArrowDown' && e.key !== 'ArrowUp') || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    const from = e.target as HTMLElement;
    // A place's Keep all moves as its place does, and Show all as its item.
    const own =
      from.closest<HTMLElement>('.health-row') ??
      (from.classList.contains('sample-keep-place')
        ? from.closest('.sample-area-head')?.querySelector<HTMLElement>('.sample-area-toggle')
        : null) ??
      from;
    if (
      own === from
        ? !from.matches('.sample-area-toggle, .sample-retire .btn, .health-more .btn')
        : !from.closest('.health-actions, .sample-more, .sample-keep-place')
    )
      return;
    const stops = [
      ...(listRef.current?.querySelectorAll<HTMLElement>('.sample-area-toggle, .sample-retire .btn, .health-row, .health-more .btn') ?? [])
    ];
    const kind = ['sample-go', 'sample-ai', 'sample-keep'].find((c) => from.classList.contains(c));
    const body = own.closest('.sample-area-body');
    const step = e.key === 'ArrowDown' ? 1 : -1;
    let to: HTMLElement | null = null;
    for (let i = stops.indexOf(own) + step; !to && i >= 0 && i < stops.length; i += step) {
      const stop = stops[i];
      if (!stop.classList.contains('health-row')) to = stop;
      else if (kind === 'sample-ai' && stop.closest('.sample-area-body') === body) to = stop.querySelector<HTMLElement>('.sample-ai');
      else to = (kind && stop.querySelector<HTMLElement>(`.${kind}`)) || stop.querySelector<HTMLElement>('.health-actions button');
    }
    if (!to) return;
    e.preventDefault();
    to.focus();
  };
  /** The footer's hint about Up and Down, once the keyboard reaches an item's actions. */
  const onListFocus = (e: { target: EventTarget }) => {
    const at = e.target as HTMLElement;
    if (onArrowKeys && at.closest('.sample-area-body .health-actions, .sample-area-toggle') && at.matches(':focus-visible')) onArrowKeys();
  };
  return (
    <section className="health-group quiet health-samples" aria-labelledby={headId} data-group="samples">
      <div className="health-group-head">
        <h3 id={headId} tabIndex={-1} data-autofocus={focusOnOpen || undefined}>
          Sample content <span className="health-count">{total}</span>
        </h3>
        <span className="health-group-tools">
          {keeps && total > 1 && (
            <button
              className="btn btn-sm"
              aria-label={`Keep all ${plural(total, 'sample item')} as they are`}
              onClick={keepAll}
              {...ignoreHeldKey}
            >
              Keep all {total}
            </button>
          )}
          <GroupRulesMenu codes={codes} group="Sample content" />
        </span>
      </div>
      <p className="health-note">
        <SquarePen aria-hidden="true" />
        <span>
          Words, photos and collection entries the website still includes from the starter or a section’s design.{' '}
          {!role
            ? readOnly
              ? 'You can replace or keep them once the project is editable.'
              : 'Replace them with your own, or keep the ones you mean to publish.'
            : role === 'viewer'
              ? 'The host replaces or keeps them.'
              : `${!readOnly || copyEditing ? 'Replace them with your own.' : 'You can replace them once the host lets you edit again.'} Keeping one as it is is the host’s choice.`}
        </span>
      </p>
      <ul className="health-list" ref={listRef} onKeyDown={onListKey} onFocus={onListFocus}>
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
                    {...ignoreHeldKey}
                  >
                    <DisclosureMark />
                    {AREA_ICONS[a.kind]}
                    <span className="sample-area-name">{a.name}</span>
                    {a.where && <span className="sample-area-where">{a.where}</span>}
                    <span className="health-count">{a.count}</span>
                  </button>
                </h4>
                {/* An open place of one item has that item's own Keep. */}
                {keeps && areas.length > 1 && !(shown && a.count === 1) && (
                  // Named by its own words first, then what it keeps.
                  // Quiet while folded, so a list of places is read by its names; outlined on an open place's band.
                  <button
                    className={`btn btn-sm${shown ? '' : ' btn-ghost'} sample-keep-place`}
                    aria-label={
                      a.count === 1
                        ? `Keep it, the sample item ${AREA_PHRASE[a.kind](placeName(a))}`
                        : `${keepAllLabel(a)}, ${a.kind === 'page' ? `the ${placeName(a)}` : AREA_PHRASE[a.kind](placeName(a))}`
                    }
                    onClick={() => keepArea(a, ai)}
                    {...ignoreHeldKey}
                  >
                    {a.count === 1 ? 'Keep it' : keepAllLabel(a)}
                  </button>
                )}
              </div>
              {/* A folded place draws none of its items; an open one its first, and the rest on request. */}
              <div id={listId} className="sample-area-body" hidden={!shown}>
                {shown && retireBar(a, ai)}
                {shown &&
                  a.sections.map((sec) => {
                    if (index >= limit) return null;
                    const items = sec.items.slice(0, limit - index);
                    return (
                      <div key={sec.key} className="sample-section">
                        {sec.name &&
                          (() => {
                            const kind = splitQuotedName(sec.name, []).kind;
                            // Two sections of one kind on a place keep the words that tell them apart.
                            const repeated = a.sections.filter((o) => o.name && splitQuotedName(o.name, []).kind === kind).length > 1;
                            const t = splitQuotedName(sec.name, repeated ? [] : sec.items.map((it) => it.words));
                            return (
                              <h5 ref={(el) => void (el && headSizes?.observe(el))}>
                                {t.kind}
                                {t.words && <span className="sample-section-words"> “{t.words}”</span>}
                              </h5>
                            );
                          })()}
                        <ul>{items.map((item) => row(item, a, ai, index++))}</ul>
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
                      Show more {AREA_PHRASE[a.kind](placeName(a))}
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
