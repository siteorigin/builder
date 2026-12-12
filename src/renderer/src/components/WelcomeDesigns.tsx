/**
 * Welcome's showcase of designs (#5151): the first designs of the Themes view's Featured order, each by its real cover,
 * opening its preview in the Themes view, and a way to see them all there. A first run leads with it, under its own
 * heading and its one action (Browse all themes), and ends it with the number of designs still to see (moreLabel); with
 * projects it follows them at every length of list, with that action beside its heading, so starting another site from
 * a design is always in the same place.
 *
 * It fills in as the catalogue is read, holding nothing of Welcome up (useWelcomeDesigns): while designs may still come
 * (the first check of a fresh install under way), their places are kept so nothing moves when they arrive.
 */
import { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type MouseEvent } from 'react';
import { ArrowRight } from 'lucide-react';
import { setState } from '../store';
import { useI18n, type NamespaceText } from '../lib/i18n';
import type { Design } from '../lib/design-gallery';
import type { ChosenDesign, DesignPick } from '../lib/design-gallery-state';

/** A kind of site a design is for, as its kit says. */
type SiteKind = Design['kit']['siteTypes'][number];
import { CoverNew, designMarks, DesignName, DesignPicture } from './DesignGallery';

/** The design a card opens on in the Themes view: opened there as its gallery would open it. */
export const welcomeDesignChoice = (d: Design): DesignPick => ({ themeId: d.theme.id, starter: d.kit.id });

/**
 * What the way to every design says: how many there are once Welcome can't show them all, so a short row is never
 * taken for the whole catalogue; plainly Browse designs while it can (the Themes view adds each one's styles and pages).
 */
export function browseLabel(t: NamespaceText<'welcome'>['t'], total: number, shown: number): string {
  return total > shown ? t('designs.browseAll', { count: total }) : t('designs.browse');
}

/**
 * What the way to the rest of the designs says at the foot of a first run's: how many more there are once the catalogue
 * has been read (null before then, `total`), so a short grid never reads as the whole catalogue; every design while the
 * count is still to come; nothing once all of them are in sight.
 */
export function moreLabel(t: NamespaceText<'welcome'>['t'], total: number | null, shown: number): string | null {
  if (total === null) return t('designs.viewAll');
  return total > shown ? t('designs.viewMore', { count: total - shown }) : null;
}

/**
 * How many designs the catalogue has, for Welcome to keep places for and to count in Browse while it is read: the
 * answer once there is one, before it the last answer seen (kept for the next launch), so a launch after the first
 * keeps exactly the places its designs will take and says the count from the start. Null before any answer at all.
 */
const KNOWN = 'siteorigin.welcome.designs';
export function useKnownDesigns(count: number, pending: boolean): number | null {
  useEffect(() => {
    if (pending || count === 0) return;
    try {
      localStorage.setItem(KNOWN, String(count));
    } catch {
      // Storage refused: the next launch keeps every place, as a first one does.
    }
  }, [count, pending]);
  if (!pending) return count;
  let known = 0;
  try {
    known = Number(localStorage.getItem(KNOWN)) || 0;
  } catch {
    known = 0;
  }
  return known > 0 ? Math.max(known, count) : null;
}

/** A large monitor's window, where Welcome's designs run four a row (Welcome.css, the same query), three elsewhere. */
const WIDE = '(min-width: 1800px) and (min-height: 1000px)';
const wideQuery = () => window.matchMedia(WIDE);
export function useWideWelcome(): boolean {
  return useSyncExternalStore(
    (changed) => {
      const mq = wideQuery();
      mq.addEventListener('change', changed);
      return () => mq.removeEventListener('change', changed);
    },
    () => wideQuery().matches
  );
}

/** A first run's grid: how many designs a row, and how many rows. */
export interface FirstRunLayout {
  cols: 2 | 3 | 4;
  rows: 1 | 2;
}

