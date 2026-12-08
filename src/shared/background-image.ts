/**
 * An element's background layers (#4602): the `backgroundImage` style value, an ordered stack whose first layer paints
 * on top. A layer is a library image, a gradient or a flat colour (an overlay that keeps text over a picture readable).
 * An image names its picture by asset ID, never by address, so the library counts it as a use, a replacement or removal
 * finds it, and only the generator turns it into CSS, from the library's own record of the file (see
 * generator/background.ts). No style string can hold url() itself.
 */
import { formatFocus, parseFocus } from './focus';
import type {
  AssetRecord,
  BackgroundBox,
  BackgroundImageLayer,
  BackgroundImageValue,
  BackgroundLayer,
  BackgroundRepeat,
  StyleValue
} from './types';

export const BACKGROUND_SIZES = ['cover', 'contain', 'tile'] as const;
export const BACKGROUND_REPEATS = ['repeat', 'repeat-x', 'repeat-y', 'no-repeat'] as const;
export const BACKGROUND_ATTACHMENTS = ['scroll', 'fixed'] as const;
/** The boxes a layer can be placed in (origin) and cut to (clip). */
export const BACKGROUND_BOXES = ['border-box', 'padding-box', 'content-box'] as const;
export const LAYER_TYPES = ['image', 'gradient', 'color'] as const;
export type LayerType = (typeof LAYER_TYPES)[number];
/** The most layers one stack holds. */
export const MAX_BACKGROUND_LAYERS = 8;
/** How wide one tile may be set, in CSS pixels. */
export const TILE_SIZE = { min: 1, max: 4000 } as const;
/** Where a layer is placed and cut when it says nothing: CSS's own defaults. */
export const DEFAULT_ORIGIN: BackgroundBox = 'padding-box';
export const DEFAULT_CLIP: BackgroundBox = 'border-box';
const BOX_KEYS = ['origin', 'clip'] as const;
const KEYS: Record<LayerType, Set<string>> = {
  image: new Set(['type', 'assetId', 'size', 'tileSize', 'position', 'repeat', 'attachment', ...BOX_KEYS]),
  gradient: new Set(['type', 'gradient', ...BOX_KEYS]),
  color: new Set(['type', 'color', ...BOX_KEYS])
};
const MAX_ASSET_ID = 200;
const MAX_PAINT = 400;

const plain = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/**
 * Whether a stored style value is shaped as a background stack: `{ layers }`, each layer saying its type. An empty list
 * reads as one too (it turns off the layers set elsewhere), as it does for a filter: the two mean the same.
 */
export function isBackgroundImageValue(v: unknown): v is BackgroundImageValue {
  if (!plain(v) || 'token' in v || !Array.isArray(v.layers)) return false;
  return v.layers.every((l) => plain(l) && typeof l.type === 'string');
}

