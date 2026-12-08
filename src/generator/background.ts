/**
 * A background image as CSS: the only place a url() is written into a stylesheet, and only for a library image whose
 * record names a project file. Everything here is plain CSS in the exported site.
 *
 * The picture paints through custom properties on the element (BG_VARS), read by the background longhands. A
 * `background` colour set in another rule (another size, a stronger layer, a state) is the shorthand, which resets
 * those longhands, so on an element that can carry a picture each `background` declaration paints them again from the
 * variables (`paintDecls`). Variables inherit, so each such element also starts them unset at zero specificity
 * (`resetDecls`): a box inside a hero never takes the hero's photograph.
 *
 * A scrim is its own layer, through a variable registered as an image (SCRIM_PROPERTY_CSS): one a browser can't paint
 * (a site colour it follows set to something that is no colour, or a colour syntax a browser doesn't take) falls back
 * to a transparent layer, rather than making the browser drop the whole background, picture and all.
 *
 * A design's rules live in components.css, which every page loads, so they never name a file there: they name the
 * picture by a variable of its own (`fileVar`), which the design's .svelte file defines on :root. A design no published
 * page imports defines nothing, ships no picture, and its rules paint none; every rule keeps its place in the cascade.
 *
 * A picture with AVIF or WebP copies offers them first, each tagged with its format (`type()` in image-set()), so a
 * browser fetches the best it can show at the width it picks. A browser that can't read `type()` would find the whole
 * value invalid and paint nothing, and a custom property can't fall back to an earlier declaration, so the offer goes
 * through a switch: typesCss sets TYPES_VAR (empty) only where `type()` is understood, a variable of the picture's
 * own holds the offer behind it, and the layer reads that variable with the original-format picture as its fallback.
 */
import { backgroundImageError, backgroundPosition, isPictureAsset } from '@shared/background-image';
import { isScrim } from '@shared/styles';
import { stableHash } from '@shared/ids';
import { MODERN_FORMATS, copyMime, type CopyMime } from '@shared/picture-formats';
import type { AssetRecord, BackgroundImageValue, StyleValue } from '@shared/types';

export const BG_VARS = { image: '--so-bg-image', size: '--so-bg-size', position: '--so-bg-position', repeat: '--so-bg-repeat' } as const;

/**
 * The variables a box's moving picture paints from, while the box has parallax (generator/parallax.ts): the picture
 * alone, where it lies, and the scrim that stays over it. A picture set to fill the box sets them; any other sets the
 * picture and scrim to none, and the box paints both itself, still, so the scrim is never painted twice.
 */
export const PARALLAX_BG_VARS = { image: '--so-px-image', position: '--so-px-position', scrim: '--so-px-scrim' } as const;
/**
 * Set to `none` on a box while its moving layer shows: a picture that fills the box reads it first, so the box paints
 * no picture under the layer. Registered so it doesn't inherit (PARALLAX_CSS): a box inside keeps painting its own.
 */
export const PARALLAX_HIDE_VAR = '--so-px-hide';

/** The scrim's layer, on the element that paints it; registered, so it doesn't inherit (see SCRIM_PROPERTY_CSS). */
export const SCRIM_VAR = '--so-bg-scrim';
/** The scrim's variable, registered as one image: a value a browser can't paint becomes a transparent layer instead. */
export const SCRIM_PROPERTY_CSS = `@property ${SCRIM_VAR} {\n\tsyntax: '<image>';\n\tinherits: false;\n\tinitial-value: linear-gradient(transparent, transparent);\n}\n`;

/** The widest a phone and a tablet screen can be, in CSS pixels (see MEDIA_QUERIES): the most a background spans there. */
export const RANGE_WIDTHS = { phone: 768, tablet: 1024 } as const;

/** A project file a library image names, as the site's address for it: under static/, in plain characters only. */
const FILE_RE = /^static\/((?:[A-Za-z0-9_-][A-Za-z0-9._-]*\/)*[A-Za-z0-9_-][A-Za-z0-9._-]*\.[A-Za-z0-9]+)$/;

/** The address of a library file, or null for a path that is not a plain file under static/. */
function fileUrl(file: unknown): string | null {
  if (typeof file !== 'string') return null;
  const m = FILE_RE.exec(file);
  return m && !m[1].split('/').some((s) => s === '.' || s === '..') ? `url("/${m[1]}")` : null;
}

/** The longhands that paint the element's background image from its variables, or `own` (what its `background` paints) without one. */
export function paintDecls(own = 'none'): string[] {
  return [
    `background-image: var(${BG_VARS.image}, ${own})`,
    `background-size: var(${BG_VARS.size}, auto)`,
    `background-position: var(${BG_VARS.position}, 0% 0%)`,
    `background-repeat: var(${BG_VARS.repeat}, repeat)`
  ];
}