/** The fewest columns a first run's grid takes at `width`: pictures large enough to judge a design by. */
export function firstRunCols(width: number): 2 | 3 | 4 {
  return width < 736 ? 2 : width < 1060 ? 3 : 4;
}

/**
 * The grid a first run shows, from the room the pane has: as few columns as its width allows (firstRunCols), more
 * when that is what lets two rows fit above the foot of the designs (the way to the rest and to a blank site), and one
 * row of at least three only when no two rows fit at all. Each candidate is judged by the height its own cards' words
 * would take at its own card width (`caption`), never by the grid on screen, so the choice cannot flip back and forth as
 * a different grid wraps its names differently.
 */
export function chooseFirstRunLayout(width: number, room: number, caption: (cardWidth: number) => number, gap: number): FirstRunLayout {
  // As many columns as cards of the narrowest width a picture is still read at (FIRST_RUN_CARD_MIN, the grid's own
  // minimum in Welcome.css) fit, so the grid this chooses is always the one CSS draws.
  const fit = Math.max(1, Math.floor((width + gap) / (FIRST_RUN_CARD_MIN + gap)));
  const least = Math.min(firstRunCols(width), fit);
  for (let cols = least; cols <= Math.min(4, fit); cols++) {
    const card = (width - (cols - 1) * gap) / cols;
    if (2 * (card * (10 / 16) + caption(card)) + gap <= room) return { cols: Math.max(2, cols) as 2 | 3 | 4, rows: 2 };
  }
  return { cols: Math.max(2, Math.min(Math.max(3, least), fit, 4)) as 2 | 3 | 4, rows: 1 };
}

/** The narrowest a first run's card is drawn (Welcome.css, `.welcome-hero .welcome-design-grid`). */
export const FIRST_RUN_CARD_MIN = 176;

/** What sets the height of a card's words: its box, its two lines, and the widest name, Preview and kind of site seen. */
export interface CaptionMetrics {
  padBlock: number;
  padInline: number;
  rowGap: number;
  colGap: number;
  nameLine: number;
  kindLine: number;
  go: number;
  name: number;
  kind: number;
}

/**
 * The card's words as Welcome.css draws them, with a long name and kind of site ("Restaurants, cafés and venues") for
 * the widths: what the places kept while the catalogue is read stand for, so the grid they hold is the one that comes.
 */
export const CAPTION_DEFAULTS: CaptionMetrics = {
  padBlock: 26,
  padInline: 28,
  rowGap: 2,
  colGap: 12,
  nameLine: 20,
  kindLine: 18,
  go: 72,
  name: 120,
  kind: 190
};

/** How many lines `text` px of words take in `room` px, allowing for the space a line break leaves at a word's end. */
const linesFor = (text: number, room: number) => (text <= room ? 1 : Math.ceil(text / Math.max(1, room * 0.85)));

/** The height of a card's words at `cardWidth`. */
export function captionHeight(m: CaptionMetrics, cardWidth: number): number {
  const content = cardWidth - m.padInline;
  return m.padBlock + linesFor(m.name, content - m.go - m.colGap) * m.nameLine + m.rowGap + linesFor(m.kind, content) * m.kindLine;
}

