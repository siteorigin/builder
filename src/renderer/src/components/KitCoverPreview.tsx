/**
 * A site kit pictured by its covers (#4990): the pages its release drew as a visitor first sees them (#5058), the
 * one preview New project, Site styles › Change theme and App settings › Themes show a kit by.
 *
 * - `compact`: the desktop cover of the kit's Home page in a fixed frame, with nothing to press, so it can sit inside a
 *   card that is itself a radio button.
 * - `inspect`: each page the kit has covers of, chosen by its title, on a desktop and a phone screen side by side.
 * - `stage` (#5147): one page as large as the room allows, on a desktop, a phone or both, the whole page scrolled when
 *   the catalogue lists a full-length render of it (#5139), with every page's covers fetched as the stage opens so the
 *   next page is drawn without a wait.
 *
 * The covers come from the installed release, offline, or from the theme catalogue before the theme is downloaded
 * (#5062), with a loading, offline and failed state. They are drawn in the style a picker shows (#5133), whose name and
 * swatches are said beside them. A kit without covers, or whose picture can't be read from its release, shows
 * `fallback` (StarterArt in New project).
 */
import { useCallback, useEffect, useId, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react';
import { RefreshCw } from 'lucide-react';
import type { KitCoverPage, KitCoverShot } from '@catalogue/kit-covers';
import { installedKitCovers, leadCover, withFirstScreens, type StageDevice } from '@catalogue/kit-covers';
import type { CatalogueOffers } from '@catalogue/catalogue-index';
import { CAPTURE_VIEWPORTS } from '@catalogue/content';
import type { ThemePack } from '@catalogue/pack';
import { prefetchCatalogueImage, useCatalogueImage } from '../lib/catalogue-image';
import { useDevicePixelRatio } from '../lib/device-pixel-ratio';
import { useNearView } from '../lib/near-view';
import { variationSwatches } from '../lib/site-look';
import { usePackPreviewState, warmPackPreview } from './PackPreview';
import { Modal, Spinner } from './ui';
import './KitCoverPreview.css';

/** A style variation as the preview names it beside covers drawn in it: its name and its swatches. */
export interface ShownVariation {
  name: string;
  swatches: string[];
}

/**
 * The variation an installed theme's kit is shown with: `shown`, else the theme's own style. None for a theme without
 * style variations.
 */
export function installedVariation(
  theme: Pick<ThemePack, 'name' | 'tokens' | 'styleVariations'>,
  shown: string | undefined
): ShownVariation | undefined {
  const all = theme.styleVariations ?? [];
  if (!all.length) return undefined;
  const v = all.find((x) => x.id === shown);
  return { name: v?.name ?? `${theme.name} default`, swatches: variationSwatches(theme.tokens, v) };
}

/** The same for a kit the catalogue lists before its theme is downloaded: the release's own swatches for the variation. */
export function catalogueVariation(
  themeName: string,
  offers: Pick<CatalogueOffers, 'styleVariations'>,
  shown: string | undefined
): ShownVariation | undefined {
  const v = offers.styleVariations.find((x) => x.id === shown);
  if (!v && !offers.styleVariations.length) return undefined;
  return { name: v?.name ?? `${themeName} default`, swatches: v?.swatches ?? [] };
}

/** One cover's picture: `ready` to draw, or why not yet. */
type CoverState =
  { state: 'loading' } | { state: 'ready'; url: string } | { state: 'missing' } | { state: 'offline' | 'failed'; reason: string };

/** Draws one cover; the hook that fetches it is chosen by where it comes from, so each kind is its own component. */
function Cover(props: CoverProps) {
  return props.shot.source.from === 'release' ? <ReleaseCover {...props} /> : <CatalogueCover {...props} />;
}

interface CoverProps {
  shot: KitCoverShot;
  viewport: 'desktop' | 'phone';
  /**
   * At a glance, inside a card that names the kit: the picture is decorative (no alt text, no Try again), drawn in a
   * frame with this class and the variation beside it.
   */
  card?: { className?: string; variation?: ShownVariation };
  /** The design a person has open or chose, not one card among many: its picture is fetched ahead of the gallery's. */
  open?: boolean;
  /** What stands in the card's place when the release has no picture to give. */
  fallback?: ReactNode;
  /** Called once the picture is drawn, or there is a note to show in its place: the stage holds a page until then. */
  onDrawn?: () => void;
  /** Called as the picture is asked for (again): it is no longer drawn. */
  onPending?: () => void;
}

function ReleaseCover(props: CoverProps) {
  const source = props.shot.source as Extract<KitCoverShot['source'], { from: 'release' }>;
  return <CoverFrame {...props} cover={usePackPreviewState(source.packId, source.file)} />;
}

/**
 * A cover from the catalogue. In a card it is drawn and asked for only while it is on screen or about to be (#5143), so
 * a gallery of many kits loads as it is scrolled and holds only the pictures near the screen; one the editor already
 * has is drawn as soon as the card mounts, before it is placed. Inspected, it is asked for at once.
 */
function CatalogueCover(props: CoverProps) {
  const source = props.shot.source as Extract<KitCoverShot['source'], { from: 'catalog' }>;
  const frame = useRef<HTMLSpanElement>(null);
  const near = useNearView(frame, !!props.card);
  // A gallery card's picture waits behind the open design's (#5144).
  const { retry, ...cover } = useCatalogueImage(source.sha256, props.card ? near : true, props.card && !props.open ? 'gallery' : 'open');
  return <CoverFrame {...props} cover={cover} retry={retry} frameRef={frame} />;
}

function CoverFrame({
  shot,
  viewport,
  card,
  fallback,
  cover: given,
  retry,
  frameRef,
  onDrawn,
  onPending
}: CoverProps & { cover: CoverState; retry?: () => void; frameRef?: RefObject<HTMLSpanElement | null> }) {
  // A picture that came but can't be drawn: the release's is one it can't give, the catalogue's one to ask for again.
  const [broken, setBroken] = useState<string | null>(null);
  const cover: CoverState =
    given.state === 'ready' && given.url === broken
      ? retry
        ? { state: 'failed', reason: 'The picture couldn’t be drawn.' }
        : { state: 'missing' }
      : given;
  // A note in the picture's place is as drawn as it gets.
  const noted = cover.state !== 'loading' && cover.state !== 'ready';
  useEffect(() => {
    if (noted) onDrawn?.();
  }, [noted, onDrawn]);
  const loading = cover.state === 'loading';
  useEffect(() => {
    if (loading) onPending?.();
  }, [loading, onPending]);
  if (cover.state === 'missing' && fallback !== undefined) return <>{fallback}</>;
  const decorative = !!card;
  const frame = (
    <span
      ref={frameRef}
      className="kit-cover"
      data-viewport={viewport}
      data-state={cover.state}
      aria-busy={cover.state === 'loading' || undefined}
      style={{ aspectRatio: `${shot.width} / ${shot.height}` }}
    >
      {cover.state === 'ready' ? (
        <img
          src={cover.url}
          alt={decorative ? '' : shot.alt}
          width={shot.width}
          height={shot.height}
          draggable={false}
          onLoad={onDrawn}
          onError={() => setBroken(cover.url)}
        />
      ) : cover.state === 'loading' ? (
        decorative ? null : (
          <Spinner />
        )
      ) : (
        <span className="kit-cover-note" role={decorative ? undefined : 'status'}>
          <span>
            {cover.state === 'missing'
              ? 'This picture couldn’t be read from the theme.'
              : cover.state === 'offline' && !decorative
                ? `${cover.reason} Try again once you’re online.`
                : cover.reason}
          </span>
          {!decorative && retry && (cover.state === 'offline' || cover.state === 'failed') && (
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => {
                setBroken(null);
                retry();
              }}
            >
              <RefreshCw aria-hidden="true" />
              Try again
            </button>
          )}
        </span>
      )}
    </span>
  );
  if (!card) return frame;
  return (
    <span className={`kit-cover-card${card.className ? ` ${card.className}` : ''}`} aria-hidden="true">
      {frame}
      {card.variation && <VariationNote variation={card.variation} />}
    </span>
  );
}

