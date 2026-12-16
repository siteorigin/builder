import { useEffect, useState, type ReactNode, type SyntheticEvent } from 'react';
import { ImageIcon } from 'lucide-react';
import type { AssetRecord } from '@shared/types';
import { AssetImage } from './AssetImage';

/** Logos, banners and extreme shapes are shown whole; ordinary photos fill the tile. Formats that can be
 *  transparent get a checker behind the picture itself, so it shows only through transparent pixels. */
export function fitFor(a: AssetRecord): { contain: boolean; alpha: boolean } {
  const ratio = a.width && a.height ? a.width / a.height : 1;
  return { contain: a.mime === 'image/svg+xml' || ratio > 1.8 || ratio < 0.56, alpha: /svg|png|webp|gif|avif/.test(a.mime) };
}

// Loading a tile only changes the background behind its pixels. No other part of the picture
// needs to render again. The image's key below resets this class whenever the file changes.
function showChecker(e: SyntheticEvent<HTMLImageElement>) {
  e.currentTarget.classList.add('alpha');
}

/**
 * The picture, once it has loaded, from the local preview server: it never leaves this computer. The transparency
 * checker waits for it, and a file that will not load (or a preview that is not running yet) shows a glyph, or
 * `fallback` where the frame is large enough to say why.
 */
export function Picture({
  a,
  devUrl,
  lazy,
  maxHeight,
  original,
  fallback
}: {
  a: AssetRecord;
  devUrl: string | null;
  lazy?: boolean;
  maxHeight?: number;
  original?: boolean;
  fallback?: ReactNode;
}) {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [a.file, devUrl]);
  if (!devUrl || failed) return fallback ?? <ImageIcon className="asset-noimg" aria-hidden="true" />;
  const { contain, alpha } = fitFor(a);
  // Browsed at the size it is shown: a tile loads a small copy, a framed preview (`maxHeight` is the tallest it
  // gets) a larger one. `original` is for looking closely. The original file is kept either way.
  return (
    <AssetImage
      key={`${devUrl}\n${a.file}\n${a.mime}`}
      asset={a}
      devUrl={devUrl}
      cover={lazy && !contain}
      original={original}
      maxHeight={maxHeight}
      alt=""
      loading={lazy ? 'lazy' : undefined}
      draggable={false}
      onLoad={alpha ? showChecker : undefined}
      onError={() => setFailed(true)}
    />
  );
}

/** A square tile of the picture. An image no longer in the project shows the glyph. */
export function Thumb({ a, devUrl }: { a: AssetRecord | null | undefined; devUrl: string | null }) {
  if (!a)
    return (
      <span className="asset-thumb">
        <ImageIcon className="asset-noimg" aria-hidden="true" />
      </span>
    );
  return (
    <span className={`asset-thumb${fitFor(a).contain ? ' contain' : ''}`}>
      <Picture a={a} devUrl={devUrl} lazy />
    </span>
  );
}
