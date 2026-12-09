/**
 * A site kit pictured by its covers (#4990): the pages its release drew as a visitor first sees them (#5058), the
 * one preview New project, Site styles › Change theme and App settings › Themes show a kit by.
 *
 * - `compact`: the desktop cover of the kit's Home page in a fixed frame, with nothing to press, so it can sit inside a
 *   card that is itself a radio button.
 * - `inspect`: each page the kit has covers of, chosen by its title, on a desktop and a phone screen side by side.
 *
 * The covers come from the installed release, offline, or from the theme catalogue before the theme is downloaded
 * (#5062), with a loading, offline and failed state. A style variation is shown by its name and swatches beside them. A
 * kit without covers, or whose picture can't be read from its release, shows `fallback` (StarterArt in New project).
 */
import { useId, useState, type ReactNode } from 'react';
import { RefreshCw } from 'lucide-react';
import type { KitCoverPage, KitCoverShot } from '@catalogue/kit-covers';
import { installedKitCovers, leadCover } from '@catalogue/kit-covers';
import type { CatalogueOffers } from '@catalogue/catalogue-index';
import type { ThemePack } from '@catalogue/pack';
import { useCatalogueImage } from '../lib/catalogue-image';
import { variationSwatches } from '../lib/site-look';
import { usePackPreviewState } from './PackPreview';
import { Modal, Spinner } from './ui';
import './KitCoverPreview.css';

/** A style variation as the preview names it: its name, its swatches, and whether the covers were drawn in it. */
export interface ShownVariation {
  name: string;
  swatches: string[];
  /** False when it is not the style the kit's covers were drawn in, which the preview then says. */
  pictured: boolean;
}

/**
 * The variation an installed theme's kit is shown with: `shown` (else the theme's own style), and whether its covers,
 * drawn in the kit's own variation `own`, are in it. None for a theme without style variations.
 */
export function installedVariation(
  theme: Pick<ThemePack, 'name' | 'tokens' | 'styleVariations'>,
  shown: string | undefined,
  own: string | undefined
): ShownVariation | undefined {
  const all = theme.styleVariations ?? [];
  if (!all.length) return undefined;
  const v = all.find((x) => x.id === shown);
  return {
    name: v?.name ?? `${theme.name} default`,
    swatches: variationSwatches(theme.tokens, v),
    pictured: v?.id === all.find((x) => x.id === own)?.id
  };
}

/** The same for a kit the catalogue lists before its theme is downloaded: the release's own swatches for the variation. */
export function catalogueVariation(
  themeName: string,
  offers: Pick<CatalogueOffers, 'styleVariations'>,
  shown: string | undefined,
  own: string | undefined
): ShownVariation | undefined {
  const v = offers.styleVariations.find((x) => x.id === shown);
  if (!v && !offers.styleVariations.length) return undefined;
  return {
    name: v?.name ?? `${themeName} default`,
    swatches: v?.swatches ?? [],
    pictured: v?.id === offers.styleVariations.find((x) => x.id === own)?.id
  };
}

/** One cover's picture: `ready` to draw, or why not yet, and how to ask again for one the catalogue sends. */
type CoverState =
  | { state: 'loading' }
  | { state: 'ready'; url: string }
  | { state: 'missing' }
  | { state: 'offline' | 'failed'; reason: string; retry: () => void };

function useReleaseCover(packId: string, file: string): CoverState {
  return usePackPreviewState(packId, file);
}

function useCatalogueCover(sha256: string): CoverState {
  const { retry, ...shown } = useCatalogueImage(sha256);
  return shown.state === 'offline' || shown.state === 'failed' ? { ...shown, retry } : shown;
}

/** Draws one cover; the hook that fetches it is chosen by where it comes from, so each kind is its own component. */
function Cover(props: CoverProps) {
  return props.shot.source.from === 'release' ? <ReleaseCover {...props} /> : <CatalogueCover {...props} />;
}

interface CoverProps {
  shot: KitCoverShot;
  viewport: 'desktop' | 'phone';
  /** Decorative: the picture has no alt text and offers no Retry (it sits inside a control that names it). */
  decorative?: boolean;
  /** What to show when the release has no picture to give. Absent: a line saying so. */
  fallback?: ReactNode;
}

function ReleaseCover(props: CoverProps) {
  const source = props.shot.source as Extract<KitCoverShot['source'], { from: 'release' }>;
  return <CoverFrame {...props} cover={useReleaseCover(source.packId, source.file)} />;
}

function CatalogueCover(props: CoverProps) {
  const source = props.shot.source as Extract<KitCoverShot['source'], { from: 'catalogue' }>;
  return <CoverFrame {...props} cover={useCatalogueCover(source.sha256)} />;
}