/** The metrics of the cards on screen, the widest words only ever growing, so a grid that shows fewer never undoes one. */
function measureCaptions(grid: HTMLElement, seen: CaptionMetrics): CaptionMetrics {
  const cards = [...grid.querySelectorAll<HTMLElement>('.welcome-design')];
  if (!cards.length) return seen;
  const copy = cards[0].querySelector<HTMLElement>('.design-copy');
  const nameEl = cards[0].querySelector<HTMLElement>('.design-name > strong');
  const kindEl = cards[0].querySelector<HTMLElement>('.welcome-design-kind');
  const go = cards[0].querySelector<HTMLElement>('.welcome-design-go');
  if (!copy || !nameEl) return seen;
  const ctx = document.createElement('canvas').getContext('2d');
  const width = (el: Element | null, font: string) => {
    if (!ctx || !el?.textContent) return 0;
    ctx.font = font;
    return ctx.measureText(el.textContent.trim()).width;
  };
  const c = getComputedStyle(copy);
  const n = getComputedStyle(nameEl);
  const k = kindEl ? getComputedStyle(kindEl) : null;
  return {
    padBlock: parseFloat(c.paddingTop) + parseFloat(c.paddingBottom),
    padInline: parseFloat(c.paddingLeft) + parseFloat(c.paddingRight),
    rowGap: parseFloat(c.rowGap) || 0,
    colGap: parseFloat(c.columnGap) || 0,
    nameLine: parseFloat(n.lineHeight) || seen.nameLine,
    kindLine: (k && parseFloat(k.lineHeight)) || seen.kindLine,
    go: Math.max(seen.go, go?.offsetWidth ?? 0),
    name: Math.max(seen.name, ...cards.map((card) => width(card.querySelector('.design-name > strong'), n.font))),
    kind: Math.max(seen.kind, ...(k ? cards.map((card) => width(card.querySelector('.welcome-design-kind'), k.font)) : [0]))
  };
}

export function useFirstRunLayout(active: boolean): FirstRunLayout {
  const [layout, setLayout] = useState<FirstRunLayout>(() => ({ cols: 3, rows: window.innerHeight < 760 ? 1 : 2 }));
  const metrics = useRef<CaptionMetrics>(CAPTION_DEFAULTS);
  useLayoutEffect(() => {
    if (!active) return;
    const main = document.querySelector<HTMLElement>('.welcome-main');
    const hero = main?.querySelector<HTMLElement>('.welcome-hero');
    if (!main || !hero) return;
    const measure = () => {
      const grid = hero.querySelector<HTMLElement>('.hero-designs .welcome-design-grid');
      if (!grid?.firstElementChild) return;
      const m = (metrics.current = measureCaptions(grid, metrics.current));
      const gap = parseFloat(getComputedStyle(grid).rowGap) || 0;
      // The foot of the designs, or its room while the catalogue is read (one 36px button, the hero's gap above it).
      const foot = hero.querySelector<HTMLElement>('.hero-designs-foot');
      const below =
        (parseFloat(getComputedStyle(hero).rowGap) || 0) +
        (foot ? foot.offsetHeight + (parseFloat(getComputedStyle(foot).marginTop) || 0) : 36);
      const top = grid.getBoundingClientRect().top - main.getBoundingClientRect().top + main.scrollTop;
      const room = main.clientHeight - (parseFloat(getComputedStyle(main).paddingBottom) || 0) - top - below;
      const next = chooseFirstRunLayout(grid.clientWidth, room, (card) => captionHeight(m, card), gap);
      setLayout((was) => (was.cols === next.cols && was.rows === next.rows ? was : next));
    };
    const observer = new ResizeObserver(measure);
    observer.observe(main);
    observer.observe(hero);
    measure();
    return () => observer.disconnect();
  }, [active]);
  return layout;
}

/** Opens the Themes view from `e`'s button: on `design`'s preview, or on the gallery. */
export function browseDesigns(e: MouseEvent<HTMLButtonElement>, design?: ChosenDesign | null) {
  setState({ themesOpen: true, themesOpener: e.currentTarget, themesDesign: design ?? null });
}

/** A design Welcome shows, with the kind of site its card says it is for. */
export interface ShownDesign {
  design: Design;
  kind: SiteKind | undefined;
}

/** Whether `a` sorts before `b`, element by element. */
const earlier = (a: readonly number[], b: readonly number[]) => {
  const k = a.findIndex((v, i) => v !== b[i]);
  return k >= 0 && a[k] < b[k];
};

