import { createContext } from 'react';
import type { AssetRecord } from '@shared/types';
import { FOCUS_CENTER, type FocalPoint } from '@shared/focus';
import { frameCrop, ratioOf } from '@shared/picture-fit';
import { AssetImage } from './AssetImage';
import { fitFor } from './AssetPicture';

export { fitNote, frameCrop, ratioOf } from '@shared/picture-fit';

/**
 * The frame an image card's picture fills, when the selection is a picture whose code crops it to the box the canvas
 * measures for the selection (a code section's picture part), and the focus it is cropped at (#6782). Null everywhere
 * else: a section's own box is not its picture's frame, and a picture whose height follows its own shape is not cropped.
 */
export const PictureFrameContext = createContext<{ focus?: FocalPoint } | null>(null);

/**
 * A picture shown whole at its own shape inside a box of fixed height, with what a frame of `frame` shape cuts off
 * shaded and the part it keeps outlined (#6782). Without a frame (a post shows its pictures whole) nothing is shaded.
 */
export function PictureFit({
  asset,
  devUrl,
  frame,
  focus
}: {
  asset: AssetRecord;
  devUrl: string | null;
  frame: number | null;
  focus?: FocalPoint;
}) {
  // A picture of unknown size goes in a 4:3 box whole, never cropped to it.
  const known = ratioOf(asset);
  const crop = frameCrop(asset, frame, focus);
  const k = crop?.axis ? crop.keep : null;
  return (
    <div className="pfit" aria-hidden="true">
      <div
        className={`pfit-photo${fitFor(asset).alpha ? ' alpha' : ''}${known === null ? ' unsized' : ''}`}
        style={{ '--pfit-r': known ?? 4 / 3 } as React.CSSProperties}
      >
        {devUrl && <AssetImage asset={asset} devUrl={devUrl} cover alt="" />}
        {k && (
          <span
            className="pfit-window"
            style={{ left: `${k.x * 100}%`, top: `${k.y * 100}%`, width: `${k.w * 100}%`, height: `${k.h * 100}%` }}
          />
        )}
      </div>
    </div>
  );
}

/**
 * The picture as the frame shows it, for comparing: cropped to the frame's shape at its focus, or whole when there is
 * no frame (a post shows its pictures whole), inside a box of fixed size so two of them line up.
 */
export function FramedThumb({
  asset,
  devUrl,
  frame,
  focus = FOCUS_CENTER
}: {
  asset: AssetRecord;
  devUrl: string | null;
  frame: number | null;
  focus?: FocalPoint;
}) {
  const shape = frame ?? ratioOf(asset) ?? 4 / 3;
  return (
    <span className="pfit-thumb" aria-hidden="true">
      <span className="pfit-thumb-frame" style={{ '--pfit-r': shape } as React.CSSProperties}>
        {devUrl && (
          <AssetImage
            asset={asset}
            devUrl={devUrl}
            cover={frame !== null}
            className={frame === null ? 'contain' : undefined}
            style={{ objectPosition: `${focus.x}% ${focus.y}%` }}
            alt=""
          />
        )}
      </span>
    </span>
  );
}
