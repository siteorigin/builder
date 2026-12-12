import { useState, type CSSProperties } from 'react';
import { Image as ImageIcon, ImageOff } from 'lucide-react';
import type { ProjectState } from '@shared/types';
import { useStore } from '../store';
import { AssetImage } from '../components/AssetImage';
import { contentMode } from '../lib/content-mode';
import { openSiteSettings, siteSettingsGroupShown } from '../lib/site-settings';
import type { LinkCard } from '../lib/seo-preview';
import {
  cropWarning,
  faviconWarning,
  fitWithin,
  pictureWarning,
  SHARE_PLATFORMS,
  shareCardLayout,
  type ShareImageBox
} from '../lib/share-card-layout';
import { missingKey } from './ImagesPicker';

/** Site details, in Site settings, with the cursor on the site's sharing image (the one a page without an image of its own follows) or its public URL. */
export function openSiteSharing(field: 'socialImage' | 'baseUrl') {
  openSiteSettings(field);
}

/** The site-wide setting a way to Site details is for, as said when it can't be taken. */
const SITE_SETTING_NAMES = { socialImage: 'the site’s sharing image', baseUrl: 'the public URL' } as const;

/**
 * The way to the site's sharing image or public URL from a page's, an entry's or the SEO view's own place: a link where
 * Site details is offered now, and otherwise why it is not (Content mode closes Site details, or it is the host's), so
 * nothing offers a destination that would only refuse it. Content mode leaves Site settings open (its Project group
 * stays), so the reason names the group it closes and the way to open it, never Site settings as a whole.
 */
export function SiteSettingLink({
  field,
  label,
  className = 'link-btn'
}: {
  field: 'socialImage' | 'baseUrl';
  label: string;
  className?: string;
}) {
  const offered = useStore((s) => siteSettingsGroupShown('details', s));
  const designLocked = useStore((s) => contentMode(s.snapshot));
  if (offered)
    return (
      <button type="button" className={className} onClick={() => openSiteSharing(field)}>
        {label}
      </button>
    );
  const what = SITE_SETTING_NAMES[field];
  return (
    <span className="site-setting-why">
      {designLocked ? `Unlock design editing to change ${what} in Site details.` : `The host sets ${what}.`}
    </span>
  );
}

/** `cropWarning` of the library picture a Sharing image field shows, its own or the one standing in. */
export function useCropWarning(state: ProjectState | undefined, assetId: string | null | undefined): string | null {
  const snapshot = useStore((s) => s.snapshot);
  const asset = state && assetId && Object.hasOwn(state.assets.assets, assetId) ? state.assets.assets[assetId] : undefined;
  if (asset?.kind !== 'image') return null;
  return cropWarning(asset, !!snapshot?.missingAssets.some((m) => m.assetId === asset.id && m.original));
}

/** `faviconWarning` of the library picture the Favicon field shows. */
export function useFaviconWarning(state: ProjectState | undefined, assetId: string | null | undefined): string | null {
  const asset = state && assetId && Object.hasOwn(state.assets.assets, assetId) ? state.assets.assets[assetId] : undefined;
  const snapshot = useStore((s) => s.snapshot);
  if (asset?.kind !== 'image') return null;
  return faviconWarning(asset, !!snapshot?.missingAssets.some((m) => m.assetId === asset.id && m.original));
}

/**
 * Bring a platform's card to the top of the preview it is in, under the row of jumps. Beside the settings the preview
 * scrolls on its own, so only it moves and the settings stay where they are; focus stays on the jump, so the next
 * platform is one key away.
 */
function jumpTo(from: HTMLElement, id: string) {
  const card = from.closest('.share-preview')?.querySelector<HTMLElement>(`[data-share-sample="${id}"]`);
  if (!card) return;
  const behavior = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
  const panel = from.closest<HTMLElement>('[role="tabpanel"]');
  if (panel && panel.scrollHeight > panel.clientHeight) {
    const under = from.closest<HTMLElement>('.share-jumps')?.offsetHeight ?? 0;
    panel.scrollTo({ top: card.getBoundingClientRect().top - panel.getBoundingClientRect().top + panel.scrollTop - under - 8, behavior });
  } else card.scrollIntoView({ block: 'start', behavior });
}