/** A style variation's name and swatches, said beside the covers drawn in it. */
export function VariationNote({ variation }: { variation: ShownVariation }) {
  return (
    <span className="kit-variation">
      <span className="kit-swatches" aria-hidden="true">
        {variation.swatches.map((c, i) => (
          <i key={i} style={{ background: c }} />
        ))}
      </span>
      <span className="kit-variation-name">{variation.name}</span>
    </span>
  );
}

const coverKey = (shot: KitCoverShot) =>
  shot.source.from === 'release' ? `${shot.source.packId}\n${shot.source.file}` : shot.source.sha256;

/** Whether a kit has a cover to be shown by at a glance; without one a picker draws it some other way. */
export const hasCovers = (pages: readonly KitCoverPage[]) => leadCover(pages) !== undefined;

/**
 * The kit an installed theme is pictured by, the one New project selects first (else its first), with its covers;
 * null for a theme without kits, or whose release drew no covers of it.
 */
export function defaultKitCovers(theme: Pick<ThemePack, 'id' | 'siteKits' | 'defaults'>) {
  const kit = theme.siteKits?.find((k) => k.id === theme.defaults?.siteKit) ?? theme.siteKits?.[0];
  if (!kit) return null;
  const pages = installedKitCovers(theme.id, kit);
  return hasCovers(pages) ? { kit, pages } : null;
}

