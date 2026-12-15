import { useEffectEvent, useLayoutEffect, useRef, useState, type ImgHTMLAttributes } from 'react';
import type { AssetRecord } from '@shared/types';
import { assetUrl } from '@shared/model';
import { coverWidth, previewFile } from '../lib/thumbs';
import { useDevicePixelRatio } from '../lib/device-pixel-ratio';

type Props = Omit<ImgHTMLAttributes<HTMLImageElement>, 'src' | 'srcSet' | 'sizes'> & {
  asset: Pick<AssetRecord, 'file' | 'width' | 'height' | 'variants'>;
  devUrl: string;
  /**
   * `cover`: the picture is cropped to fill its own box, so that box (both sides) is what it must cover.
   * Otherwise it is shown whole inside its container, and the container's width (capped by `maxHeight`) is.
   */
  cover?: boolean;
  /** Deliberate inspection: always the original file, whatever size it is shown at. */
  original?: boolean;
  /** The tallest the picture may render (CSS px). With its shape this caps the width it can reach. */
  maxHeight?: number;
};

const copies = (asset: Props['asset']) => `${asset.file}\n${(asset.variants ?? []).map((v) => v.file).join('\n')}`;

// A scroll through the library can mount thousands of pictures. One observer can follow their different
// boxes. Several uncropped pictures can also measure the same containing element.
const measurements = new WeakMap<Element, Set<() => void>>();
let sizes: ResizeObserver | undefined;
function watchSize(el: Element, measure: () => void) {
  if (typeof ResizeObserver === 'undefined') return;
  sizes ??= new ResizeObserver((entries) => {
    for (const entry of entries) measurements.get(entry.target)?.forEach((read) => read());
  });
  let listeners = measurements.get(el);
  if (!listeners) {
    listeners = new Set();
    measurements.set(el, listeners);
    sizes.observe(el);
  }
  listeners.add(measure);
  return () => {
    listeners.delete(measure);
    if (!listeners.size) {
      sizes?.unobserve(el);
      measurements.delete(el);
    }
  };
}

/**
 * An editor-side picture sized for where it is shown: it measures its box, multiplies by the device pixel ratio
 * and loads the smallest generated copy that covers that (the original when there is none). A copy that fails to
 * load is skipped for the next one, ending at the original. It loads nothing until it has been measured with a
 * size, so a lazy tile or a hidden panel never fetches the big file, and a hidden panel keeps its last size.
 */
export function AssetImage({ asset, devUrl, cover, original, maxHeight, onError, ...rest }: Props) {
  const ref = useRef<HTMLImageElement>(null);
  const measured = useRef<{ width: number; height: number } | null>(null);
  const currentFile = useRef(asset.file);
  const dpr = useDevicePixelRatio();
  // Copies that failed, only for the set of copies they were found in: a repaired folder starts again.
  const [failed, setFailed] = useState<{ key: string; files: ReadonlySet<string> }>();
  // Only the image needs its chosen URL. Apply it to the same element on resize, with the latest
  // asset and screen density, without a second React commit for every row scrolled into view.
  const choose = useEffectEvent(() => {
    const image = ref.current;
    const box = measured.current;
    if (!image || (!box && !original)) return;
    let file = asset.file;
    if (box && !original) {
      let width = cover ? coverWidth(box, asset) : box.width;
      if (maxHeight && asset.width && asset.height) width = Math.min(width, (maxHeight * asset.width) / asset.height);
      file = previewFile(asset, width, dpr, failed && failed.key === copies(asset) ? failed.files : undefined);
    }

    currentFile.current = file;
    const src = assetUrl(devUrl, file);
    if (image.getAttribute('src') === src) return;
    if (src) image.setAttribute('src', src);
    else image.removeAttribute('src');
  });
  useLayoutEffect(() => {
    choose();
  }, [asset, devUrl, cover, dpr, original, maxHeight, failed]);
  useLayoutEffect(() => {
    const el = cover ? ref.current : ref.current?.parentElement;
    if (!el) return;
    const measure = () => {
      const width = el.clientWidth;
      if (!width) return;
      const height = el.clientHeight;
      // ResizeObserver's first delivery usually confirms the synchronous measurement.
      if (width === measured.current?.width && height === measured.current.height) return;
      measured.current = { width, height };
      choose();
    };
    measure();
    return watchSize(el, measure);
  }, [cover]);
  return (
    <img
      ref={ref}
      {...rest}
      onError={(e) => {
        const file = currentFile.current;
        if (file !== asset.file) {
          const key = copies(asset);
          setFailed((f) => ({ key, files: new Set([...(f?.key === key ? f.files : []), file]) }));
        } else onError?.(e);
      }}
    />
  );
}
