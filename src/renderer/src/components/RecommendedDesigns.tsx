/**
 * The designs a startup assistant's answer recommends (#5340), best first, as the gallery's own cards in a carousel the
 * width of the finder's column: one design at a time, the next one's picture showing at the edge, moved by a trackpad's
 * swipe, a mouse's drag (flicked on by its speed), the previous and next buttons over it, or the keyboard's Tab. Each card
 * is the design's cover in the style recommended (its page swiping under the pointer, as in the gallery), its name, its
 * theme (Installed where that tells the designs apart), that style by its colours, and why it fits. Preview opens it in
 * the Themes view, on its stage, in that style; Start opens New project on naming the site, with the design, its style
 * and the name suggested for the site.
 *
 * Each recommendation names the release it was checked against (RecommendedDesign), and is read again from the designs
 * on offer now (chosenDesignTheme): one whose theme, release or style went since is said to be no longer available,
 * with why it was recommended. A theme to download that can't be now (a saved copy of the catalogue) can still be
 * previewed, and says why it can't be started from yet, with Try again, as the gallery's preview does (#5137).
 */
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FocusEvent,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent as ReactPointerEvent
} from 'react';
import { ArrowRight, ChevronLeft, ChevronRight, Eye, Info, LayoutTemplate } from 'lucide-react';
import { findTheme } from '@catalogue/index';
import type { StartupBrief } from '@shared/startup-brief';
import type { RecommendedDesign } from '@shared/startup-chat';
import { setState } from '../store';
import { chosenDesignTheme, designDownloadsFirst, designInstalled, type DesignTheme } from '../lib/design-gallery';
import type { ChosenDesign } from '../lib/design-gallery-state';
import { useProjectThemes } from '../lib/project-themes';
import { useRefusedStarters } from '../lib/starter-refusals';
import { DesignCard, DesignName, DownloadBlocked, StyleSwatches, ThemeLine, shownVariation } from './DesignGallery';
import { Tooltip } from './Tooltip';
import { Spinner } from './ui';

/**
 * The card keyboard focus was last in, by its ID: the one whose control, removed or disabled under the focus, hands it
 * on to another control of the same card. Focus that went elsewhere since is somewhere else, and is left there.
 */
let focusedCard: string | null = null;

/** A held key presses once: its repeats don't press the control that took the place of the one pressed. */
const oncePerPress = (e: KeyboardEvent) => {
  if ((e.key === 'Enter' || e.key === ' ') && e.repeat) e.preventDefault();
};

/** What a card says of a recommended design that isn't on offer any more. */
export const RECOMMENDATION_GONE = 'This design is no longer available.';

/**
 * The design a recommendation names, as the Themes view and New project are handed it, with the brief its answer gave
 * (#5341).
 */
export function recommendedChoice(d: RecommendedDesign, brief?: StartupBrief): ChosenDesign {
  return {
    themeId: d.themeId,
    starter: d.kitId,
    release: d.version,
    ...(d.digest !== undefined ? { digest: d.digest } : {}),
    ...(d.variation ? { variation: d.variation } : {}),
    ...(d.suggestedSiteName?.trim() ? { siteName: d.suggestedSiteName.trim() } : {}),
    ...(brief ? { startupBrief: brief } : {})
  };
}

/** How far a mouse moves, in CSS pixels, before a press on the carousel is a drag rather than a click. */
const DRAG_START = 6;
/** How fast a released drag moves, in CSS pixels a millisecond, to flick on to the next design rather than settle. */
const FLICK_SPEED = 0.3;
/** The drag's last movements a release measures its speed over, in milliseconds. */
const FLICK_WINDOW = 90;

/**
 * A design's own controls in Tab order (its picture is not one), whether or not they are Tab stops now; a design with
 * none (gone from the catalogue, or still being read) is its own stop, so Tab passes through it saying what it is.
 */
const controls = (slide: HTMLElement) => {
  const own = [...slide.querySelectorAll<HTMLElement>('.finder-rec-copy :is(button, a[href]):not(:disabled)')];
  return own.length ? own : [slide];
};

const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
/** Fast away, gently in: the track decelerates onto the design it was sent to, as a thrown thing does. */
const easeOut = (t: number) => 1 - (1 - t) ** 3;