/**
 * The kit at a glance: its Home page's desktop cover, the variation's name and swatches beside it. Decorative, for a
 * card that names the kit itself; `fallback` when the kit has no desktop cover or its picture can't be read. `open`
 * for the design a person chose, rather than one card of a gallery, so its picture goes ahead of the gallery's.
 */
export function KitCoverCard({
  pages,
  variation,
  fallback,
  className,
  open
}: {
  pages: readonly KitCoverPage[];
  variation?: ShownVariation;
  fallback: ReactNode;
  className?: string;
  open?: boolean;
}) {
  const lead = leadCover(pages);
  if (!lead) return <>{fallback}</>;
  // Keyed by the picture, so one that couldn't be drawn is never held against the next kit's.
  return (
    <Cover key={coverKey(lead.shot)} shot={lead.shot} viewport="desktop" card={{ className, variation }} open={open} fallback={fallback} />
  );
}

/**
 * The kit inspected: its pages chosen by their titles, Home first, each on a desktop and a phone screen side by side,
 * and the name and swatches of the variation they are drawn in. Only the chosen page's pictures are asked for. The page
 * chosen stays chosen while `pages` changes to another style's.
 */
export function KitCoverInspector({
  pages: all,
  variation,
  label,
  chosen: kept,
  onChoose
}: {
  pages: readonly KitCoverPage[];
  variation?: ShownVariation;
  /** The kit's name, which the page buttons are grouped under. */
  label: string;
  /**
   * The page chosen, when the caller keeps it: New project does, so the page outlasts a style its release drew no
   * pictures in, where the inspector gives way to the drawn starter (#5133).
   */
  chosen?: string | null;
  onChoose?: (page: string) => void;
}) {
  const uid = useId();
  const [own, setOwn] = useState<string | null>(null);
  const chosen = kept !== undefined ? kept : own;
  const setChosen = onChoose ?? setOwn;
  // Only the pages with a first screen to show: one the catalogue rendered whole and drew no cover of is the stage's.
  const covered = withFirstScreens(all);
  // A page the kit no longer has (another release loaded meanwhile) shows Home again.
  const page = covered.find((p) => p.key === chosen) ?? covered[0];
  if (!page) return <p className="kit-inspect-empty">This site kit has no pictures of its pages.</p>;
  return (
    <div className="kit-inspect">
      <div className="kit-inspect-bar">
        {covered.length > 1 && (
          <div className="segmented kit-pages" role="group" aria-label={`${label} pages`}>
            {covered.map((p) => (
              <button key={p.key} type="button" aria-pressed={p.key === page.key} onClick={() => setChosen(p.key)}>
                {p.title}
              </button>
            ))}
          </div>
        )}
        {variation && <VariationNote variation={variation} />}
      </div>
      <div className="kit-screens" key={page.key}>
        {(['desktop', 'phone'] as const).map((viewport) => {
          const shot = page[viewport];
          const id = `${uid}-${viewport}`;
          return (
            <figure key={viewport} className="kit-screen" data-viewport={viewport} aria-labelledby={id}>
              {shot ? (
                // Keyed by the picture, so one of another style is never shown under this style's name while it loads.
                <Cover key={coverKey(shot)} shot={shot} viewport={viewport} />
              ) : (
                <span className="kit-cover kit-cover-none" data-viewport={viewport}>
                  <span className="kit-cover-note">No picture of this page on a {viewport === 'phone' ? 'phone' : 'desktop'}.</span>
                </span>
              )}
              <figcaption id={id}>
                {page.title} on a {viewport === 'phone' ? 'phone' : 'desktop'}
              </figcaption>
            </figure>
          );
        })}
      </div>
    </div>
  );
}