/** A length of the card at full size, which shrinks with the card where there is less room (see SeoPreview.css). */
const px = (n: number) => `calc(var(--u) * ${n})`;

/** The picture in its slot, cropped or whole as the platform shows it; an icon where it can't be shown (yet). */
function CardPicture({
  picture,
  alt,
  box,
  devUrl
}: {
  picture: LinkCard['image'];
  alt: string;
  box: ShareImageBox;
  devUrl: string | null;
}) {
  const [failed, setFailed] = useState(false);
  // The size of a picture the library hasn't measured, once it loads, so it shrinks with its card like any other.
  const [loadedWidth, setLoadedWidth] = useState<number | null>(null);
  const show = picture && devUrl && !failed;
  // A picture whose own height isn't known takes its own shape, up to the platform's bounds.
  const natural = !!show && box.height === null;
  const style: CSSProperties =
    box.height === null
      ? { width: px(box.width), ...(show ? {} : { aspectRatio: '1.91' }) }
      : { width: px(box.width), aspectRatio: `${box.width} / ${box.height}` };
  return (
    <span className={`share-card-image ${box.at} ${box.fit}${natural ? ' natural' : ''}${picture ? '' : ' empty'}`} style={style}>
      {show ? (
        <AssetImage
          asset={picture}
          devUrl={devUrl}
          cover={!natural}
          alt={alt}
          style={natural ? { maxHeight: px(box.maxHeight), width: loadedWidth === null ? undefined : px(loadedWidth) } : undefined}
          onLoad={(e) => {
            const { naturalWidth, naturalHeight } = e.currentTarget;
            if (natural && naturalWidth > 0 && naturalHeight > 0)
              setLoadedWidth(fitWithin(naturalWidth, naturalHeight, box.width, box.maxHeight).width);
          }}
          onError={() => setFailed(true)}
        />
      ) : picture ? (
        <ImageOff aria-hidden="true" />
      ) : (
        <ImageIcon aria-hidden="true" />
      )}
    </span>
  );
}

/** One platform's card, with what that platform does with this picture said under it. */
function PlatformCard({ platform, card, gone }: { platform: (typeof SHARE_PLATFORMS)[number]; card: LinkCard; gone: boolean }) {
  const runtime = useStore((s) => s.runtime);
  const snapshot = useStore((s) => s.snapshot);
  const devUrl = runtime.state === 'ready' ? runtime.url : null;
  const picture = card.image;
  const layout = shareCardLayout(platform.id, picture ?? null);
  const box = layout.image;
  const image = box && (
    // A repaired or replaced file, or a restarted preview, gets another try.
    <CardPicture
      key={picture ? `${picture.id}\n${picture.file}\n${devUrl}\n${missingKey(snapshot, picture.id)}` : 'none'}
      picture={picture}
      alt={card.imageAlt}
      box={box}
      devUrl={gone ? null : devUrl}
    />
  );
  const lang = card.language || undefined;
  const host = <span className="share-card-host">{card.host ?? 'No public URL'}</span>;
  const title = (
    <span className="share-card-title" lang={lang} dir="auto">
      {card.title}
    </span>
  );
  const description = layout.descriptionLines > 0 && (
    <span className={`share-card-desc${card.description ? '' : ' none'}`} lang={card.description ? lang : undefined} dir="auto">
      {card.description || 'No description'}
    </span>
  );
  const style = { '--w': layout.width, '--title-lines': layout.titleLines, '--desc-lines': layout.descriptionLines } as CSSProperties;
  return (
    <div
      className="share-sample"
      role="group"
      aria-label={`${platform.name} link preview`}
      data-share-sample={platform.id}
      style={{ width: layout.width }}
    >
      <p className="share-sample-name">
        {platform.place} ({platform.name})
      </p>
      <div className="share-card-fit">
        <div
          className={`share-card share-card-${platform.id}${layout.overlay ? ' overlay' : ''}`}
          data-platform={platform.id}
          style={style}
        >
          {layout.overlay ? (
            <>
              <span className="share-card-frame">
                {image}
                {title}
              </span>
              <span className="share-card-from">
                {card.host && 'From'}
                {host}
              </span>
            </>
          ) : (
            <span className={`share-card-frame${box?.at === 'side' ? ' beside' : ''}`}>
              {box?.at !== 'below' && image}
              <span className="share-card-text">
                {layout.host === 'above' && host}
                {title}
                {description}
                {layout.host === 'below' && host}
              </span>
              {box?.at === 'below' && image}
            </span>
          )}
        </div>
      </div>
      {layout.note && <p className="field-hint share-sample-note">{layout.note}</p>}
    </div>
  );
}