/**
 * Up to `max` designs, chosen for the range of sites on offer, one at a time: the next is a design for a kind of site
 * no card has said yet, from the theme with the fewest cards so far (the first in Featured order among equals), its
 * first such design. A short row so shows as many kinds of site, from as many themes, as it has room for, and no theme
 * gets a second card while another with something new to show has none. Once every kind on offer has been said, the
 * kinds start over. Each card says the kind it was chosen for.
 */
export function acrossThemes(designs: readonly Design[], max: number): ShownDesign[] {
  const byTheme = new Map<string, Design[]>();
  for (const d of designs) byTheme.set(d.theme.id, [...(byTheme.get(d.theme.id) ?? []), d]);
  const queues = [...byTheme.values()];
  const picks = queues.map(() => 0);
  const out: ShownDesign[] = [];
  const kinds = new Set<SiteKind>();
  const unsaid = (d: Design) => d.kit.siteTypes.find((k) => !kinds.has(k));
  while (out.length < max && queues.some((q) => q.length > 0)) {
    // The best candidate: one saying a new kind first, then the theme with fewest cards, then Featured order.
    let best: { q: number; i: number; kind: SiteKind | undefined; key: number[] } | null = null;
    queues.forEach((queue, q) =>
      queue.forEach((d, i) => {
        const kind = unsaid(d);
        const key = [kind === undefined ? 1 : 0, picks[q], q, i];
        if (!best || earlier(key, best.key)) best = { q, i, kind, key };
      })
    );
    const chosen = best as { q: number; i: number; kind: SiteKind | undefined } | null;
    if (!chosen) break;
    if (chosen.kind === undefined && kinds.size > 0) {
      kinds.clear();
      continue;
    }
    const [design] = queues[chosen.q].splice(chosen.i, 1);
    const kind = chosen.kind ?? design.kit.siteTypes[0];
    if (kind) kinds.add(kind);
    picks[chosen.q] += 1;
    out.push({ design, kind });
  }
  return out;
}