/** Every cover of the kit's pages: the first screens, which the stage fetches as it opens. */
const coverShots = (pages: readonly KitCoverPage[]) => pages.flatMap((p) => [p.desktop, p.phone].filter((s): s is KitCoverShot => !!s));

/**
 * Fetch the first screen of every page, so choosing another page draws it at once (#5147): the catalogue's into the
 * editor's cache of covers, behind the pictures on show (which are asked for as the open design's), the installed
 * release's one at a time. Let go of (asks not yet sent dropped) when the pages change or the stage closes. Renders are
 * fetched only as they are shown: they are a whole page each, and the page's cover stands in while one comes.
 */
function useWarmCovers(pages: readonly KitCoverPage[]) {
  const shots = coverShots(pages);
  const key = shots.map(coverKey).join('\n');
  const latest = useRef(shots);
  latest.current = shots;
  useEffect(() => {
    let live = true;
    const all = latest.current;
    const cancels = all.flatMap((s) => (s.source.from === 'catalog' ? [prefetchCatalogueImage(s.source.sha256)] : []));
    const fromRelease = all.flatMap((s) => (s.source.from === 'release' ? [s.source] : []));
    void (async () => {
      for (const s of fromRelease) {
        if (!live) return;
        await warmPackPreview(s.packId, s.file);
      }
    })();
    return () => {
      live = false;
      for (const cancel of cancels) cancel();
    };
  }, [key]);
}

/** The state of one picture as the stage shows it, from wherever it comes, handed to `children`. */
function ShotState(props: { shot: KitCoverShot; children: (cover: CoverState, retry?: () => void) => ReactNode }) {
  return props.shot.source.from === 'release' ? <ReleaseShotState {...props} /> : <CatalogueShotState {...props} />;
}

function ReleaseShotState({ shot, children }: { shot: KitCoverShot; children: (cover: CoverState) => ReactNode }) {
  const source = shot.source as Extract<KitCoverShot['source'], { from: 'release' }>;
  return <>{children(usePackPreviewState(source.packId, source.file))}</>;
}

function CatalogueShotState({ shot, children }: { shot: KitCoverShot; children: (cover: CoverState, retry?: () => void) => ReactNode }) {
  const source = shot.source as Extract<KitCoverShot['source'], { from: 'catalog' }>;
  const { retry, ...cover } = useCatalogueImage(source.sha256, true, 'open');
  return <>{children(cover, retry)}</>;
}

const deviceWords = (viewport: 'desktop' | 'phone') => (viewport === 'phone' ? 'a phone' : 'a desktop');

/**
 * One page on one screen of the stage. With a full-length render, the whole page at its own CSS width (its screen's,
 * CAPTURE_VIEWPORTS, never the picture's, which holds more pixels than that for a sharp screen, #5211) or the room's,
 * when narrower, scrolled in its pane, its cover standing in at the top while the render comes and when it can't be had;
 * without one, the cover as large as the pane fits it.
 */