function CoverFrame({ shot, viewport, decorative, fallback, cover }: CoverProps & { cover: CoverState }) {
  if (cover.state === 'missing' && fallback !== undefined) return <>{fallback}</>;
  return (
    <span
      className="kit-cover"
      data-viewport={viewport}
      data-state={cover.state}
      aria-busy={cover.state === 'loading' || undefined}
      style={{ aspectRatio: `${shot.width} / ${shot.height}` }}
    >
      {cover.state === 'ready' ? (
        <img src={cover.url} alt={decorative ? '' : shot.alt} width={shot.width} height={shot.height} draggable={false} />
      ) : cover.state === 'loading' ? (
        decorative ? null : <Spinner />
      ) : (
        <span className="kit-cover-note" role={decorative ? undefined : 'status'}>
          <span>
            {cover.state === 'missing'
              ? 'This picture couldn’t be read from the theme.'
              : cover.state === 'offline'
                ? `${cover.reason} The picture shows once you’re online.`
                : cover.reason}
          </span>
          {!decorative && (cover.state === 'offline' || cover.state === 'failed') && (
            <button type="button" className="btn btn-sm" onClick={cover.retry}>
              <RefreshCw aria-hidden="true" />
              Try again
            </button>
          )}
        </span>
      )}
    </span>
  );
}

/** A style variation's name and swatches, said beside the covers. */
function VariationNote({ variation, long }: { variation: ShownVariation; long?: boolean }) {
  return (
    <span className="kit-variation">
      <span className="kit-swatches" aria-hidden="true">
        {variation.swatches.map((c, i) => (
          <i key={i} style={{ background: c }} />
        ))}
      </span>
      <span className="kit-variation-name">{variation.name}</span>
      {long && !variation.pictured && <span className="kit-variation-note">The pictures show the kit’s own style.</span>}
    </span>
  );
}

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
 * card that names the kit itself; `fallback` when the kit has no desktop cover or its picture can't be read.
 */
export function KitCoverCard({
  pages,
  variation,
  fallback,
  className
}: {
  pages: readonly KitCoverPage[];
  variation?: ShownVariation;
  fallback: ReactNode;
  className?: string;
}) {
  const lead = leadCover(pages);
  if (!lead) return <>{fallback}</>;
  return (
    <span className={`kit-cover-card${className ? ` ${className}` : ''}`} aria-hidden="true">
      <Cover shot={lead.shot} viewport="desktop" decorative fallback={fallback} />
      {variation && <VariationNote variation={variation} />}
    </span>
  );
}

/**
 * The kit inspected: its pages chosen by their titles, Home first, each on a desktop and a phone screen side by side,
 * and the variation's name and swatches. Only the chosen page's pictures are asked for.
 */
export function KitCoverInspector({
  pages,
  variation,
  label
}: {
  pages: readonly KitCoverPage[];
  variation?: ShownVariation;
  /** The kit's name, which the page buttons are grouped under. */
  label: string;
}) {
  const uid = useId();
  const [chosen, setChosen] = useState<string | null>(null);
  // A page the kit no longer has (another release loaded meanwhile) shows Home again.
  const page = pages.find((p) => p.key === chosen) ?? pages[0];
  if (!page) return <p className="kit-inspect-empty">This site kit has no pictures of its pages.</p>;
  return (
    <div className="kit-inspect">
      <div className="kit-inspect-bar">
        {pages.length > 1 && (
          <div className="segmented kit-pages" role="group" aria-label={`${label} pages`}>
            {pages.map((p) => (
              <button
                key={p.key}
                type="button"
                aria-pressed={p.key === page.key}
                onClick={() => setChosen(p.key)}
              >
                {p.title}
              </button>
            ))}
          </div>
        )}
        {variation && <VariationNote variation={variation} long />}
      </div>
      <div className="kit-screens" key={page.key}>
        {(['desktop', 'phone'] as const).map((viewport) => {
          const shot = page[viewport];
          const id = `${uid}-${viewport}`;
          return (
            <figure key={viewport} className="kit-screen" data-viewport={viewport} aria-labelledby={id}>
              {shot ? (
                <Cover shot={shot} viewport={viewport} />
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
  title,
  subtitle,
  pages,
  variation,
  onClose
}: {
  title: string;
  subtitle?: string;
  pages: readonly KitCoverPage[];
  variation?: ShownVariation;
  onClose: () => void;
}) {
  return (
    <Modal title={title} subtitle={subtitle} wide onClose={onClose}>
      <KitCoverInspector pages={pages} variation={variation} label={title} />
    </Modal>
  );
}