/** Whether a gradient is the one a layer takes: a gradient the overlay grammar reads. */
const isGradientText = (s: string) => /^[a-z-]*gradient\(/i.test(s);

/**
 * Why one layer is not one the stack takes, or null when it is. `paintOk` checks a gradient's or colour's text (the
 * overlay grammar: a colour, which may follow a site colour by its variable, or one linear or radial gradient of them).
 */
export function backgroundLayerError(l: unknown, paintOk: (s: string) => boolean): string | null {
  if (!plain(l) || typeof l.type !== 'string' || !(LAYER_TYPES as readonly string[]).includes(l.type))
    return 'A background layer is { "type": "image" | "gradient" | "color", ... }.';
  const type = l.type as LayerType;
  const extra = Object.keys(l).find((k) => !KEYS[type].has(k));
  if (extra !== undefined) return `A ${type} layer holds ${[...KEYS[type]].join(', ')} only, not "${extra.slice(0, 40)}".`;
  for (const k of BOX_KEYS)
    if (l[k] !== undefined && !(BACKGROUND_BOXES as readonly unknown[]).includes(l[k]))
      return `A layer's ${k} must be border-box, padding-box or content-box.`;
  if (type === 'gradient') {
    const g = typeof l.gradient === 'string' ? l.gradient.trim() : '';
    return g && g.length <= MAX_PAINT && isGradientText(g) && paintOk(g)
      ? null
      : 'A gradient layer holds one linear-, radial- or conic-gradient() of colors (repeating or not), such as linear-gradient(to bottom, transparent, rgba(0, 0, 0, 0.6)); a color may be a site color such as var(--so-color-primary).';
  }
  if (type === 'color') {
    const c = typeof l.color === 'string' ? l.color.trim() : '';
    return c && c.length <= MAX_PAINT && !isGradientText(c) && paintOk(c)
      ? null
      : 'A color layer holds one color, such as rgba(0, 0, 0, 0.55), #0008, oklch(0.2 0 0 / 0.5) or color-mix(in srgb, var(--so-color-background) 75%, transparent) (a site color that follows the dark palette).';
  }
  if (typeof l.assetId !== 'string' || !l.assetId.trim() || l.assetId.length > MAX_ASSET_ID)
    return 'An image layer needs the assetId of a library image.';
  if (l.size !== undefined && !(BACKGROUND_SIZES as readonly unknown[]).includes(l.size))
    return 'An image layer\'s size must be "cover" (fill the box, cropping), "contain" (show the whole picture) or "tile" (its own size).';
  if (
    l.tileSize !== undefined &&
    !(Number.isInteger(l.tileSize) && (l.tileSize as number) >= TILE_SIZE.min && (l.tileSize as number) <= TILE_SIZE.max)
  )
    return `An image layer's tileSize is the width of one tile: a whole number of CSS pixels from ${TILE_SIZE.min} to ${TILE_SIZE.max}.`;
  if (l.position !== undefined && parseFocus(l.position) === null)
    return 'An image layer\'s position must be center, top, bottom, left, right, or two percentages across and down such as "50% 20%".';
  if (l.repeat !== undefined && !(BACKGROUND_REPEATS as readonly unknown[]).includes(l.repeat))
    return 'An image layer\'s repeat must be "repeat", "repeat-x" (across), "repeat-y" (down) or "no-repeat".';
  if (l.attachment !== undefined && !(BACKGROUND_ATTACHMENTS as readonly unknown[]).includes(l.attachment))
    return 'An image layer\'s attachment must be "scroll" (moves with the page) or "fixed" (stays put as the page scrolls).';
  return null;
}

/**
 * Why a value is not a background stack this property takes, or null when it is: exactly `{ layers }`, at most
 * MAX_BACKGROUND_LAYERS, each passing `backgroundLayerError`. Whether an image's asset is a library image is checked
 * against the project elsewhere.
 */
export function backgroundImageError(v: unknown, paintOk: (s: string) => boolean): string | null {
  if (!plain(v) || !Array.isArray(v.layers))
    return 'Background layers must be { "layers": [...] }, the top layer first, each an image { "type": "image", "assetId": "..." }, a gradient { "type": "gradient", "gradient": "linear-gradient(...)" } or a color { "type": "color", "color": "..." }.';
  const extra = Object.keys(v).find((k) => k !== 'layers');
  if (extra !== undefined) return `Background layers hold "layers" only, not "${extra.slice(0, 40)}".`;
  if (v.layers.length > MAX_BACKGROUND_LAYERS) return `Background layers hold at most ${MAX_BACKGROUND_LAYERS} layers.`;
  for (const [i, l] of v.layers.entries()) {
    const why = backgroundLayerError(l, paintOk);
    if (why) return v.layers.length > 1 ? `Layer ${i + 1}: ${why}` : why;
  }
  return null;
}

/** How an image layer repeats when it says nothing: a picture at its own size repeats, one sized to the box doesn't. */
export const defaultRepeat = (l: Pick<BackgroundImageLayer, 'size'>): BackgroundRepeat => (l.size === 'tile' ? 'repeat' : 'no-repeat');

/** A layer's place and cut, kept as they are set: only what differs from CSS's defaults. */
function boxes(l: BackgroundLayer): Pick<BackgroundLayer, 'origin' | 'clip'> {
  return {
    ...(l.origin !== undefined && l.origin !== DEFAULT_ORIGIN ? { origin: l.origin } : {}),
    ...(l.clip !== undefined && l.clip !== DEFAULT_CLIP ? { clip: l.clip } : {})
  };
}

/**
 * One layer as stored: its keys in one order, and nothing that says what is assumed anyway (cover, the centre, the
 * repeat its size implies, scrolling with the page, the padding box and the border box), so equal choices compare equal.
 * Assumes the layer passed `backgroundLayerError`.
 */
export function canonicalBackgroundLayer(l: BackgroundLayer): BackgroundLayer {
  if (l.type === 'gradient') return { type: 'gradient', gradient: l.gradient.trim(), ...boxes(l) };
  if (l.type === 'color') return { type: 'color', color: l.color.trim(), ...boxes(l) };
  const out: BackgroundImageLayer = { type: 'image', assetId: l.assetId };
  if (l.size === 'contain' || l.size === 'tile') out.size = l.size;
  // Kept while the picture is not at its own size, for when it is again, as the focus is while nothing is cropped.
  if (l.tileSize !== undefined) out.tileSize = l.tileSize;
  const focus = l.position === undefined ? null : parseFocus(l.position);
  const position = focus ? formatFocus(focus) : undefined;
  if (position && position !== '50% 50%') out.position = position;
  if (l.repeat !== undefined && l.repeat !== defaultRepeat(out)) out.repeat = l.repeat;
  if (l.attachment === 'fixed') out.attachment = 'fixed';
  return { ...out, ...boxes(l) };
}

/** A stack as stored: each layer canonical (see canonicalBackgroundLayer). Assumes the value passed `backgroundImageError`. */
export function canonicalBackgroundImage(v: BackgroundImageValue): BackgroundImageValue {
  return { layers: v.layers.map(canonicalBackgroundLayer) };
}

/**
 * A layer turned into another type: a fresh layer of that type with `payload`, keeping only where it is placed and
 * cut (origin and clip). Everything else (a picture's size, focus, repeat and attachment) belongs to the old type.
 */
export function switchLayerType(
  l: BackgroundLayer,
  type: LayerType,
  payload: { assetId?: string; gradient?: string; color?: string }
): BackgroundLayer {
  const keep = { ...(l.origin !== undefined ? { origin: l.origin } : {}), ...(l.clip !== undefined ? { clip: l.clip } : {}) };
  if (type === 'image') return { type, assetId: payload.assetId ?? '', ...keep };
  if (type === 'gradient') return { type, gradient: payload.gradient ?? '', ...keep };
  return { type, color: payload.color ?? '', ...keep };
}

/** The image layers of a background value (none for any other value). */
export function imageLayers(v: unknown): BackgroundImageLayer[] {
  return isBackgroundImageValue(v) ? v.layers.filter((l): l is BackgroundImageLayer => l.type === 'image') : [];
}

/** The library images a background value names, each once, top first. */
export function backgroundAssetIds(v: unknown): string[] {
  return [...new Set(imageLayers(v).flatMap((l) => (typeof l.assetId === 'string' ? [l.assetId] : [])))];
}

/** The colour and gradient texts a background value paints, top first: what can name a site colour. */
export function backgroundPaints(v: unknown): string[] {
  if (!isBackgroundImageValue(v)) return [];
  return v.layers.flatMap((l) =>
    l.type === 'gradient' && typeof l.gradient === 'string'
      ? [l.gradient]
      : l.type === 'color' && typeof l.color === 'string'
        ? [l.color]
        : []
  );
}

/** A colour or gradient layer as a background image: a gradient as it is, a colour as a gradient of one colour. */
export function paintLayer(l: { type: 'gradient'; gradient: string } | { type: 'color'; color: string }): string {
  const s = l.type === 'gradient' ? l.gradient.trim() : l.color.trim();
  return l.type === 'gradient' ? s : `linear-gradient(${s}, ${s})`;
}

/** The value with every image layer naming `from` naming `to` instead, the rest as they are. */
export function replaceBackgroundAsset(v: BackgroundImageValue, from: string, to: string): BackgroundImageValue {
  return { layers: v.layers.map((l) => (l.type === 'image' && l.assetId === from ? { ...l, assetId: to } : l)) };
}

/** The focus an image layer keeps in view, as "X% Y%". */
export function backgroundPosition(v: Pick<BackgroundImageLayer, 'position'>): string {
  const focus = v.position === undefined ? null : parseFocus(v.position);
  return focus ? formatFocus(focus) : '50% 50%';
}

/**
 * The picture a box's parallax can move (generator/parallax.ts), with the overlays above it: only a stack whose bottom
 * layer is its one picture, filling the box (cover, not repeated, scrolling with the page, in the usual boxes), under
 * colour and gradient layers in the usual boxes. Any other stack stays still, painted whole by the box. Null then.
 */
export function movingPicture(v: BackgroundImageValue): { picture: BackgroundImageLayer; overlays: BackgroundLayer[] } | null {
  const picture = v.layers.at(-1);
  if (!picture || picture.type !== 'image') return null;
  const usual = (l: BackgroundLayer) => (l.origin ?? DEFAULT_ORIGIN) === DEFAULT_ORIGIN && (l.clip ?? DEFAULT_CLIP) === DEFAULT_CLIP;
  const overlays = v.layers.slice(0, -1);
  if (overlays.some((l) => l.type === 'image' || !usual(l))) return null;
  if (picture.size === 'tile' || picture.size === 'contain') return null;
  if ((picture.repeat ?? defaultRepeat(picture)) !== 'no-repeat' || picture.attachment === 'fixed' || !usual(picture)) return null;
  return { picture, overlays };
}

/** Whether a library record is a picture a background can show: an image, with an image file. */
export function isPictureAsset(a: Pick<AssetRecord, 'kind' | 'mime'> | null | undefined): boolean {
  return !!a && a.kind === 'image' && typeof a.mime === 'string' && a.mime.startsWith('image/');
}

/** Whether any rule in a set of styles sets background layers (an empty list too: it turns off the layers beneath). */
export function hasBackgroundImage(styles: Partial<Record<string, Record<string, StyleValue> | undefined>> | undefined): boolean {
  if (!styles || typeof styles !== 'object') return false;
  return Object.values(styles).some((props) => !!props && typeof props === 'object' && props.backgroundImage !== undefined);
}

/**
 * Whether any rule in a set of styles paints through the background's variables (generator/background.ts): background
 * layers, or a background clip, which every later background shorthand must paint again.
 */
export function hasBackgroundPaint(styles: Partial<Record<string, Record<string, StyleValue> | undefined>> | undefined): boolean {
  if (!styles || typeof styles !== 'object') return false;
  return Object.values(styles).some(
    (props) => !!props && typeof props === 'object' && (props.backgroundImage !== undefined || props.backgroundClip !== undefined)
  );
}

/** What a stack sets beyond a picture's size, place and repeat: a layer fixed as the page scrolls, placed or cut in another box. */
export type BackgroundExtra = 'attachment' | 'origin' | 'clip';

/** The extras a stack's layers set away from CSS's defaults. */
export function backgroundExtras(v: BackgroundImageValue): Set<BackgroundExtra> {
  const out = new Set<BackgroundExtra>();
  for (const l of v.layers) {
    if (l.type === 'image' && l.attachment === 'fixed') out.add('attachment');
    if (l.origin !== undefined && l.origin !== DEFAULT_ORIGIN) out.add('origin');
    if (l.clip !== undefined && l.clip !== DEFAULT_CLIP) out.add('clip');
  }
  return out;
}

/** The CSS longhands a stack's layers are painted through. */
export function backgroundLonghands(v: BackgroundImageValue): string[] {
  const extras = backgroundExtras(v);
  return [
    'background-image',
    'background-size',
    'background-position',
    'background-repeat',
    ...(extras.has('attachment') ? ['background-attachment'] : []),
    ...(extras.has('origin') ? ['background-origin'] : []),
    ...(extras.has('clip') ? ['background-clip'] : [])
  ];
}

/**
 * What text over a stack reads against first: the top layer's colour or gradient, when it covers the whole box (its
 * usual boxes); '' when the top layer is a picture; null when the top layer is cut to or placed in another box, so
 * what shows where the text sits can't be told from the value.
 */
export function topOverlay(v: BackgroundImageValue): string | null {
  const top = v.layers[0];
  if (!top || top.type === 'image') return '';
  if ((top.origin ?? DEFAULT_ORIGIN) !== DEFAULT_ORIGIN || (top.clip ?? DEFAULT_CLIP) !== DEFAULT_CLIP) return null;
  return top.type === 'color' ? top.color.trim() : top.gradient.trim();
}