function StageScreen({
  page,
  viewport,
  onDrawn
}: {
  page: KitCoverPage;
  viewport: 'desktop' | 'phone';
  /** Called as the screen is drawn, or no longer is (asked for again, or gone). */
  onDrawn: (level: ScreenDrawn) => void;
}) {
  const cover = page[viewport];
  const full = page.full?.[viewport];
  const none = !cover && !full;
  // A cover is never drawn wider than the pixels it holds fill on this screen (#5210): the most it is drawn at, in CSS
  // pixels, so a 2× display never enlarges it.
  const dpr = useDevicePixelRatio();
  const coverMax = cover && `${cover.width / dpr}px`;
  const settled = useCallback(() => onDrawn('settled'), [onDrawn]);
  const standing = useCallback(() => onDrawn('drawn'), [onDrawn]);
  const pending = useCallback(() => onDrawn('pending'), [onDrawn]);
  useEffect(() => {
    if (none) settled();
  }, [none, settled]);
  // Gone (another device chosen): drawn anew when it is shown again.
  useEffect(() => pending, [pending]);
  if (none) {
    const [w, h] = viewport === 'phone' ? [390, 844] : [1280, 800];
    return (
      <div className="kit-stage-pane" data-viewport={viewport} data-mode="none">
        <span className="kit-stage-fit" style={{ '--shot-w': w, '--shot-h': h } as CSSProperties}>
          <span className="kit-cover kit-cover-none" data-viewport={viewport}>
            <span className="kit-cover-note">No picture of this page on {deviceWords(viewport)}.</span>
          </span>
        </span>
      </div>
    );
  }
  if (!full) {
    const shot = cover!;
    return (
      <div className="kit-stage-pane" data-viewport={viewport} data-mode="fit">
        <span
          className="kit-stage-fit"
          style={{ '--shot-w': shot.width, '--shot-h': shot.height, '--shot-max': coverMax } as CSSProperties}
        >
          <Cover key={coverKey(shot)} shot={shot} viewport={viewport} onDrawn={settled} onPending={pending} />
        </span>
      </div>
    );
  }
  return (
    <div
      className="kit-stage-pane"
      data-viewport={viewport}
      data-mode="scroll"
      role="region"
      tabIndex={0}
      aria-label={`${page.title} on ${deviceWords(viewport)}, from top to bottom`}
      // The page's CSS width sizes its screen (the pane) as well as the sheet in it; its cover, standing in, is no wider
      // than its own pixels fill.
      style={{ '--shot-w': CAPTURE_VIEWPORTS[viewport].width, '--shot-max': coverMax } as CSSProperties}
    >
      <div className="kit-stage-sheet">
        <ShotState key={coverKey(full)} shot={full}>
          {(state, retry) => (
            <FullPage
              shot={full}
              cover={cover}
              state={state}
              retry={retry}
              viewport={viewport}
              onDrawn={settled}
              onStandIn={standing}
              onPending={pending}
            />
          )}
        </ShotState>
      </div>
    </div>
  );
}