/**
 * A page or a post as a shared link shows it where people share links (a site without a public URL is said once, over
 * the SEO view's previews, with the way to set one): the effective image, title, description and
 * host, whichever of the document and the site each comes from, laid out as each platform lays a card out (see
 * lib/share-card-layout). It reads what the generator writes into the document's `<head>` (see lib/seo-preview
 * `previewDocument`). Every platform shows, each named (the SEO view, #708).
 */
export function SharingPreview({ card, cropBeside = false }: { card: LinkCard; cropBeside?: boolean }) {
  const snapshot = useStore((s) => s.snapshot);
  // Which card a jump brought into view, said to screen readers, since focus stays on the jump.
  const [jumped, setJumped] = useState('');
  const gone = !!card.image && !!snapshot?.missingAssets.some((m) => m.assetId === card.image!.id && m.original);
  // A missing picture is said here as well as by its picker, since the cards below can't draw it. How it crops is said
  // once, by the picker, where the picture is chosen (`cropBeside`); a preview with no picker beside it (an archive's,
  // with the site's picture) says it here. The missing public URL is the view's to say, once, over the previews.
  const warning = pictureWarning(card.image, gone) ?? (cropBeside ? null : cropWarning(card.image, gone));
  return (
    <div className="share-preview">
      <p className="field-hint share-preview-image">
        {card.imageSaid}
        {warning && ` ${warning}`}
      </p>
      {/* A way straight to each platform's card, for a view too short to show them all at once: it stays at the top of
          the preview as the cards scroll under it. Without a picture the cards are short, so there is nothing to jump. */}
      {card.image && (
        <nav className="share-jumps field-hint" aria-label="Link previews">
          <span aria-hidden="true">Jump to</span>
          {SHARE_PLATFORMS.map((p) => (
            <button
              key={p.id}
              type="button"
              className="link-btn"
              onClick={(e) => (jumpTo(e.currentTarget, p.id), setJumped(`Showing the ${p.name} link preview.`))}
            >
              {p.name}
            </button>
          ))}
        </nav>
      )}
      <span className="sr-only" role="status">
        {jumped}
      </span>
      {/* A picture the exported page can't give an address for yet waits on the site's public URL: the view says so once,
          with the way to set it, over the previews. */}
      {/* Each card at its platform's width, side by side wherever two fit (the narrow message and chat cards, mostly),
          so they all show without a long scroll and none is shrunk to make room. */}
      <div className="share-samples">
        {SHARE_PLATFORMS.map((p) => (
          <PlatformCard key={p.id} platform={p} card={card} gone={gone} />
        ))}
      </div>
      <p className="field-hint share-preview-note">
        {card.image
          ? 'How each platform likely crops the picture and cuts the text short.'
          : 'How each platform likely cuts the text short. Without a picture, most show the text alone, and X keeps an empty space for one.'}{' '}
        Their apps change, and differ between devices.
      </p>
    </div>
  );
}
