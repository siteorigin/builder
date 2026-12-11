/**
 * Welcome's showcase of designs (#5151): the first designs of the Themes view's Featured order, each by its real cover,
 * opening its preview in the Themes view, and a way to see them all there. A first run leads with it, under its own
 * heading and its one action (Browse designs); with projects it follows them at every length of list, with that action
 * beside its heading, so starting another site from a design is always in the same place.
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
import { CoverNew, designMarks, DesignName, DesignPicture, ThemeLine } from './DesignGallery';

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

/**
 * How many rows of designs a first run shows: two where the pane has room for both under the heading with the way to a
 * blank site still in sight, else one. Measured from the cards as drawn (their height follows the window's width as
 * well as its height), again whenever the pane or the hero changes size; before the first measure, a guess from the
 * window's height.
 */
export function useFirstRunRows(active: boolean): 1 | 2 {
  const [rows, setRows] = useState<1 | 2>(() => (window.innerHeight < 820 ? 1 : 2));
  useLayoutEffect(() => {
    if (!active) return;
    const main = document.querySelector<HTMLElement>('.welcome-main');
    const hero = main?.querySelector<HTMLElement>('.welcome-hero');
    if (!main || !hero) return;
    const measure = () => {
      const grid = hero.querySelector<HTMLElement>('.hero-designs .welcome-design-grid');
      const first = grid?.firstElementChild as HTMLElement | null | undefined;
      if (!grid || !first) return;
      // The way to a blank site, or its room while the catalogue is read (a line of 26px, set 8px into the gap above it).
      const blank = hero.querySelector<HTMLElement>('.welcome-blank');
      const gap = parseFloat(getComputedStyle(hero).rowGap) || 0;
      const below = gap + (blank ? blank.offsetHeight + (parseFloat(getComputedStyle(blank).marginTop) || 0) : 26 - 8);
      const top = grid.getBoundingClientRect().top - main.getBoundingClientRect().top + main.scrollTop;
      const room = main.clientHeight - (parseFloat(getComputedStyle(main).paddingBottom) || 0) - top - below;
      const two = 2 * first.offsetHeight + (parseFloat(getComputedStyle(grid).rowGap) || 0);
      setRows(room >= two ? 2 : 1);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(main);
    observer.observe(hero);
    measure();
    return () => observer.disconnect();
  }, [active]);
  return rows;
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
  className?: string;
}) {
  const uid = useId();
  // A card that leaves (the window narrowing its rows, useFirstRunRows, or the catalogue's answer replacing it) takes the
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
  // reason to choose a design, and what a download involves is said in the preview (ThemeLine).
  const markNew = marked && designMarks(shown, fresh).fresh;
  // While designs may still come, their places are kept, so nothing moves under someone reading or aiming at it: once
  // the catalogue has been read before, exactly the places its designs will take; on the very first launch, one row's,
  // so a short catalogue lands with nothing taken away and a long one only adds a row below.
  const known = useKnownDesigns(designs.length, pending);
  const places = pending ? Math.max(0, Math.min(max, known ?? Math.min(max, 3)) - shown.length) : 0;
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
        style={{ '--designs': count, '--designs-3': Math.min(count, 3), '--designs-4': Math.min(count, 4) } as CSSProperties}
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
                aria-describedby={[isNew && `${uid}-${i}-new`, kind && `${uid}-${i}-kind`, `${uid}-${i}-theme`, `${uid}-preview`]
                  .filter(Boolean)
                  .join(' ')}
                onClick={(e) => browseDesigns(e, welcomeDesignChoice(d))}
              >
                <DesignPicture theme={d.theme} starter={d.kit.id} variation={d.kit.variation} anyStyle />
                {isNew && <CoverNew id={`${uid}-${i}-new`} />}
                <span className="design-copy">
                  {/* The gallery's own name and theme line, so a design reads the same here as in the Themes view, with
                      the kind of site it is for between them: a card here has no description to say so. */}
                  <DesignName name={d.kit.name} id={`${uid}-${i}-name`} newId={`${uid}-${i}-new`} />
                  {kind && (
                    <span className="welcome-design-kind" id={`${uid}-${i}-kind`}>
                      {t(`siteType.${kind}`)}
                      <span className="sr-only">.</span>
                    </span>
                  )}
                  <ThemeLine theme={d.theme} id={`${uid}-${i}-theme`} mark={false} pages={d.kit.pages.length} />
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