/** A full-length render as it stands: drawn once it is, with the page's cover above a note while it can't be. */
function FullPage({
  shot,
  cover,
  state: given,
  retry,
  viewport,
  onDrawn,
  onStandIn,
  onPending
}: {
  shot: KitCoverShot;
  cover: KitCoverShot | undefined;
  state: CoverState;
  retry?: () => void;
  viewport: 'desktop' | 'phone';
  /** Called once the whole page is drawn, or a note says it can't be. */
  onDrawn: () => void;
  /** Called once the cover standing in for it is drawn, while the whole page comes. */
  onStandIn: () => void;
  /** Called while there is nothing drawn yet: the whole page and its cover both on their way. */
  onPending: () => void;
}) {
  const [broken, setBroken] = useState<string | null>(null);
  const state: CoverState =
    given.state === 'ready' && given.url === broken ? { state: 'failed', reason: 'The picture couldn’t be drawn.' } : given;
  // Whether its cover, standing in, is drawn: as the cover says, and not once the whole page took its place.
  const [coverDrawn, setCoverDrawn] = useState(false);
  const coverLoaded = useCallback(() => setCoverDrawn(true), []);
  const coverPending = useCallback(() => setCoverDrawn(false), []);
  const whole = state.state === 'ready';
  useEffect(() => {
    if (whole) setCoverDrawn(false);
  }, [whole]);
  // The whole page's picture once it has loaded (not merely arrived).
  const [loaded, setLoaded] = useState<string | null>(null);
  // How far the screen is drawn: the whole page once its picture has loaded; its cover standing in while it comes, or
  // the cover and a note when it can't be had; nothing until that cover is drawn.
  const coverShown = !cover || coverDrawn;
  const level: ScreenDrawn = whole
    ? loaded === state.url
      ? 'settled'
      : 'pending'
    : state.state === 'loading'
      ? cover && coverDrawn
        ? 'drawn'
        : 'pending'
      : coverShown
        ? 'settled'
        : 'pending';
  useEffect(() => {
    ({ settled: onDrawn, drawn: onStandIn, pending: onPending })[level]();
  }, [level, onDrawn, onStandIn, onPending]);
  if (state.state === 'ready')
    return (
      <img
        className="kit-stage-full"
        src={state.url}
        alt={shot.alt}
        width={shot.width}
        height={shot.height}
        decoding="sync"
        draggable={false}
        onLoad={() => setLoaded(state.url)}
        onError={() => setBroken(state.url)}
      />
    );
  // Its first screen while the whole page comes, or in its place when it can't: a cover stands in at once (fetched as
  // the stage opened), so a page with one never shows a wait.
  const note =
    state.state === 'loading' ? null : (
      <span className="kit-stage-full-note" role="status">
        <span>
          {state.state === 'missing'
            ? 'The whole page couldn’t be read from the theme.'
            : `The whole page couldn’t be shown. ${state.state === 'offline' ? `${state.reason} Try again once you’re online.` : state.reason}`}
        </span>
        {retry && (state.state === 'offline' || state.state === 'failed') && (
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => {
              setBroken(null);
              retry();
            }}
          >
            <RefreshCw aria-hidden="true" />
            Try again
          </button>
        )}
      </span>
    );
  if (cover)
    return (
      <>
        <Cover key={coverKey(cover)} shot={cover} viewport={viewport} onDrawn={coverLoaded} onPending={coverPending} />
        {note}
      </>
    );
  return (
    <span
      className="kit-cover"
      data-viewport={viewport}
      data-state={state.state}
      aria-busy={state.state === 'loading' || undefined}
      style={{ aspectRatio: viewport === 'phone' ? '390 / 844' : '1280 / 800' }}
    >
      {state.state === 'loading' ? <Spinner /> : <span className="kit-cover-note">{note}</span>}
    </span>
  );
}

/** What tells one page's pictures from another's: the page, and every picture of it on each screen. */
const layerKey = (page: KitCoverPage) =>
  [page.key, ...(['desktop', 'phone'] as const).flatMap((v) => [page[v], page.full?.[v]].map((s) => (s ? coverKey(s) : '')))].join('\n');

/** How long the stage holds a page on show for the next one's pictures, before showing the next one as it loads. */
export const STAGE_HOLD_MS = 700;

/**
 * One page on the stage's screens. Held out of sight (`hidden`) while the page before it stays on show, it says when
 * every one of its screens is drawn (`onReady`), and is then shown as it is, with nothing drawn again.
 */
function StageLayer({
  page,
  device,
  hidden,
  onReady
}: {
  page: KitCoverPage;
  device: StageDevice;
  hidden: boolean;
  onReady: (level: Shown['ready']) => void;
}) {
  const screens = device === 'both' ? (['desktop', 'phone'] as const) : ([device] as const);
  // How far each screen is drawn; one not yet heard from is pending.
  const drawn = useRef(new Map<string, ScreenDrawn>());
  const ready = useRef(onReady);
  ready.current = onReady;
  const shownOn = useRef<readonly string[]>(screens);
  shownOn.current = screens;
  // The layer is as far drawn as its least drawn screen, said once every screen has said what one change did to it
  // (each screen says so in an effect of its own, so one screen's news never stands for the layer's).
  const queued = useRef(false);
  const report = useRef(() => {
    if (queued.current) return;
    queued.current = true;
    queueMicrotask(() => {
      queued.current = false;
      const levels = shownOn.current.map((v) => drawn.current.get(v) ?? 'pending');
      ready.current(levels.includes('pending') ? false : levels.includes('drawn') ? 'drawn' : 'settled');
    });
  });
  const marks = useRef(new Map<string, (level: ScreenDrawn) => void>());
  // One stable callback per screen, so a screen's effects never run again for a new one.
  const markFor = (viewport: string) => {
    let mark = marks.current.get(viewport);
    if (!mark) {
      mark = (level) => {
        if (drawn.current.get(viewport) === level) return;
        drawn.current.set(viewport, level);
        report.current();
      };
      marks.current.set(viewport, mark);
    }
    return mark;
  };
  // Another device for the page on show: said again once the screens it shows are all drawn.
  const on = screens.join(' ');
  useEffect(() => report.current(), [on]);
  return (
    <div
      className="kit-stage-layer"
      data-device={device}
      data-hidden={hidden || undefined}
      aria-hidden={hidden || undefined}
      inert={hidden}
    >
      {screens.map((viewport) => (
        // Keyed by the page's pictures on that screen, so a style shown anew starts at its top.
        <StageScreen
          key={`${viewport}\n${[page[viewport], page.full?.[viewport]].map((s) => (s ? coverKey(s) : '')).join('\n')}`}
          page={page}
          viewport={viewport}
          onDrawn={markFor(viewport)}
        />
      ))}
    </div>
  );
}

