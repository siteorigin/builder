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
 * The covers come from the theme catalogue (#5062), whether the theme is installed or not, since a release carries
 * none of its own (kit-covers.ts), with a loading, offline and failed state. They are drawn in the style a picker shows
 * (#5133), whose name and swatches are said beside them. A kit without covers shows `fallback` (StarterArt in New
 * project).
 */
import { useCallback, useEffect, useId, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react';
import { RefreshCw } from 'lucide-react';
import type { KitCoverPage, KitCoverShot } from '@catalogue/kit-covers';
import { coverSourceKey, installedKitCovers, leadCover, pictureWidths, withFirstScreens, type StageDevice } from '@catalogue/kit-covers';
import type { CatalogueOffers } from '@catalogue/catalogue-index';
import { CAPTURE_VIEWPORTS } from '@catalogue/content';
import type { ThemePack } from '@catalogue/pack';
import { prefetchCatalogueImage, useCatalogueImage } from '../lib/catalogue-image';
import { useNeededWidth } from '../lib/catalogue-image-width';
import { usePackPreviewState, warmPackPreview } from './PackPreview';
import type { CataloguePreviews } from '../lib/catalogue-previews';
import { fillingWidth, type CatalogueImageState } from '../lib/catalogue-image-shown';
import { useDevicePixelRatio } from '../lib/device-pixel-ratio';
import { flickPicture } from '../lib/flick-scroll';
import { FlickPreview } from './FlickPreview';
import { useNearView } from '../lib/near-view';
import { variationSwatches } from '@catalogue/site-look';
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
type CoverState = CatalogueImageState;

interface CoverProps {
  shot: KitCoverShot;
  viewport: 'desktop' | 'phone';
  /**
   * At a glance, inside a card that names the kit: the picture is decorative (no alt text, no Try again), drawn in a
   * frame with this class and the variation beside it.
   */
  card?: { className?: string; variation?: ShownVariation; preview?: ReactNode; fallback?: ReactNode };
  /** The design a person has open or chose, not one card among many: its picture is fetched ahead of the gallery's. */
  open?: boolean;
  /** Called once the picture is drawn, or there is a note to show in its place: the stage holds a page until then. */
  onDrawn?: () => void;
  /** Called as the picture is asked for (again): it is no longer drawn. */
  onPending?: () => void;
}

/**
 * One picture as it stands, from wherever its source names (#5301): the catalogue's, at the width that fills `place`
 * (#5652), both ways for a cover cut to its frame (`cut`), and asked for as `active` and `priority` say (useCatalogueImage); or the installed release's own file, read from main as `active` says
 * (usePackPreviewState), with no Try again: a release's files never change.
 */
function useCoverImage(
  shot: KitCoverShot,
  place: RefObject<HTMLElement | null>,
  { cut, active, priority }: { cut: boolean; active: boolean | null; priority: 'gallery' | 'open' }
): CoverState & { retry?: () => void } {
  const widths = pictureWidths(shot);
  const file = 'sha256' in shot.source ? null : shot.source;
  const need = useNeededWidth(place, widths, cut ? shot : undefined);
  const catalogue = useCatalogueImage(widths, need, widths ? active : false, priority);
  // A gallery card's is read only once it is near the screen, as a catalogue picture is asked for; one already read is
  // drawn at once.
  const own = usePackPreviewState(file?.pack, file?.file, active === true);
  if (!file) return catalogue;
  if (own.state === 'ready') return { state: 'ready', url: own.url, first: own.url };
  if (own.state === 'loading') return { state: 'loading' };
  return { state: 'failed', reason: 'The theme’s own picture of this page couldn’t be read.' };
}

/**
 * A cover, from the catalogue or its release. In a card it is drawn and asked for only while it is on screen or about to be (#5143), so
 * a gallery of many kits loads as it is scrolled and holds only the pictures near the screen; one the editor already
 * has is drawn as soon as the card mounts, before it is placed. Inspected, it is asked for at once.
 */
function Cover(props: CoverProps) {
  const frame = useRef<HTMLSpanElement>(null);
  const near = useNearView(frame, !!props.card);
  // A gallery card's picture waits behind the open design's (#5144).
  const { retry, ...cover } = useCoverImage(props.shot, frame, {
    cut: true,
    active: props.card ? near : true,
    priority: props.card && !props.open ? 'gallery' : 'open'
  });
  return <CoverFrame {...props} cover={cover} retry={retry} frameRef={frame} />;
}

function CoverFrame({
  shot,
  viewport,
  card,
  cover: given,
  retry,
  frameRef,
  onDrawn,
  onPending
}: CoverProps & { cover: CoverState; retry?: () => void; frameRef?: RefObject<HTMLSpanElement | null> }) {
  // A picture that came but can't be drawn: one to ask the catalogue for again.
  const [broken, setBroken] = useState<string | null>(null);
  const cover: CoverState =
    given.state === 'ready' && given.url === broken ? { state: 'failed', reason: 'The picture couldn’t be drawn.' } : given;
  // A note in the picture's place is as drawn as it gets.
  const noted = cover.state !== 'loading' && cover.state !== 'ready';
  useEffect(() => {
    if (noted) onDrawn?.();
  }, [noted, onDrawn]);
  const loading = cover.state === 'loading';
  useEffect(() => {
    if (loading) onPending?.();
  }, [loading, onPending]);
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
      ) : cover.state === 'offline' && card ? (
        // Keep the measured frame mounted for reconnects and show local artwork in place of a network error.
        card.fallback
      ) : (
        <span className="kit-cover-note" role={decorative ? undefined : 'status'}>
          <span>{cover.state === 'offline' && !decorative ? `${cover.reason} Try again once you’re online.` : cover.reason}</span>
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
      {card.preview}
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

const coverKey = (shot: KitCoverShot) => coverSourceKey(shot.source);

/** Whether a kit has a cover to be shown by at a glance; without one a picker draws it some other way. */
export const hasCovers = (pages: readonly KitCoverPage[]) => leadCover(pages) !== undefined;

/**
 * The kit an installed theme is pictured by, the one New project selects first (else its first), with its covers from
 * what the catalogue lists of its release (`offers`, useInstalledThemeOffers); null for a theme without kits, or when the
 * catalogue has no covers of that kit (or offers none of the theme).
 */
export function defaultKitCovers(theme: Pick<ThemePack, 'id' | 'siteKits' | 'defaults'>, offers: CatalogueOffers | null) {
  const kit = theme.siteKits?.find((k) => k.id === theme.defaults?.siteKit) ?? theme.siteKits?.[0];
  if (!kit) return null;
  const pages = installedKitCovers(offers, kit, undefined, { pack: theme.id });
  return hasCovers(pages) ? { kit, pages } : null;
}

/**
 * The kit at a glance: its Home page's desktop cover (or page `lead`'s, leadCover), the variation's name and swatches
 * beside it. Decorative, for a card that names the kit itself; `fallback` when the kit has no desktop cover. `open`
 * for the design a person chose, rather than one card of a gallery, so its picture goes ahead of the gallery's.
 */
export function KitCoverCard({
  pages,
  lead: leadPage,
  variation,
  fallback,
  className,
  flick,
  open
}: {
  pages: readonly KitCoverPage[];
  lead?: string;
  variation?: ShownVariation;
  fallback: ReactNode;
  className?: string;
  flick?: boolean;
  open?: boolean;
}) {
  const lead = leadCover(pages, leadPage);
  if (!lead) return <>{fallback}</>;
  const full = flick !== undefined && flickPicture(lead.page);
  const preview = full && <FlickPreview key={full.widths[full.widths.length - 1].sha256} {...full} hovered={!!flick} />;
  // Keyed by the picture, so one that couldn't be drawn is never held against the next kit's.
  return (
    <Cover key={coverKey(lead.shot)} shot={lead.shot} viewport="desktop" card={{ className, variation, preview, fallback }} open={open} />
  );
}

/**
 * How the rest of a design's pictures stand (#5877), beside the ones already shown: on their way, or why they can't be
 * had, with Try again. Nothing once they are all here.
 */
export function PreviewsNote({ previews }: { previews: CataloguePreviews }) {
  if (previews.state === 'none' || previews.state === 'ready') return null;
  const failed = previews.state === 'offline' || previews.state === 'failed' ? previews : null;
  return (
    <p className="kit-previews-note" role="status">
      {failed ? (
        <>
          <span>
            {`The other pictures of this design couldn’t be loaded. ${failed.reason}${failed.state === 'offline' ? ' Try again once you’re online.' : ''}`}
          </span>
          <button type="button" className="btn btn-sm" onClick={previews.retry}>
            <RefreshCw aria-hidden="true" />
            Try again
          </button>
        </>
      ) : (
        <>
          <Spinner decorative /> Loading the other pictures of this design…
        </>
      )}
    </p>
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
  previews,
  chosen: kept,
  onChoose
}: {
  pages: readonly KitCoverPage[];
  /** The file that lists the rest of the kit's pictures (#5877), while `pages` are the ones the index lists. */
  previews?: CataloguePreviews;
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
  const rest = previews && <PreviewsNote previews={previews} />;
  const partial = !!previews && previews.state !== 'none' && previews.state !== 'ready';
  if (!page) return rest ?? <p className="kit-inspect-empty">This site kit has no pictures of its pages.</p>;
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
      {rest}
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
                  <span className="kit-cover-note">
                    {partial
                      ? 'This picture isn’t loaded yet.'
                      : `No picture of this page on a ${viewport === 'phone' ? 'phone' : 'desktop'}.`}
                  </span>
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
const coverShots = (pages: readonly KitCoverPage[]) =>
  pages.flatMap((p) =>
    (['desktop', 'phone'] as const).flatMap((viewport) => {
      const shot = p[viewport];
      return shot ? [{ shot, viewport, whole: !!p.full?.[viewport] }] : [];
    })
  );

/**
 * How many CSS pixels wide the stage, `room` in size, draws `shot`, a page's cover on `viewport`, as KitCoverPreview.css
 * lays it out: in its column when both screens are shown, as wide as the whole page it stands in for when the page has
 * one (`whole`), else fitted to the pane above its caption and never wider than its pixels fill. A screen not on show is
 * reckoned as if it were shown alone.
 */
function stagedWidth(
  shot: KitCoverShot,
  viewport: 'desktop' | 'phone',
  whole: boolean,
  stage: { room: { width: number; height: number }; device: StageDevice; captioned: boolean; dpr: number }
): number {
  const { room, device, captioned, dpr } = stage;
  const both = device === 'both';
  const column = both ? ((room.width - 16) * (viewport === 'desktop' ? 3.47 : 1)) / 4.47 : room.width;
  if (whole) return Math.min(column - 12, CAPTURE_VIEWPORTS[viewport].width);
  const height = room.height - (captioned ? (both ? 46 : 30) : 0);
  return Math.min(column, (height * shot.width) / shot.height, shot.width / dpr);
}

/**
 * Fetch the first screen of every page, so choosing another page draws it at once (#5147), at the width the stage `ref`
 * holds draws it (#5652), and wider should it grow: into the editor's cache of covers, behind the pictures on show (which are asked for as the open design's). Let go of (asks not yet sent
 * dropped) when the pages change or the stage closes. Renders are fetched only as they are shown: they are a whole page
 * each, and the page's cover stands in while one comes.
 */
function useWarmCovers(ref: RefObject<HTMLElement | null>, pages: readonly KitCoverPage[], device: StageDevice, captioned: boolean) {
  const dpr = useDevicePixelRatio();
  const shots = coverShots(pages);
  const key = shots.map((s) => `${coverKey(s.shot)} ${s.whole}`).join('\n');
  const latest = useRef(shots);
  latest.current = shots;
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const all = latest.current;
    // A release's own cover is read from disk, and kept by the release it came from: nothing to let go of.
    for (const { shot } of all) if ('pack' in shot.source) void warmPackPreview(shot.source.pack, shot.source.file);
    let asked = '';
    let cancels: (() => void)[] = [];
    const cancel = () => {
      for (const c of cancels) c();
    };
    const warm = () => {
      const room = { width: el.clientWidth, height: el.clientHeight };
      if (!room.width || !room.height) return;
      const wanted = all.flatMap(({ shot, viewport, whole }) => {
        const widths = pictureWidths(shot);
        if (!widths) return [];
        // Its frame as the stage will measure it, so the same width is chosen (fillingWidth).
        const width = stagedWidth(shot, viewport, whole, { room, device, captioned, dpr });
        const box = { width: Math.round(width), height: Math.round((width * shot.height) / shot.width) };
        return [{ widths, picked: fillingWidth(widths, box, dpr, shot) }];
      });
      // Asked again only once another width is needed, not for every pixel a window is dragged.
      const now = wanted.map((w) => w.picked.sha256).join(' ');
      if (now === asked) return;
      asked = now;
      cancel();
      cancels = wanted.map((w) => prefetchCatalogueImage(w.widths, w.picked.width));
    };
    // Its initial delivery comes after the visible page has picked a width in layout. Let that page take
    // the first download slot, including when the whole stage moves to a denser display at once.
    const seen = new ResizeObserver(warm);
    seen.observe(el);
    return () => {
      seen.disconnect();
      cancel();
    };
  }, [ref, key, device, captioned, dpr]);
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
  caption,
  coming,
  onDrawn
}: {
  page: KitCoverPage;
  viewport: 'desktop' | 'phone';
  /** Whether the whole page may still come, its listing on its way (#5877): its cover stands where the page will. */
  coming?: boolean;
  /** Said right under a picture of the page's top alone, so it isn't taken for the whole page. */
  caption?: (viewport: 'desktop' | 'phone') => string;
  /** Called as the screen is drawn, or no longer is (asked for again, or gone). */
  onDrawn: (level: ScreenDrawn) => void;
}) {
  const cover = page[viewport];
  const full = page.full?.[viewport];
  const none = !cover && !full;
  // A cover alone is never drawn wider than the pixels it holds fill on this screen (#5210): the most it is drawn at, in
  // CSS pixels, so a 2× display never enlarges it.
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
  if (!full && coming)
    return (
      <div
        className="kit-stage-pane"
        data-viewport={viewport}
        data-mode="scroll"
        aria-busy
        style={{ '--shot-w': CAPTURE_VIEWPORTS[viewport].width } as CSSProperties}
      >
        <div className="kit-stage-sheet">
          <Cover key={coverKey(cover!)} shot={cover!} viewport={viewport} onDrawn={settled} onPending={pending} />
        </div>
      </div>
    );
  if (!full) {
    const shot = cover!;
    return (
      <div className="kit-stage-pane" data-viewport={viewport} data-mode="fit" data-captioned={caption ? '' : undefined}>
        <span
          className="kit-stage-fit"
          style={{ '--shot-w': shot.width, '--shot-h': shot.height, '--shot-max': coverMax } as CSSProperties}
        >
          <Cover key={coverKey(shot)} shot={shot} viewport={viewport} onDrawn={settled} onPending={pending} />
        </span>
        {caption && <p className="kit-stage-caption">{caption(viewport)}</p>}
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
      // The page's CSS width sizes its screen (the pane) as well as the sheet in it, and its cover standing in, which is
      // drawn where the whole page will be, at its width, so the swap moves none of the pixels they share (#5519).
      style={{ '--shot-w': CAPTURE_VIEWPORTS[viewport].width } as CSSProperties}
    >
      <FullPage
        key={coverKey(full)}
        shot={full}
        cover={cover}
        viewport={viewport}
        onDrawn={settled}
        onStandIn={standing}
        onPending={pending}
      />
    </div>
  );
}

/** How long the rest of a whole page takes to fade in under its cover: as KitCoverPreview.css's `kit-stage-arrive`. */
const STAGE_FADE_MS = 240;

/** Whether a person asked for less motion: the whole page then takes its cover's place with no fade. */
const lessMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * A full-length render as it stands, in the sheet its pane scrolls: drawn once it is, with the page's cover above a
 * note while it can't be. The cover stands in until the whole page has loaded and decoded underneath it, out of sight
 * and adding nothing to the scroll, so the stage never shows neither (#5519); then the whole page takes its place in
 * one commit, the cover held over its top while the rest fades in below it (at once, with less motion). A sharper copy
 * of it (#5652) comes decoded, and takes its place where it is, with nothing faded or scrolled again.
 */
function FullPage({
  shot,
  cover,
  viewport,
  onDrawn,
  onStandIn,
  onPending
}: {
  shot: KitCoverShot;
  cover: KitCoverShot | undefined;
  viewport: 'desktop' | 'phone';
  /** Called once the whole page is drawn, or a note says it can't be. */
  onDrawn: () => void;
  /** Called once the cover standing in for it is drawn, while the whole page comes. */
  onStandIn: () => void;
  /** Called while there is nothing drawn yet: the whole page and its cover both on their way. */
  onPending: () => void;
}) {
  const sheet = useRef<HTMLDivElement>(null);
  const { retry, ...given } = useCoverImage(shot, sheet, { cut: false, active: true, priority: 'open' });
  const [broken, setBroken] = useState<string | null>(null);
  const state: CoverState =
    given.state === 'ready' && given.url === broken ? { state: 'failed', reason: 'The picture couldn’t be drawn.' } : given;
  // Whether its cover, standing in, is drawn, as the cover says.
  const [coverDrawn, setCoverDrawn] = useState(false);
  const coverLoaded = useCallback(() => setCoverDrawn(true), []);
  const coverPending = useCallback(() => setCoverDrawn(false), []);
  // The whole page's picture once it has loaded and decoded (not merely arrived), and whether its cover, drawn when it
  // did, stays over its top while the rest fades in. A sharper copy of it is the same picture: both go by the URL it
  // was first drawn from.
  const [arrived, setArrived] = useState<{ first: string; fade: boolean } | null>(null);
  // The picture whose fade has run its course.
  const [faded, setFaded] = useState<string | null>(null);
  const url = state.state === 'ready' ? state.url : null;
  const first = state.state === 'ready' ? state.first : null;
  const loaded = first !== null && arrived?.first === first;
  const fading = loaded && !!arrived?.fade && faded !== first;
  // How far the screen is drawn: the whole page once its picture has loaded; its cover standing in while it comes, or
  // the cover and a note when it can't be had; nothing until that cover is drawn.
  const coming = state.state === 'loading' || (url !== null && !loaded);
  const level: ScreenDrawn = loaded
    ? 'settled'
    : coming
      ? cover && coverDrawn
        ? 'drawn'
        : 'pending'
      : !cover || coverDrawn
        ? 'settled'
        : 'pending';
  useEffect(() => {
    ({ settled: onDrawn, drawn: onStandIn, pending: onPending })[level]();
  }, [level, onDrawn, onStandIn, onPending]);
  // The picture on show, for a decode that finishes after another took its place (asked for again).
  const current = useRef(url);
  current.current = url;
  const arrive = (img: HTMLImageElement, src: string) => {
    // A sharper copy in the place of one already shown: there is nothing to bring in.
    if (loaded) return;
    // Taken in place of its cover only once decoded, so its first frame on show is drawn; one that can't be decoded is
    // a picture that couldn't be drawn, its cover kept with a note. Its cover's picture, drawn by then, stays over its
    // top while the rest fades in; a cover still loading, or a note in its place, is let go of at once.
    const decoded = typeof img.decode === 'function' ? img.decode() : Promise.resolve();
    decoded.then(
      () => {
        if (current.current !== src || first === null) return;
        const standing = img.parentElement?.querySelector<HTMLImageElement>(':scope > .kit-cover > img');
        setArrived({ first, fade: !!standing?.complete && standing.naturalWidth > 0 && !lessMotion() });
      },
      () => {
        if (current.current === src) setBroken(src);
      }
    );
  };
  // The cover let go of once the fade has run, or as long after as it would have, should the animation never end.
  useEffect(() => {
    if (!fading || first === null) return;
    const t = setTimeout(() => setFaded(first), STAGE_FADE_MS + 100);
    return () => clearTimeout(t);
  }, [fading, first]);
  const missed = state.state === 'offline' || state.state === 'failed' ? state : null;
  const note = missed && (
    <span className="kit-stage-full-note" role="status">
      <span>
        {`The whole page couldn’t be shown. ${missed.state === 'offline' ? `${missed.reason} Try again once you’re online.` : missed.reason}`}
      </span>
      {retry && (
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
  // Its first screen while the whole page comes, or in its place when it can't: a cover stands in at once (fetched as
  // the stage opened), so a page with one never shows a wait.
  const standIn =
    loaded && !fading ? null : cover ? (
      <Cover key={coverKey(cover)} shot={cover} viewport={viewport} onDrawn={coverLoaded} onPending={coverPending} />
    ) : (
      <span
        className="kit-cover"
        data-viewport={viewport}
        data-state={coming ? 'loading' : state.state}
        aria-busy={coming || undefined}
        style={{ aspectRatio: viewport === 'phone' ? '390 / 844' : '1280 / 800' }}
      >
        {coming ? <Spinner /> : <span className="kit-cover-note">{note}</span>}
      </span>
    );
  return (
    <div ref={sheet} className="kit-stage-sheet" data-fading={fading || undefined}>
      {standIn}
      {url !== null && (
        // The same picture throughout, out of sight while it comes (`kit-stage-coming`) and then shown: never fetched,
        // loaded or decoded again as it takes the cover's place.
        <img
          className={loaded ? 'kit-stage-full' : 'kit-stage-coming'}
          src={url}
          alt={shot.alt}
          aria-hidden={!loaded || undefined}
          width={shot.width}
          height={shot.height}
          decoding="sync"
          draggable={false}
          onLoad={(e) => arrive(e.currentTarget, url)}
          onError={() => setBroken(url)}
          onAnimationEnd={() => setFaded(first)}
        />
      )}
      {cover && note}
    </div>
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
  caption,
  coming,
  onReady
}: {
  page: KitCoverPage;
  device: StageDevice;
  hidden: boolean;
  coming?: boolean;
  caption?: (viewport: 'desktop' | 'phone') => string;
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
          caption={caption}
          coming={coming}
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
export function KitStage({
  pages,
  page,
  device,
  caption,
  coming
}: {
  pages: readonly KitCoverPage[];
  page: KitCoverPage;
  device: StageDevice;
  /** Whether `pages` are only the covers the index lists, the rest of the kit's pictures on their way (#5877). */
  coming?: boolean;
  /** Said under each screen that shows a picture of the page's top alone. */
  caption?: (viewport: 'desktop' | 'phone') => string;
}) {
  const stage = useRef<HTMLDivElement>(null);
  useWarmCovers(stage, pages, device, !!caption);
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
    <div ref={stage} className="kit-stage">
      {layers.map((l) => (
        <StageLayer
          key={l.key}
          page={l.page}
          device={l.device}
          hidden={held && l === wanted}
          caption={caption}
          coming={coming}
          onReady={drawn(l.key)}
        />
      ))}
    </div>
  );
}

/** The inspector in a dialog of its own, opened from a picker's Preview button; Escape or Close goes back to it. */
export function KitCoverDialog({
  name,
  subtitle,
  pages,
  previews,
  variation,
  onClose
}: {
  /** The kit's name, the dialog's heading. */
  name: string;
  subtitle?: string;
  pages: readonly KitCoverPage[];
  previews?: CataloguePreviews;
  variation?: ShownVariation;
  onClose: () => void;
}) {
  return (
    <Modal title={name} subtitle={subtitle} wide onClose={onClose}>
      <KitCoverInspector pages={pages} previews={previews} variation={variation} label={name} />
    </Modal>
  );
}