/** The variables unset, so the element paints only a picture its own rules give it. */
export const resetDecls = (): string[] => Object.values(BG_VARS).map((v) => `${v}: initial`);

/** The variable a design's rules name one picture by, for one size range (none: the original). */
export function fileVar(assetId: string, span?: number): string {
  return `--so-bgf-${assetId.replace(/[^A-Za-z0-9_-]/g, '-')}-${stableHash(assetId)}${span ? `-${span}` : ''}`;
}

/** One image the picture can be drawn from, at its width in pixels, with the same width in each other modern format it has. */
interface Candidate {
  url: string;
  width: number;
  modern: Map<CopyMime, string>;
}

/**
 * The switch a picture's modern formats are offered behind: set to nothing by typesCss where a browser reads
 * `type()` in image-set(), and unset elsewhere, where every value naming it is invalid and its reader falls back.
 */
const TYPES_VAR = '--so-img-types';
/**
 * Sets TYPES_VAR where a browser reads `type()` in image-set(), on :root, so every element inherits it: written beside
 * every value that names it (`global` in a Svelte file's <style> block). Two copies set the same nothing.
 */
export const typesCss = (global = false): string =>
  `@supports (background-image: image-set(url("x.avif") type("image/avif") 1x)) {\n\t${global ? ':global(:root)' : ':root'} {\n\t\t${TYPES_VAR}: ;\n\t}\n}\n`;
/** Whether CSS names TYPES_VAR, and so needs typesCss beside it. */
export const offersTypes = (css: string): boolean => css.includes(`var(${TYPES_VAR})`);
/**
 * The variable a rule offers one picture's modern formats in (see TYPES_VAR), for a screen at most `span` wide, read
 * by the layers that paint it. Named for the picture and span, as a design's file variable is (see fileVar), so a rule
 * that offers another picture on the same element never changes what a layer another rule wrote reads.
 */
const modernVar = (assetId: string, span?: number) => fileVar(assetId, span).replace(/^--so-bgf-/, '--so-bgm-');

/** The usable width of a copy or the original: a whole number of pixels above zero. */
const isWidth = (w: unknown): w is number => typeof w === 'number' && Number.isInteger(w) && w > 0;

/**
 * A library image's files in its own format as candidates, narrowest first, each width once, with its copies in the
 * other modern formats at that width; none when the original's file or width is unknown.
 */
function candidates(asset: AssetRecord): Candidate[] {
  const original = fileUrl(asset.file);
  const width = asset.width;
  if (!original || !isWidth(width)) return [];
  const out = new Map<number, string>([[width, original]]);
  const modern = new Map<number, Map<CopyMime, string>>();
  for (const v of Array.isArray(asset.variants) ? asset.variants : []) {
    const mime = copyMime(v?.file);
    const url = fileUrl(v?.file);
    // A damaged copy is left out; the original still shows.
    if (!mime || !url || !isWidth(v.width) || v.width > width) continue;
    if (mime === asset.mime) {
      if (v.width < width && !out.has(v.width)) out.set(v.width, url);
    } else if ((MODERN_FORMATS as readonly string[]).includes(mime)) {
      const at = modern.get(v.width) ?? modern.set(v.width, new Map()).get(v.width)!;
      if (!at.has(mime)) at.set(mime, url);
    }
  }
  return [...out].sort(([a], [b]) => a - b).map(([w, url]) => ({ url, width: w, modern: modern.get(w) ?? new Map() }));
}

/** A picture as a layer: `plain` in its own format, and `typed`, its modern formats offered first (see TYPES_VAR), when it has any. */
interface Picture {
  plain: string;
  typed?: string;
}

/**
 * The same choice offered in the modern formats every chosen copy has, best first, each tagged with its format, then
 * in its own untagged: a browser drops the formats it can't show, then takes the first left at the density it needs.
 * A format some chosen width lacks is left out, so a browser picks the same width whatever it can show. An AVIF
 * picture is offered as itself first, then as WebP, as a <picture> offers it (see pictureSets); one that is the last
 * of the formats it would offer needs no offer. `density` is null for a single picture, offered at 1x so it keeps its
 * own size (a tile's size is the picture's).
 */
function offer(own: string, used: Candidate[], density: (c: Candidate) => number | null): Picture['typed'] {
  const formats: CopyMime[] = MODERN_FORMATS.filter((m) => m === own || used.every((c) => c.modern.has(m)));
  while (formats.at(-1) === own) formats.pop();
  if (!formats.length) return undefined;
  const options = used.flatMap((c) => {
    const d = `${density(c) ?? 1}x`;
    return [...formats.map((m) => `${m === own ? c.url : c.modern.get(m)} type("${m}") ${d}`), `${c.url} ${d}`];
  });
  return `image-set(${options.join(', ')})`;
}