/**
 * The carousel's place and its ways of moving (#5340). `at` is the design in view, and where the track is going while
 * it moves, so the bar, the arrows and the words never step back mid-way; `said`, the design it came to rest on last,
 * which a screen reader is told once the reader moves it by any means. `go` sends it to a design: its own eased motion
 * (snapping paused while it runs), from the speed it was thrown at when a mouse flicks it, at once when motion is
 * reduced. The track's handlers let a mouse drag it (a trackpad's swipe and a touch screen scroll it natively, read
 * when they settle), and bring a design whose control takes the focus into view.
 */
function useCarousel(count: number) {
  const track = useRef<HTMLOListElement>(null);
  const [at, setAtState] = useState(0);
  const atRef = useRef(0);
  const [said, setSaid] = useState<number | null>(null);
  const rested = useRef(0);
  const motion = useRef<number | null>(null);
  const drag = useRef<{
    id: number;
    x: number;
    y: number;
    left: number;
    from: number;
    dragging: boolean;
    samples: { x: number; t: number }[];
  } | null>(null);
  // A drag ends in a click on whatever it was let go over: that click is the drag's, not a press.
  const dragged = useRef(false);

  const setAt = useCallback((i: number) => {
    atRef.current = i;
    setAtState(i);
  }, []);
  /** Come to rest on design `i`: said, when it is another than the last one rested on. */
  const rest = useCallback(
    (i: number) => {
      setAt(i);
      if (i === rested.current) return;
      rested.current = i;
      setSaid(i);
    },
    [setAt]
  );
  const slides = () => [...(track.current?.children ?? [])] as HTMLElement[];
  /** The design nearest the track's start edge. */
  const nearest = useCallback(() => {
    const el = track.current;
    const s = slides();
    if (!el || s.length < 2) return 0;
    const step = Math.abs(s[1].offsetLeft - s[0].offsetLeft) || 1;
    return Math.max(0, Math.min(s.length - 1, Math.round(Math.abs(el.scrollLeft) / step)));
  }, []);
  const stop = useCallback(() => {
    if (motion.current !== null) cancelAnimationFrame(motion.current);
    motion.current = null;
    track.current?.classList.remove('is-moving');
  }, []);
  const go = useCallback(
    (i: number, speed = 0) => {
      const el = track.current;
      const s = slides();
      const target = Math.max(0, Math.min(count - 1, i));
      if (!el || !s[target]) return;
      // Measured from the first design, so a right-to-left track (scrolled by negative offsets) is sent the same way,
      // and kept inside what the track can scroll.
      const offset = s[target].offsetLeft - s[0].offsetLeft;
      const to = Math.sign(offset) * Math.min(Math.abs(offset), el.scrollWidth - el.clientWidth);
      stop();
      setAt(target);
      const from = el.scrollLeft;
      const distance = to - from;
      if (reducedMotion() || Math.abs(distance) < 1) {
        el.scrollLeft = to;
        return rest(target);
      }
      // Thrown, it leaves at the speed it was let go at (an ease-out's opening pace is three times its average);
      // sent by a button, it takes a little longer the further it goes.
      const duration = speed
        ? Math.max(160, Math.min(420, (3 * Math.abs(distance)) / Math.abs(speed)))
        : Math.max(240, Math.min(380, 200 + Math.abs(distance) * 0.2));
      el.classList.add('is-moving');
      const start = performance.now();
      const step = (now: number) => {
        const t = Math.min(1, (now - start) / duration);
        el.scrollLeft = from + distance * easeOut(t);
        if (t < 1) return void (motion.current = requestAnimationFrame(step));
        motion.current = null;
        el.scrollLeft = to;
        el.classList.remove('is-moving');
        rest(target);
      };
      motion.current = requestAnimationFrame(step);
    },
    [count, rest, setAt, stop]
  );
  /** A drag that ends without a release over the track: it settles on the nearest design. */
  const cancel = (el: HTMLOListElement) => {
    const d = drag.current;
    drag.current = null;
    if (!d?.dragging) return;
    el.classList.remove('is-dragging');
    go(nearest());
  };
  useEffect(() => {
    const el = track.current;
    if (!el) return;
    // A swipe or a scroll of the browser's own (a trackpad, a touch screen, a focused control brought into view) comes
    // to rest: that design is the one in view.
    const ended = () => {
      if (motion.current === null && !drag.current?.dragging) rest(nearest());
    };
    el.addEventListener('scrollend', ended);
    return () => {
      el.removeEventListener('scrollend', ended);
      stop();
    };
  }, [nearest, rest, stop]);

  const handlers = {
    // A drag shows the design it brings in as it comes, as a swipe does; only the track's own motion holds `at` on
    // where it is going.
    onScroll: () => {
      if (motion.current !== null) return;
      const n = nearest();
      if (n !== atRef.current) setAt(n);
    },
    onPointerDown: (e: ReactPointerEvent<HTMLOListElement>) => {
      dragged.current = false;
      // A mouse only: a trackpad's swipe and a touch screen's scroll the track themselves, and a pen writes.
      if (e.pointerType !== 'mouse' || e.button !== 0 || count < 2) return;
      // A card's own buttons keep their press; its picture and its words can be dragged.
      if ((e.target as Element).closest('button:not(.finder-rec-cover), a, input, textarea, select')) return;
      const el = e.currentTarget;
      drag.current = {
        id: e.pointerId,
        x: e.clientX,
        y: e.clientY,
        left: el.scrollLeft,
        from: atRef.current,
        dragging: false,
        samples: [{ x: e.clientX, t: e.timeStamp }]
      };
    },
    onPointerMove: (e: ReactPointerEvent<HTMLOListElement>) => {
      const d = drag.current;
      if (!d || e.pointerId !== d.id) return;
      // Let go somewhere else (or before it became a drag): settled where it is.
      if (!(e.buttons & 1)) return cancel(e.currentTarget);
      const el = e.currentTarget;
      const dx = e.clientX - d.x;
      const dy = e.clientY - d.y;
      if (!d.dragging) {
        // Mostly up or down is the reader scrolling the conversation, or selecting a reason's words: not a drag.
        if (Math.abs(dy) > DRAG_START && Math.abs(dy) > Math.abs(dx)) drag.current = null;
        if (Math.abs(dx) < DRAG_START || Math.abs(dx) < Math.abs(dy)) return;
        d.dragging = true;
        // Caught mid-motion, the track is held where it is.
        stop();
        d.left = el.scrollLeft;
        d.x = e.clientX;
        el.setPointerCapture(e.pointerId);
        el.classList.add('is-dragging');
        window.getSelection()?.removeAllRanges();
      }
      el.scrollLeft = d.left - (e.clientX - d.x);
      d.samples.push({ x: e.clientX, t: e.timeStamp });
      while (d.samples.length > 2 && e.timeStamp - d.samples[0].t > FLICK_WINDOW) d.samples.shift();
    },
    onPointerUp: (e: ReactPointerEvent<HTMLOListElement>) => {
      const d = drag.current;
      drag.current = null;
      if (!d || e.pointerId !== d.id || !d.dragging) return;
      dragged.current = true;
      // The click this release makes comes at once; any other press after it is a press.
      window.setTimeout(() => (dragged.current = false));
      const el = e.currentTarget;
      const first = d.samples[0];
      const last = d.samples[d.samples.length - 1];
      const fresh = e.timeStamp - last.t < FLICK_WINDOW && last.t > first.t;
      const speed = fresh ? (last.x - first.x) / (last.t - first.t) : 0;
      let target = nearest();
      // Let go fast: on to the next design in the direction thrown from where it was let go (a right-to-left track's
      // next is to the left), never back past one already under the pointer.
      if (Math.abs(speed) > FLICK_SPEED) {
        const forward = getComputedStyle(el).direction === 'rtl' ? speed > 0 : speed < 0;
        const s = slides();
        const step = s.length > 1 ? Math.abs(s[1].offsetLeft - s[0].offsetLeft) || 1 : 1;
        const pos = Math.abs(el.scrollLeft) / step;
        target = forward ? Math.floor(pos + 0.02) + 1 : Math.ceil(pos - 0.02) - 1;
      }
      go(target, Math.abs(speed) > FLICK_SPEED ? speed : 0);
      el.classList.remove('is-dragging');
    },
    onPointerCancel: (e: ReactPointerEvent<HTMLOListElement>) => cancel(e.currentTarget),
    // Capture taken away (the window lost the pointer): settled where it is, as a cancel is.
    onLostPointerCapture: (e: ReactPointerEvent<HTMLOListElement>) => cancel(e.currentTarget),
    onClickCapture: (e: MouseEvent<HTMLOListElement>) => {
      if (!dragged.current) return;
      dragged.current = false;
      e.preventDefault();
      e.stopPropagation();
    },
    // A control taking the focus brings its design into view, whole.
    onFocus: (e: FocusEvent<HTMLOListElement>) => {
      const i = slides().indexOf((e.target as Element).closest('.finder-rec') as HTMLElement);
      if (i >= 0 && i !== atRef.current) go(i);
    },
    // Tab past the design in view's last control goes on to the next design's first, Shift+Tab before its first back to
    // the one before's last: every design in reach of Tab alone, one in view at a time. Past the ends, Tab leaves.
    onKeyDown: (e: KeyboardEvent<HTMLOListElement>) => {
      if (e.key !== 'Tab' || e.altKey || e.ctrlKey || e.metaKey) return;
      const s = slides();
      const i = s.indexOf((e.target as Element).closest('.finder-rec') as HTMLElement);
      const to = s[i + (e.shiftKey ? -1 : 1)];
      if (i < 0 || !to) return;
      const own = controls(s[i]);
      if (e.target !== (e.shiftKey ? own[0] : own[own.length - 1])) return;
      const next = controls(to);
      const target = e.shiftKey ? next[next.length - 1] : next[0];
      if (!target) return;
      e.preventDefault();
      target.focus({ preventScroll: true });
    }
  };
  return { track, at, said, go, handlers };
}

