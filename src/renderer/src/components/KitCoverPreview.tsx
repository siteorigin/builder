/**
 * A site kit pictured by its covers (#4990): the pages its release drew as a visitor first sees them (#5058), the
 * one preview New project, Site styles › Change theme and App settings › Themes show a kit by.
 *
 * - `compact`: the desktop cover of the kit's Home page in a fixed frame, with nothing to press, so it can sit inside a
 *   card that is itself a radio button.
 * - `inspect`: each page the kit has covers of, chosen by its title, on a desktop and a phone screen side by side.
 *
 * The covers come from the installed release, offline, or from the theme catalogue before the theme is downloaded
 * (#5062), with a loading, offline and failed state. They are drawn in the style a picker shows (#5133), whose name and
 * swatches are said beside them. A kit without covers, or whose picture can't be read from its release, shows
 * `fallback` (StarterArt in New project).
 */
import { useId, useRef, useState, type ReactNode, type RefObject } from 'react';
import { RefreshCw } from 'lucide-react';
import type { KitCoverPage, KitCoverShot } from '@catalogue/kit-covers';
import { installedKitCovers, leadCover } from '@catalogue/kit-covers';
import type { CatalogueOffers } from '@catalogue/catalogue-index';
import type { ThemePack } from '@catalogue/pack';
import { useCatalogueImage } from '../lib/catalogue-image';
import { useNearView } from '../lib/near-view';
import { variationSwatches } from '../lib/site-look';
import { usePackPreviewState } from './PackPreview';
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
  frameRef
}: CoverProps & { cover: CoverState; retry?: () => void; frameRef?: RefObject<HTMLSpanElement | null> }) {
  // A picture that came but can't be drawn: the release's is one it can't give, the catalogue's one to ask for again.
  const [broken, setBroken] = useState<string | null>(null);
  const cover: CoverState =
    given.state === 'ready' && given.url === broken
      ? retry
        ? { state: 'failed', reason: 'The picture couldn’t be drawn.' }
        : { state: 'missing' }
      : given;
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
function VariationNote({ variation }: { variation: ShownVariation }) {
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
  pages,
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
  // A page the kit no longer has (another release loaded meanwhile) shows Home again.
  const page = pages.find((p) => p.key === chosen) ?? pages[0];
  if (!page) return <p className="kit-inspect-empty">This site kit has no pictures of its pages.</p>;
  return (
    <div className="kit-inspect">
      <div className="kit-inspect-bar">
        {pages.length > 1 && (
          <div className="segmented kit-pages" role="group" aria-label={`${label} pages`}>
            {pages.map((p) => (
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