/**
 * The picture for a screen at most `span` CSS pixels wide, chosen by the screen's width: each copy at least as wide
 * as the screen at one device pixel per CSS pixel, by its density there (a 960px copy on a 768px-wide phone is 1.25x),
 * so the browser picks the one its screen needs. A box narrower than the screen gets more than it needs; a tall box
 * that crops a wide picture to fill itself can still scale it up.
 */
function imageFor(asset: AssetRecord, original: string, span?: number): Picture {
  const all = candidates(asset);
  // The whole picture by its width: a damaged record could list its file again as a narrower copy.
  const whole = all.find((c) => c.width === asset.width);
  const alone = (c: Candidate | undefined, url: string): Picture => ({
    plain: url,
    ...(c ? { typed: offer(asset.mime, [c], () => null) } : {})
  });
  if (span === undefined || all.length < 2) return clean(alone(whole, original));
  const first = all.findIndex((c) => c.width >= span);
  if (first < 0) return clean(alone(whole, original));
  const density = (c: Candidate) => Math.round((c.width / span) * 1000) / 1000;
  // Two copies the same density apart would be the same choice: the narrower one is enough.
  const used = all.slice(first).filter((c, i, list) => i === 0 || density(c) !== density(list[i - 1]));
  if (used.length === 1) return clean(alone(used[0], used[0].url));
  return clean({ plain: `image-set(${used.map((c) => `${c.url} ${density(c)}x`).join(', ')})`, typed: offer(asset.mime, used, density) });
}

/** A picture without an empty offer. */
const clean = (p: Picture): Picture => (p.typed ? p : { plain: p.plain });

/** What a background image paints with, from the library: the record and the original's address, or null when nothing can be painted. */
function resolve(
  raw: StyleValue,
  assets: Record<string, AssetRecord>
): { value: BackgroundImageValue; asset: AssetRecord; original: string } | null {
  // Read again here: a hand-edited document never reached validation.
  if (backgroundImageError(raw, isScrim)) return null;
  const value = raw as BackgroundImageValue;
  const asset = Object.hasOwn(assets, value.assetId) ? assets[value.assetId] : undefined;
  if (!asset || !isPictureAsset(asset)) return null;
  const original = fileUrl(asset.file);
  return original ? { value, asset, original } : null;
}

/** Whether a background image value paints a picture: one the library holds, as an image, at an address the site can serve. */
export function paintsPicture(raw: StyleValue, assets: Record<string, AssetRecord>): boolean {
  return resolve(raw, assets) !== null;
}