/**
 * The cards of one answer's recommendations, best first: one card alone, or, for more, a carousel of them. `disabled`:
 * nothing here is acted on (Welcome is covered by a project opening). `onStart`: New project, on naming the site, for the
 * design chosen. `brief`: what the author said about the site, as the answer summed it up (#5341), which goes with each
 * design chosen.
 */
export function RecommendedDesigns({
  designs,
  brief,
  disabled,
  onStart
}: {
  designs: readonly RecommendedDesign[];
  brief?: StartupBrief;
  disabled?: boolean;
  onStart(design: ChosenDesign): void;
}) {
  // The designs on offer as the catalogue was last read: the finder never sets off a check of its own, only Try again.
  const { themes: offered, retry, revoked } = useProjectThemes({ passive: true });
  const refused = useRefusedStarters();
  const uid = useId();
  const choices = useMemo(() => designs.map((d) => recommendedChoice(d, brief)), [designs, brief]);
  // Each design as it is offered now: its theme at the release recommended, in the style recommended.
  const themes = useMemo(
    () => choices.map((c) => (offered ? chosenDesignTheme(offered.choices, c, refused, revoked) : null)),
    [offered, choices, refused, revoked]
  );
  // Installed only where it tells the designs apart: some on this computer and some to download.
  const shown = themes.filter((t): t is DesignTheme => !!t);
  const installed = shown.filter((t) => designInstalled(t)).length;
  const mark = installed > 0 && installed < shown.length;
  // None on this computer, with the catalogue able to download them: said once for the set, as the gallery says it when
  // no theme is installed, rather than on every card. One to download among installed ones is told by the others' mark,
  // and what its download involves is said in its preview and as the site is named.
  const downloads = !!offered?.canDownload && shown.length === designs.length && installed === 0;
  const many = designs.length > 1;
  const { track, at, said, go, handlers } = useCarousel(designs.length);
  const listId = `${uid}-list`;
  // Focus in a design that moves away (a swipe, a drag) goes with the view: to the same control of the design now in it,
  // never left on one that can't be seen. Focus anywhere else is left where it is.
  useEffect(() => {
    const list = track.current;
    const focused = document.activeElement;
    if (!list || !focused || !list.contains(focused)) return;
    const slide = focused.closest<HTMLElement>('.finder-rec');
    const now = list.children[at] as HTMLElement | undefined;
    if (!slide || !now || slide === now) return;
    const kind = ['finder-rec-start', 'finder-rec-preview', 'finder-rec-more'].find((k) => focused.classList.contains(k));
    const next =
      (kind ? now.querySelector<HTMLElement>(`.${kind}:not(:disabled)`) : null) ??
      now.querySelector<HTMLElement>('.finder-rec-actions .btn:not(:disabled)') ??
      now;
    next.focus({ preventScroll: true });
  }, [at, track]);
  return (
    <section
      className={`finder-recs${many ? ' is-carousel' : ''}`}
      aria-label="Recommended designs"
      aria-roledescription={many ? 'carousel' : undefined}
    >
      {many && (
        <div className="finder-rec-bar">
          {/* Where the design in view stands: the answer's order is its order of fit. */}
          {/* Drawn for the eye; a screen reader hears the rank with each design (its position), never ahead of another. */}
          <span className="finder-rec-rank" aria-hidden="true">
            {at === 0 ? 'Best match' : 'Also a good fit'}
          </span>
          <span className="finder-rec-count" aria-hidden="true">
            {at + 1} of {designs.length}
          </span>
          {/* Said once, where the reader's move comes to rest, however they moved it; not as the answer arrives. */}
          <span className="sr-only" aria-live="polite">
            {said !== null && designs[said]
              ? `${designs[said].kitName}, ${said === 0 ? 'best match, ' : ''}${said + 1} of ${designs.length}`
              : ''}
          </span>
          <span className="finder-rec-steps">
            <Tooltip label="Previous design">
              <button
                type="button"
                className="finder-rec-step finder-rec-prev"
                aria-label="Previous design"
                aria-controls={listId}
                disabled={disabled || at === 0}
                onClick={() => go(at - 1)}
              >
                <ChevronLeft aria-hidden="true" />
              </button>
            </Tooltip>
            <Tooltip label="Next design">
              <button
                type="button"
                className="finder-rec-step finder-rec-next"
                aria-label="Next design"
                aria-controls={listId}
                disabled={disabled || at >= designs.length - 1}
                onClick={() => go(at + 1)}
              >
                <ChevronRight aria-hidden="true" />
              </button>
            </Tooltip>
          </span>
        </div>
      )}
      {/* While a project is opening nothing here is acted on, moving the carousel included. */}
      <ol id={listId} ref={track} className="finder-rec-list" {...(many && !disabled ? handlers : {})}>
        {designs.map((d, i) => (
          <RecommendedCard
            key={`${d.themeId}/${d.kitId}/${d.variation ?? ''}`}
            d={d}
            choice={choices[i]}
            theme={themes[i]}
            mark={mark}
            loading={!offered}
            id={`${uid}-${i}`}
            canDownload={!!offered?.canDownload}
            notice={offered?.notice}
            retry={retry}
            disabled={disabled}
            current={!many || i === at}
            position={many ? `${i === 0 ? 'Best match, design' : 'Design'} ${i + 1} of ${designs.length}` : undefined}
            onShow={many && i !== at && !disabled ? () => go(i) : undefined}
            onStart={onStart}
          />
        ))}
      </ol>
      {downloads && (
        <p className="finder-rec-note">
          <Info aria-hidden="true" />
          {many
            ? 'None of these themes is installed yet. Your chosen theme downloads when you create your site.'
            : `The ${shown[0].name} theme downloads when you create your site.`}
        </p>
      )}
    </section>
  );
}