/** How far one screen of the stage is drawn: not yet, its first screen (a cover standing in for the whole), or all of it. */
type ScreenDrawn = 'pending' | 'drawn' | 'settled';

/** A page on a device, as the stage shows it, and how far it is drawn: not yet, its first screens, or all of it. */
interface Shown {
  key: string;
  page: KitCoverPage;
  device: StageDevice;
  ready: false | 'drawn' | 'settled';
}

/**
 * The kit on its stage (#5147): `page` on the `device` chosen, as large as the stage's room allows, and the first
 * screen of every one of `pages` fetched as it opens, so another page chosen is drawn without a wait. Another page is
 * readied out of sight while the one before, once wholly drawn, stays on show as it was, and shown once its first
 * screens are drawn (or after STAGE_HOLD_MS, loading), so a page whose cover is still on its way never flashes a wait.
 * One still loading is let go of at once, so its asks never go ahead of the next page's. Another device shows the same
 * page on it in place, where it was scrolled to. The host keys the stage by the design and style, so another design's
 * pages are never held under its name. The stage takes the size its host gives it: a pane of the window in the Themes
 * view, a set height in New project.
 */
export function KitStage({ pages, page, device }: { pages: readonly KitCoverPage[]; page: KitCoverPage; device: StageDevice }) {
  useWarmCovers(pages);
  const wanted: Shown = { key: layerKey(page), page, device, ready: false };
  const [shown, setShown] = useState<Shown>(wanted);
  const held = shown.key !== wanted.key && shown.ready === 'settled' && pages.some((p) => layerKey(p) === shown.key);
  if (shown.key === wanted.key) {
    // The page on show on another device: shown on it in place, and drawn anew.
    if (shown.device !== device) setShown({ ...wanted, ready: false });
  } else if (!held) setShown(wanted);
  const latest = useRef(wanted);
  latest.current = wanted;
  useEffect(() => {
    if (!held) return;
    // Held no longer than a moment: then the page chosen is shown as it loads, unless it was drawn in the meantime.
    const t = setTimeout(() => setShown((s) => (s.key === latest.current.key ? s : latest.current)), STAGE_HOLD_MS);
    return () => clearTimeout(t);
  }, [held, wanted.key]);
  const drawn = (key: string) => (ready: Shown['ready']) =>
    setShown((s) => {
      if (s.key === key) return s.ready === ready ? s : { ...s, ready };
      // The page readied out of sight, once drawn: shown.
      return ready && key === latest.current.key ? { ...latest.current, ready } : s;
    });
  const layers = held ? [shown, wanted] : [wanted];
  return (
    <div className="kit-stage">
      {layers.map((l) => (
        <StageLayer key={l.key} page={l.page} device={l.device} hidden={held && l === wanted} onReady={drawn(l.key)} />
      ))}
    </div>
  );
}

/** The inspector in a dialog of its own, opened from a picker's Preview button; Escape or Close goes back to it. */
export function KitCoverDialog({
  name,
  subtitle,
  pages,
  variation,
  onClose
}: {
  /** The kit's name, the dialog's heading. */
  name: string;
  subtitle?: string;
  pages: readonly KitCoverPage[];
  variation?: ShownVariation;
  onClose: () => void;
}) {
  return (
    <Modal title={name} subtitle={subtitle} wide onClose={onClose}>
      <KitCoverInspector pages={pages} variation={variation} label={name} />
    </Modal>
  );
}