export function WelcomeDesigns({
  designs,
  fresh,
  pending,
  max,
  title,
  marks: marked = true,
  disabled = false,
  cols,
  reserve = false,
  className = ''
}: {
  designs: readonly Design[];
  fresh: ReadonlySet<string>;
  /** Designs may still come: their places are kept. */
  pending: boolean;
  /** How many designs to show at most. */
  max: number;
  /**
   * The section's heading, with Browse designs beside it. Without one the section is the designs alone, named by
   * `label`: a first run's heading and its Browse designs are Welcome's own.
   */
  title?: string;
  /** New on the designs new since the Themes view was last looked at: none on a first run, where all are new to the person. */
  marks?: boolean;
  disabled?: boolean;
  /** Designs a row, where the caller has measured them (a first run, useFirstRunLayout). */
  cols?: number;
  /** On the very first launch, keep every place until the catalogue answers: a first run's grid has its foot under it. */
  reserve?: boolean;
  className?: string;
}) {
  const uid = useId();
  // A card that leaves (the window narrowing its grid, useFirstRunLayout, or the catalogue's answer replacing it) takes the
  // focus with it: the last card still there takes it, never the page.
  const grid = useRef<HTMLUListElement>(null);
  const focusedIn = useRef(false);
  const { t } = useI18n('welcome');
  const picked = acrossThemes(designs, max);
  const shown = picked.map((p) => p.design);
  const shownKeys = shown.map((d) => d.key).join('\n');
  useEffect(() => {
    if (!focusedIn.current || (document.activeElement && document.activeElement !== document.body)) return;
    const cards = grid.current?.querySelectorAll<HTMLElement>('.welcome-design');
    cards?.[cards.length - 1]?.focus();
  }, [max, shownKeys]);
  // New only where it tells the designs in sight apart, as in the Themes view. Installed is never said here: it is no
  // reason to choose a design, and what a download involves is said in the preview.
  const markNew = marked && designMarks(shown, fresh).fresh;
  // While designs may still come, their places are kept, so nothing moves under someone reading or aiming at it: once
  // the catalogue has been read before, exactly the places its designs will take; on the very first launch, every place
  // a first run's grid has (`reserve`), so the way to the rest under it never moves, else one row's, so a short catalogue
  // lands with nothing taken away and a long one only adds a row below.
  const known = useKnownDesigns(designs.length, pending);
  const places = pending ? Math.max(0, Math.min(max, known ?? (reserve ? max : Math.min(max, 3))) - shown.length) : 0;
  const count = shown.length + places;
  return (
    <section
      className={`welcome-designs ${className}`.trim()}
      aria-labelledby={title ? `${uid}-title` : undefined}
      aria-label={title ? undefined : t('designs.label')}
      aria-busy={places > 0 || undefined}
    >
      {title && (
        <header className="welcome-designs-head">
          <h2 id={`${uid}-title`}>{title}</h2>
          <button type="button" className="btn welcome-browse" disabled={disabled} onClick={(e) => browseDesigns(e)}>
            {browseLabel(t, known ?? designs.length, shown.length)}
            <ArrowRight aria-hidden="true" />
          </button>
        </header>
      )}
      <ul
        ref={grid}
        className="welcome-design-grid"
        onFocus={() => (focusedIn.current = true)}
        onBlur={(e) => (focusedIn.current = e.currentTarget.contains(e.relatedTarget as Node | null))}
        aria-label={title ? t('designs.label') : undefined}
        style={
          {
            '--designs': count,
            '--designs-3': Math.min(count, 3),
            '--designs-4': Math.min(count, 4),
            // Never more columns than cards (a catalogue of three keeps a row of three), and never fewer than three.
            ...(cols ? { '--cols': Math.min(cols, Math.max(3, count)) } : {})
          } as CSSProperties
        }
      >
        {picked.map(({ design: d, kind }, i) => {
          const isNew = markNew && fresh.has(d.key);
          return (
            <li key={d.key}>
              <button
                type="button"
                className="design-card welcome-design"
                data-design={d.key}
                disabled={disabled}
                aria-labelledby={`${uid}-${i}-name`}
                aria-describedby={[isNew && `${uid}-${i}-new`, kind && `${uid}-${i}-kind`, `${uid}-preview`].filter(Boolean).join(' ')}
                onClick={(e) => browseDesigns(e, welcomeDesignChoice(d))}
              >
                <DesignPicture theme={d.theme} starter={d.kit.id} variation={d.kit.variation} anyStyle />
                {isNew && <CoverNew id={`${uid}-${i}-new`} />}
                <span className="design-copy">
                  {/* The gallery's own name, then the kind of site the design is for: what a newcomer chooses by. Its
                      theme and pages are the Themes view's and the preview's to say, so the picture keeps the card. */}
                  <DesignName name={d.kit.name} id={`${uid}-${i}-name`} newId={`${uid}-${i}-new`} />
                  {kind && (
                    <span className="welcome-design-kind" id={`${uid}-${i}-kind`}>
                      {t(`siteType.${kind}`)}
                      <span className="sr-only">.</span>
                    </span>
                  )}
                  {/* Said where the choice is made, not only in the pitch: a card opens a preview, it makes nothing. */}
                  <span className="welcome-design-go" aria-hidden="true">
                    <span className="welcome-design-go-label">{t('designs.preview')}</span>
                    <ArrowRight />
                  </span>
                </span>
              </button>
            </li>
          );
        })}
        {Array.from({ length: places }, (_, i) => (
          <li key={`place-${i}`} className="welcome-design-place" aria-hidden="true">
            <span className="starter-art" />
            <span className="design-copy">
              <span className="welcome-design-line" />
              <span className="welcome-design-line short" />
            </span>
          </li>
        ))}
      </ul>
      <span className="sr-only" id={`${uid}-preview`}>
        {t('designs.opensPreview')}
      </span>
    </section>
  );
}