type Offered = ReturnType<typeof useProjectThemes>;

function RecommendedCard({
  d,
  choice,
  theme,
  mark,
  loading,
  id,
  canDownload,
  notice,
  retry,
  disabled,
  current,
  position,
  onShow,
  onStart
}: {
  d: RecommendedDesign;
  choice: ChosenDesign;
  /** The design's theme as it is offered now; null while the designs are read, or once it is gone. */
  theme: DesignTheme | null;
  /** Installed said of an installed theme. */
  mark: boolean;
  loading: boolean;
  id: string;
  canDownload: boolean;
  notice: NonNullable<Offered['themes']>['notice'] | undefined;
  retry: () => void;
  disabled?: boolean;
  /** The design in view: a carousel's others show their picture at its edge and keep their words for when they are. */
  current: boolean;
  /** Where it stands in a carousel, for a screen reader ("Design 2 of 4"). */
  position?: string;
  /** Brings this design into view, where it is one of a carousel's others. */
  onShow?: () => void;
  onStart(design: ChosenDesign): void;
}) {
  const kit = theme?.kits.find((k) => k.id === d.kitId) ?? null;
  const nameId = `${id}-name`;
  const themeId = `${id}-theme`;
  const styleId = `${id}-style`;
  const whyId = `${id}-why`;
  const posId = `${id}-pos`;
  // A theme to download that can't be now: it can be looked at, and started from once the catalogue is found again.
  const blocked = !!theme && designDownloadsFirst(theme, (t) => !!findTheme(t)) && !canDownload && !loading;
  const ready = !!theme && !!kit;

  const ref = useRef<HTMLLIElement>(null);
  const onFocus = () => {
    focusedCard = id;
  };
  // Gone to another control outside the card (not nowhere, as a control removed or disabled leaves it): not the card's.
  const onBlur = (e: FocusEvent<HTMLLIElement>) => {
    if (focusedCard === id && e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) focusedCard = null;
  };
  // The catalogue found again (Try again gone), lost (Start disabled), or the design gone: focus left nowhere from this
  // card stays in it, on Start when it can be pressed, else Preview, else the card itself.
  useEffect(() => {
    const card = ref.current;
    if (focusedCard !== id || disabled || !card) return;
    const at = document.activeElement;
    if (at && at !== document.body) return;
    const target =
      card.querySelector<HTMLButtonElement>('.finder-rec-actions .finder-rec-start:not(:disabled)') ??
      card.querySelector<HTMLButtonElement>('.finder-rec-actions .btn:not(:disabled)') ??
      card;
    target.focus();
  }, [blocked, ready, disabled, id]);
  // Only the design in view takes Tab stops (Tab past its last control moves on to the next design, the bar's Previous
  // and Next reach any, and a screen reader's own reading reaches every card): Tab from Next goes into the design just
  // brought into view, never back to the first. The card's own controls say so in their markup; the catalogue's Try
  // again (DownloadBlocked) is set here, with every render of the card that shows it.
  const stop = current ? undefined : -1;
  useEffect(() => {
    ref.current?.querySelectorAll('.np-download-blocked :is(button, a[href])').forEach((c) => {
      if (current) c.removeAttribute('tabindex');
      else c.setAttribute('tabindex', '-1');
    });
  });
  const previewButton = useRef<HTMLButtonElement>(null);
  const where = position && (
    <span className="sr-only" id={posId}>
      {position}
    </span>
  );

  // One of a carousel's others is brought into view by a press anywhere on it.
  const show = onShow
    ? (e: MouseEvent<HTMLLIElement>) => {
        if ((e.target as Element).closest('.finder-rec-actions, .np-download-blocked, .finder-rec-more')) return;
        onShow();
      }
    : undefined;
  const className = `finder-rec${current ? ' is-current' : ''}`;

  if (!theme || !kit) {
    // Still being read, or gone: the card keeps what the answer said of it, under its picture's place.
    return (
      <li
        ref={ref}
        // In view with nothing to press, the design is Tab's stop itself, so Tab never passes the carousel by.
        tabIndex={current && !disabled ? 0 : -1}
        onFocus={onFocus}
        onBlur={onBlur}
        onClick={show}
        className={`${className} finder-rec-gone`}
        aria-labelledby={nameId}
        aria-describedby={[position ? posId : '', themeId, whyId, `${id}-status`].filter(Boolean).join(' ')}
        aria-busy={loading || undefined}
      >
        {where}
        <span className="starter-art finder-rec-frame" aria-hidden="true">
          {loading ? <Spinner decorative /> : <LayoutTemplate />}
        </span>
        <div className="design-copy finder-rec-copy">
          <span className="design-name">
            <strong id={nameId}>{d.kitName}</strong>
          </span>
          <span className="design-theme" id={themeId}>
            <span className="design-theme-name">
              {d.themeName} theme{d.variationName ? `, in its ${d.variationName} style` : ''}
            </span>
          </span>
          {d.rationale && <Reason id={whyId} text={d.rationale} current={current} disabled={disabled} />}
          <p className="finder-rec-status" role="status" id={`${id}-status`}>
            {loading ? (
              <>
                <Spinner decorative /> Loading designs…
              </>
            ) : (
              <>
                <Info aria-hidden="true" /> {RECOMMENDATION_GONE}
              </>
            )}
          </p>
        </div>
      </li>
    );
  }

  const variation = d.variation ? shownVariation(theme, kit, d.variation) : undefined;
  // Each press is a request of its own, given as a fresh copy: pressed again after another style or design was looked at
  // in the preview, it shows the recommendation again rather than being taken for the request already open.
  // Focus comes back to this card's Preview when the preview closes, from the picture too (hidden from a screen reader,
  // so never the one to hand focus back to).
  const preview = (e: MouseEvent<HTMLButtonElement>) =>
    setState({ themesOpen: true, themesOpener: previewButton.current ?? e.currentTarget, themesDesign: { ...choice } });
  const described = [position ? posId : '', themeId, variation ? styleId : '', d.rationale ? whyId : ''].filter(Boolean).join(' ');
  return (
    <li
      ref={ref}
      tabIndex={-1}
      onFocus={onFocus}
      onBlur={onBlur}
      onClick={show}
      className={className}
      aria-labelledby={nameId}
      aria-describedby={described}
      data-design={`${d.themeId}/${d.kitId}`}
    >
      {where}
      {/* The picture is the card's face, as in the gallery: its page swipes under the pointer, and a press previews it
          (Preview below is the same for the keyboard and a screen reader, so the picture is neither a stop nor said). */}
      <DesignCard
        theme={theme}
        starter={kit.id}
        variation={d.variation ?? kit.variation}
        stylePreview
        swipe={current}
        className="design-card finder-rec-cover"
        tabIndex={-1}
        aria-hidden="true"
        disabled={disabled}
        onMouseDown={(e) => e.preventDefault()}
        onClick={onShow ? undefined : preview}
      />
      <div className="design-copy finder-rec-copy">
        <DesignName name={kit.name} id={nameId} newId={`${id}-new`} />
        <ThemeLine theme={theme} id={themeId} mark={mark} />
        {variation && (
          <span className="finder-rec-style" id={styleId}>
            <StyleSwatches swatches={variation.swatches} />
            <span className="finder-rec-style-name">In its {variation.name} style</span>
          </span>
        )}
        {d.rationale && <Reason id={whyId} text={d.rationale} current={current} disabled={disabled} />}
        <div className="finder-rec-actions">
          <button
            ref={previewButton}
            type="button"
            tabIndex={stop}
            className="btn btn-sm btn-ghost finder-rec-preview"
            // Named for its design, as Start is, so a list of the page's buttons tells each card's apart.
            aria-label={`Preview ${kit.name}`}
            disabled={disabled}
            onKeyDown={oncePerPress}
            onClick={preview}
          >
            <Eye aria-hidden="true" />
            Preview
          </button>
          <button
            type="button"
            tabIndex={stop}
            // Not filled: Welcome keeps one primary action, so the card's commitment is told by its weight and its arrow.
            className="btn btn-sm finder-rec-start"
            // Named for its design, so it is never taken for the Start of the preview open beside it.
            aria-label={`Start with ${kit.name}`}
            disabled={disabled || blocked}
            // Focus can land here from Try again under a held key: its repeats start nothing.
            onKeyDown={oncePerPress}
            onClick={() => onStart(choice)}
          >
            Start
            <ArrowRight aria-hidden="true" />
          </button>
        </div>
        {blocked && notice && <DownloadBlocked theme={theme.name} notice={notice} onRetry={retry} />}
      </div>
    </li>
  );
}

/** Why a design fits: four lines at most until the reader asks for the rest, so a carousel's cards keep one height. */
function Reason({ id, text, current = true, disabled }: { id: string; text: string; current?: boolean; disabled?: boolean }) {
  const ref = useRef<HTMLParagraphElement>(null);
  const [open, setOpen] = useState(false);
  const [long, setLong] = useState(false);
  // Opened, it folds again as its design leaves view, so the carousel's other cards don't keep its height.
  useEffect(() => {
    if (!current) setOpen(false);
  }, [current]);
  useLayoutEffect(() => {
    const p = ref.current;
    if (!p || open) return;
    const measure = () => setLong(p.scrollHeight > p.clientHeight + 1);
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(p);
    return () => watch.disconnect();
  }, [open, text]);
  return (
    <>
      <p ref={ref} className={`finder-rec-why${open ? ' is-open' : ''}`} id={id}>
        {text}
      </p>
      {(long || open) && (
        <button
          type="button"
          className="link-btn finder-rec-more"
          tabIndex={current ? undefined : -1}
          disabled={disabled}
          aria-expanded={open}
          aria-controls={id}
          onClick={() => setOpen(!open)}
        >
          {open ? 'Show less' : 'Show more'}
        </button>
      )}
    </>
  );
}