/** The scrim as a layer: a colour is a gradient of one colour, since a plain colour cannot be a background image. */
const scrimLayer = (scrim: string) => (/^[a-z-]*gradient\(/i.test(scrim) ? scrim : `linear-gradient(${scrim}, ${scrim})`);

/** A tile is the original at every screen width: a copy picked by density would change a tile's size, and blur a grain. */
const spanFor = (value: BackgroundImageValue, span: number | undefined) => (value.size === 'tile' ? undefined : span);

/**
 * One tile's size: the width set, its height in proportion; else the picture's own size. An SVG drawn to a viewBox
 * alone has no size of its own, and "auto" would stretch one tile over the box, so an SVG takes the width on record:
 * the one it declares, or else its viewBox's (see imageInfo).
 */
function tileGeometry(value: BackgroundImageValue, asset: AssetRecord): string {
  const width =
    value.tileSize ??
    (asset.mime === 'image/svg+xml' && typeof asset.width === 'number' && Number.isFinite(asset.width) && asset.width > 0
      ? asset.width
      : undefined);
  return width === undefined ? 'auto' : `${width}px auto`;
}

/** How the picture's own layer lies in the box. A tile starts at the top left corner, so the pattern stays put as the box changes size. */
function placement(value: BackgroundImageValue, asset: AssetRecord): { size: string; position: string; repeat: string } {
  if (value.size === 'tile') return { size: tileGeometry(value, asset), position: '0% 0%', repeat: 'repeat' };
  return { size: value.size === 'contain' ? 'contain' : 'cover', position: backgroundPosition(value), repeat: 'no-repeat' };
}

/** A picture's own layer, as a rule writes it, and the declarations it needs in the same rule (see pictureLayer). */
interface Layer {
  image: string;
  decls: string[];
}

/** The picture's layers: its scrim over its own layer. */
function layers(r: NonNullable<ReturnType<typeof resolve>>, image: string): string {
  const scrim = typeof r.value.scrim === 'string' ? r.value.scrim.trim() : '';
  return scrim ? `var(${SCRIM_VAR}), ${image}` : image;
}

/**
 * The picture's own layer for a screen at most `span` wide, without its scrim. With `files` (a design's rules), the
 * file is named by its variable, defined in `files` for the design's own file to write, its modern formats offered
 * there; else the rule offers them itself, in its modernVar, and the layer falls back to the original format.
 */
function pictureLayer(r: NonNullable<ReturnType<typeof resolve>>, screen: number | undefined, files?: Map<string, string>): Layer {
  // The file and the variable naming it go by the same span, so a tiled use and a cropped one never share a variable.
  const span = spanFor(r.value, screen);
  const { plain, typed } = imageFor(r.asset, r.original, span);
  if (!files)
    return typed
      ? {
          image: `var(${modernVar(r.value.assetId, span)}, ${plain})`,
          decls: [`${modernVar(r.value.assetId, span)}: var(${TYPES_VAR}) ${typed}`]
        }
      : { image: plain, decls: [] };
  const name = fileVar(r.value.assetId, span);
  if (typed) {
    files.set(`${name}-m`, `var(${TYPES_VAR}) ${typed}`);
    files.set(name, `var(${name}-m, ${plain})`);
  } else files.set(name, plain);
  return { image: `var(${name})`, decls: [] };
}

/** Whether a picture fills its box, the one kind a box's parallax moves (a tile or a whole picture stays still). */
const fills = (value: BackgroundImageValue) => value.size !== 'tile' && value.size !== 'contain';

/**
 * The picture's layers on a box that has parallax (generator/parallax.ts): a picture that fills the box is painted by
 * the box only while its moving layer is not shown, and gives that layer the picture alone and where it lies; any other
 * leaves the layer empty and is painted by the box, still.
 */
function parallaxDecls(r: NonNullable<ReturnType<typeof resolve>>, image: string, all: string): string[] {
  if (!fills(r.value)) return [`${BG_VARS.image}: ${all}`, `${PARALLAX_BG_VARS.image}: none`, `${PARALLAX_BG_VARS.scrim}: none`];
  const scrim = typeof r.value.scrim === 'string' && r.value.scrim.trim() !== '';
  return [
    `${BG_VARS.image}: var(${PARALLAX_HIDE_VAR}, ${all})`,
    `${PARALLAX_BG_VARS.image}: ${image}`,
    `${PARALLAX_BG_VARS.position}: ${backgroundPosition(r.value)}`,
    `${PARALLAX_BG_VARS.scrim}: ${scrim ? `var(${SCRIM_VAR})` : 'none'}`
  ];
}

/** The declarations naming the picture for a screen at most `span` wide: its modern offer, if the rule makes one, then its layers. */
function imageDecls(
  r: NonNullable<ReturnType<typeof resolve>>,
  span: number | undefined,
  files: Map<string, string> | undefined,
  parallax: boolean
) {
  const layer = pictureLayer(r, span, files);
  const all = layers(r, layer.image);
  return [...layer.decls, ...(parallax ? parallaxDecls(r, layer.image, all) : [`${BG_VARS.image}: ${all}`])];
}

/**
 * The declarations a background image writes in one rule: its variables and the longhands that paint them. `span`
 * is the widest the screen can be where the rule applies (a phone's or tablet's rule picks a copy for it; without one,
 * the original). Nothing for a value that does not name a library image's file, a scrim outside its grammar, or a
 * hand-edited shape.
 */
export function backgroundImageDecls(
  raw: StyleValue,
  assets: Record<string, AssetRecord>,
  span?: number,
  files?: Map<string, string>,
  parallax = false
): string[] {
  const r = resolve(raw, assets);
  if (!r) return [];
  const scrim = typeof r.value.scrim === 'string' && r.value.scrim.trim() !== '';
  const own = placement(r.value, r.asset);
  // The scrim covers the whole box once, over the picture, whether the picture fills it, repeats or neither.
  const geometry = scrim
    ? { size: `100% 100%, ${own.size}`, position: `center, ${own.position}`, repeat: `no-repeat, ${own.repeat}` }
    : own;
  const image = imageDecls(r, span, files, parallax);
  return [
    ...(scrim ? [`${SCRIM_VAR}: ${scrimLayer(r.value.scrim!.trim())}`] : []),
    ...image,
    `${BG_VARS.size}: ${geometry.size}`,
    `${BG_VARS.position}: ${geometry.position}`,
    `${BG_VARS.repeat}: ${geometry.repeat}`,
    ...paintDecls()
  ];
}

/**
 * The picture alone for a phone's or tablet's screen (with its parallax layer's, on a box that has parallax), when a rule for every size names it: what that size's own rule
 * sets, so the original is fetched only where a screen needs it. Written even when the size takes the original, so a
 * rule for every size that wins over another's keeps winning at each size. Null for a value that paints nothing.
 */
export function backgroundImageAt(
  raw: StyleValue,
  assets: Record<string, AssetRecord>,
  span: number,
  files?: Map<string, string>,
  parallax = false
): string[] | null {
  const r = resolve(raw, assets);
  if (!r) return null;
  return imageDecls(r, span, files, parallax);
}
