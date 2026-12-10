/**
 * Background layers as CSS (#4602): the only place a url() is written into a stylesheet, and only for a library image
 * whose record names a project file. Everything here is plain CSS in the exported site.
 *
 * The layers paint through custom properties on the element (BG_VARS), one list each, top layer first, read by the
 * background longhands. A `background` colour set in another rule (another size, a stronger layer, a state) is the
 * shorthand, which resets those longhands, so on an element that can carry layers each `background` declaration paints
 * them again from the variables (`paintDecls`). Variables inherit, so each such element also starts them unset at zero
 * specificity (`resetDecls`): a box inside a hero never takes the hero's photograph. Where a layer stays put as the
 * page scrolls, or sits or is cut in another box, or an element cuts its background to its text, the project writes
 * those longhands too (`BackgroundExtra`), and every rule that paints layers says them, so a stronger rule's layers
 * never take a weaker rule's.
 *
 * A colour or gradient layer is its own variable, registered as an image (paintPropertiesCss): one a browser can't
 * paint (a site colour it follows set to something that is no colour, or a colour syntax a browser doesn't take) falls
 * back to a transparent layer, rather than making the browser drop the whole background, pictures and all.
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
import {
  DEFAULT_CLIP,
  DEFAULT_ORIGIN,
  backgroundExtras,
  backgroundImageError,
  backgroundPosition,
  defaultRepeat,
  isPictureAsset,
  movingPicture,
  paintLayer,
  type BackgroundExtra
} from '@shared/background-image';
import { isScrim } from '@shared/styles';
import { stableHash } from '@shared/ids';
import { MODERN_FORMATS, copyMime, type CopyMime } from '@shared/picture-formats';
import type { AssetRecord, BackgroundImageLayer, BackgroundImageValue, BackgroundLayer, StyleValue } from '@shared/types';

export const BG_VARS = { image: '--so-bg-image', size: '--so-bg-size', position: '--so-bg-position', repeat: '--so-bg-repeat' } as const;
/** The lists a project writes only once some layer or element uses them (see BackgroundExtra). */
export const BG_EXTRA_VARS = { attachment: '--so-bg-attachment', origin: '--so-bg-origin', clip: '--so-bg-clip' } as const;
/** An element's own background clip (the `backgroundClip` style), over every layer's: what each repaint cuts to. */
export const BG_CLIP_ALL_VAR = '--so-bg-clip-all';

/**
 * The variables a box's moving picture paints from, while the box has parallax (generator/parallax.ts): the picture
 * alone, where it lies, and the colour and gradient layers that stay over it. Only a stack whose one picture fills the
 * box beneath them moves (see movingPicture); any other sets the picture and overlays to none, and the box paints its
 * whole stack itself, still, so no layer is painted twice.
 */
export const PARALLAX_BG_VARS = { image: '--so-px-image', position: '--so-px-position', scrim: '--so-px-scrim' } as const;
/**
 * Set to `none` on a box while its moving layer shows: a picture that fills the box reads it first, so the box paints
 * no picture under the layer. Registered so it doesn't inherit (PARALLAX_CSS): a box inside keeps painting its own.
 */
export const PARALLAX_HIDE_VAR = '--so-px-hide';

/**
 * Set to `none` on a box whose own background clip cuts it to less than the whole box (#4602): its moving layer paints
 * nothing, as it would cover the padding or show through clear letters, and the box paints its layers still. Each box
 * with a moving layer unsets it for itself (PARALLAX_CSS), so a box inside never takes it.
 */
export const PARALLAX_OFF_VAR = '--so-px-off';

/**
 * The declarations an element's own background clip adds to the rule it is in, after the clip's own CSS: the clip every
 * repaint of its layers cuts to (see paintDecls), and on a box whose picture moves, the layer turned off while the clip
 * is anything but the whole box.
 */
export function clipDecls(value: StyleValue, host: boolean): string[] {
  const clip = String(value).trim();
  if (!host) return [`${BG_CLIP_ALL_VAR}: ${clip}`];
  return clip === DEFAULT_CLIP
    ? [`${BG_CLIP_ALL_VAR}: ${clip}`, `${PARALLAX_OFF_VAR}: initial`]
    : [`${BG_CLIP_ALL_VAR}: ${clip}`, `${PARALLAX_OFF_VAR}: none`, `${PARALLAX_HIDE_VAR}: initial`];
}

/** A colour or gradient layer's variable, by its place in the stack; registered, so it doesn't inherit (see paintPropertiesCss). */
export const paintVar = (index: number): string => `--so-bg-paint-${index}`;
const PAINT_VAR_RE = /--so-bg-paint-(\d+):/g;
/** One paint variable registered as an image: a value a browser can't paint becomes a transparent layer instead. */
export const paintPropertyCss = (index: number): string =>
  `@property ${paintVar(index)} {\n\tsyntax: '<image>';\n\tinherits: false;\n\tinitial-value: linear-gradient(transparent, transparent);\n}\n`;
/**
 * An element's own clip, registered so it doesn't inherit: a link or box inside a clipped one paints its background to
 * its own clip, never the box around it.
 */
export const CLIP_ALL_PROPERTY_CSS = `@property ${BG_CLIP_ALL_VAR} {\n\tsyntax: '*';\n\tinherits: false;\n}\n`;
/**
 * The declarations of a stylesheet that paintPropertiesCss registers a variable for, each once, in order: what it reads
 * of a stylesheet whose registrations go in another (the website's site.css registers its routes' own, see
 * generateSharedSiteCss).
 */
export function paintNeeds(css: string): string {
  const used = [...new Set([...css.matchAll(PAINT_VAR_RE)].map((m) => m[0]))].sort();
  if (css.includes(`${BG_CLIP_ALL_VAR}:`)) used.push(`${BG_CLIP_ALL_VAR}:`);
  return used.join('\n');
}
/** The registrations of every paint variable a stylesheet sets, in order, each once, and of the element's own clip. */
export function paintPropertiesCss(css: string): string {
  const used = new Set([...css.matchAll(PAINT_VAR_RE)].map((m) => Number(m[1])));
  const clip = css.includes(`${BG_CLIP_ALL_VAR}:`) ? CLIP_ALL_PROPERTY_CSS : '';
  return (
    clip +
    [...used]
      .sort((a, b) => a - b)
      .map(paintPropertyCss)
      .join('')
  );
}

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

const NO_EXTRAS: ReadonlySet<BackgroundExtra> = new Set();
/** What an element's background is cut to: its own clip, else each layer's, else the whole box. */
const CLIP = `var(${BG_CLIP_ALL_VAR}, var(${BG_EXTRA_VARS.clip}, ${DEFAULT_CLIP}))`;

/**
 * A link's or button's clip painted again after its background shorthand (which resets it): links paint no layers of
 * their own, so only the element's own clip is replayed, while the project uses one anywhere.
 */
export const clipReplayDecls = (): string[] => [
  `-webkit-background-clip: var(${BG_CLIP_ALL_VAR}, ${DEFAULT_CLIP})`,
  `background-clip: var(${BG_CLIP_ALL_VAR}, ${DEFAULT_CLIP})`
];

/**
 * The longhands that paint the element's layers from their variables, or `own` (what its `background` paints) without
 * them, with the `extras` the project uses.
 */
export function paintDecls(own = 'none', extras: ReadonlySet<BackgroundExtra> = NO_EXTRAS): string[] {
  return [
    `background-image: var(${BG_VARS.image}, ${own})`,
    `background-size: var(${BG_VARS.size}, auto)`,
    `background-position: var(${BG_VARS.position}, 0% 0%)`,
    `background-repeat: var(${BG_VARS.repeat}, repeat)`,
    ...(extras.has('attachment') ? [`background-attachment: var(${BG_EXTRA_VARS.attachment}, scroll)`] : []),
    ...(extras.has('origin') ? [`background-origin: var(${BG_EXTRA_VARS.origin}, ${DEFAULT_ORIGIN})`] : []),
    // Safari reads a clip to the text only from the prefixed property.
    ...(extras.has('clip') ? [`-webkit-background-clip: ${CLIP}`, `background-clip: ${CLIP}`] : [])
  ];
}

/** The variables unset, so the element paints only layers its own rules give it. */
export const resetDecls = (extras: ReadonlySet<BackgroundExtra> = NO_EXTRAS): string[] =>
  [
    ...Object.values(BG_VARS),
    ...(['attachment', 'origin', 'clip'] as const).filter((x) => extras.has(x)).map((x) => BG_EXTRA_VARS[x]),
    ...(extras.has('clip') ? [BG_CLIP_ALL_VAR] : [])
  ].map((v) => `${v}: initial`);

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

/** An image layer as painted, from the library: the record and the original's address. */
interface Picture1 {
  layer: BackgroundImageLayer;
  asset: AssetRecord;
  original: string;
}

/** One layer the stack paints, at its place in the stack: a picture the library can serve, or a colour or gradient. */
type Resolved = { index: number; layer: BackgroundLayer; picture?: Picture1 };

/**
 * What a stack paints, from the library: each layer that can be painted, in order, a picture the library no longer
 * holds (or can't serve) left out. Null for a value outside the grammar, or a stack none of whose layers can be painted.
 * An empty stack paints nothing, on purpose: it turns off the layers beneath it.
 */
function resolve(raw: StyleValue, assets: Record<string, AssetRecord>): { value: BackgroundImageValue; layers: Resolved[] } | null {
  // Read again here: a hand-edited document never reached validation.
  if (backgroundImageError(raw, isScrim)) return null;
  const value = raw as BackgroundImageValue;
  const layers: Resolved[] = [];
  for (const [index, layer] of value.layers.entries()) {
    if (layer.type !== 'image') {
      layers.push({ index, layer });
      continue;
    }
    const asset = Object.hasOwn(assets, layer.assetId) ? assets[layer.assetId] : undefined;
    const original = asset && isPictureAsset(asset) ? fileUrl(asset.file) : null;
    if (asset && original) layers.push({ index, layer, picture: { layer, asset, original } });
  }
  return layers.length || !value.layers.length ? { value, layers } : null;
}

/** Whether a background value paints a picture: one the library holds, as an image, at an address the site can serve. */
export function paintsPicture(raw: StyleValue, assets: Record<string, AssetRecord>): boolean {
  return !!resolve(raw, assets)?.layers.some((l) => l.picture);
}

/** A tile is the original at every screen width: a copy picked by density would change a tile's size, and blur a grain. */
const spanFor = (layer: BackgroundImageLayer, span: number | undefined) => (layer.size === 'tile' ? undefined : span);

/**
 * One tile's size: the width set, its height in proportion; else the picture's own size. An SVG drawn to a viewBox
 * alone has no size of its own, and "auto" would stretch one tile over the box, so an SVG takes the width on record:
 * the one it declares, or else its viewBox's (see imageInfo).
 */
function tileGeometry(layer: BackgroundImageLayer, asset: AssetRecord): string {
  const width =
    layer.tileSize ??
    (asset.mime === 'image/svg+xml' && typeof asset.width === 'number' && Number.isFinite(asset.width) && asset.width > 0
      ? asset.width
      : undefined);
  return width === undefined ? 'auto' : `${width}px auto`;
}

/**
 * How one layer lies in the box. A picture at its own size starts at the top left corner, so the pattern stays put as
 * the box changes size; a colour or gradient covers the box once, over whatever is beneath it.
 */
function placement(r: Resolved): { size: string; position: string; repeat: string } {
  if (!r.picture) return { size: '100% 100%', position: 'center', repeat: 'no-repeat' };
  const { layer, asset } = r.picture;
  const repeat = layer.repeat ?? defaultRepeat(layer);
  if (layer.size === 'tile') return { size: tileGeometry(layer, asset), position: '0% 0%', repeat };
  return { size: layer.size === 'contain' ? 'contain' : 'cover', position: backgroundPosition(layer), repeat };
}

/** A picture's own layer, as a rule writes it, and the declarations it needs in the same rule (see pictureLayer). */
interface Layer {
  image: string;
  decls: string[];
}

/**
 * A picture's own layer for a screen at most `span` wide. With `files` (a design's rules), the file is named by its
 * variable, defined in `files` for the design's own file to write, its modern formats offered there; else the rule
 * offers them itself, in its modernVar, and the layer falls back to the original format.
 */
function pictureLayer(p: Picture1, screen: number | undefined, files?: Map<string, string>): Layer {
  // The file and the variable naming it go by the same span, so a tiled use and a cropped one never share a variable.
  const span = spanFor(p.layer, screen);
  const { plain, typed } = imageFor(p.asset, p.original, span);
  if (!files)
    return typed
      ? {
          image: `var(${modernVar(p.layer.assetId, span)}, ${plain})`,
          decls: [`${modernVar(p.layer.assetId, span)}: var(${TYPES_VAR}) ${typed}`]
        }
      : { image: plain, decls: [] };
  const name = fileVar(p.layer.assetId, span);
  if (typed) {
    files.set(`${name}-m`, `var(${TYPES_VAR}) ${typed}`);
    files.set(name, `var(${name}-m, ${plain})`);
  } else files.set(name, plain);
  return { image: `var(${name})`, decls: [] };
}

/** The variable a colour or gradient layer paints from. */
const paintRef = (r: Resolved) => `var(${paintVar(r.index)})`;

/**
 * The declarations naming the stack's layers for a screen at most `span` wide: each picture's modern offer, if the rule
 * makes one, then the list of layers. On a box that has parallax (generator/parallax.ts), a stack whose one picture
 * fills the box beneath its overlays (movingPicture) gives the moving layer that picture, where it lies, and the
 * overlays, and paints its own stack only while that layer is not shown; any other leaves the moving layer empty and
 * paints its stack itself, still.
 */
function imageDecls(layers: Resolved[], span: number | undefined, files: Map<string, string> | undefined, parallax: boolean) {
  const decls: string[] = [];
  const images = layers.map((r) => {
    if (!r.picture) return paintRef(r);
    const layer = pictureLayer(r.picture, span, files);
    decls.push(...layer.decls);
    return layer.image;
  });
  const all = images.join(', ');
  if (!parallax) return [...decls, `${BG_VARS.image}: ${all}`];
  const moving = movingPicture({ layers: layers.map((r) => r.layer) });
  if (!moving) return [...decls, `${BG_VARS.image}: ${all}`, `${PARALLAX_BG_VARS.image}: none`, `${PARALLAX_BG_VARS.scrim}: none`];
  const overlays = layers.slice(0, -1).map(paintRef);
  return [
    ...decls,
    `${BG_VARS.image}: var(${PARALLAX_HIDE_VAR}, ${all})`,
    `${PARALLAX_BG_VARS.image}: ${images.at(-1)}`,
    `${PARALLAX_BG_VARS.position}: ${backgroundPosition(moving.picture)}`,
    `${PARALLAX_BG_VARS.scrim}: ${overlays.length ? overlays.join(', ') : 'none'}`
  ];
}

/**
 * The declarations a stack writes in one rule: its variables and the longhands that paint them. `span` is the widest
 * the screen can be where the rule applies (a phone's or tablet's rule picks a copy of each picture for it; without
 * one, the original). `extras` are what the project uses anywhere (see BackgroundExtra): a list this stack leaves at
 * its defaults is unset, so it never takes a weaker rule's. Nothing for a value outside the grammar, or a stack none of
 * whose layers can be painted; an empty stack paints nothing over the layers beneath it.
 */
export function backgroundImageDecls(
  raw: StyleValue,
  assets: Record<string, AssetRecord>,
  span?: number,
  files?: Map<string, string>,
  parallax = false,
  extras: ReadonlySet<BackgroundExtra> = NO_EXTRAS
): string[] {
  const r = resolve(raw, assets);
  if (!r) return [];
  const own = backgroundExtras(r.value);
  const used = new Set([...extras, ...own]);
  if (!r.layers.length) {
    const off = resetDecls(used).filter((d) => !d.startsWith(BG_CLIP_ALL_VAR));
    return [
      ...off,
      ...(parallax ? [`${PARALLAX_BG_VARS.image}: none`, `${PARALLAX_BG_VARS.scrim}: none`] : []),
      ...paintDecls('none', used)
    ];
  }
  const geometry = r.layers.map(placement);
  const list = (f: (r: Resolved) => string) => r.layers.map(f).join(', ');
  const extraDecls = (['attachment', 'origin', 'clip'] as const)
    .filter((x) => used.has(x))
    .map((x) =>
      !own.has(x)
        ? `${BG_EXTRA_VARS[x]}: initial`
        : x === 'attachment'
          ? `${BG_EXTRA_VARS[x]}: ${list((l) => (l.layer.type === 'image' && l.layer.attachment === 'fixed' ? 'fixed' : 'scroll'))}`
          : x === 'origin'
            ? `${BG_EXTRA_VARS[x]}: ${list((l) => l.layer.origin ?? DEFAULT_ORIGIN)}`
            : `${BG_EXTRA_VARS[x]}: ${list((l) => l.layer.clip ?? DEFAULT_CLIP)}`
    );
  return [
    ...r.layers.flatMap((l) => (l.layer.type === 'image' ? [] : [`${paintVar(l.index)}: ${paintLayer(l.layer)}`])),
    ...imageDecls(r.layers, span, files, parallax),
    `${BG_VARS.size}: ${geometry.map((g) => g.size).join(', ')}`,
    `${BG_VARS.position}: ${geometry.map((g) => g.position).join(', ')}`,
    `${BG_VARS.repeat}: ${geometry.map((g) => g.repeat).join(', ')}`,
    ...extraDecls,
    ...paintDecls('none', used)
  ];
}

/**
 * The layers alone for a phone's or tablet's screen (with the parallax layer's, on a box that has parallax), for a
 * rule for every size: what that size's own rule sets, so the original of each picture is fetched only where a screen
 * needs it. Written for every stack, one with no picture and an empty one too, so a rule for every size that wins over
 * another's keeps winning at each size rather than handing the image list back to the weaker rule's copy. Null for a
 * value outside the grammar or none of whose layers can be painted.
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
  if (!r.layers.length)
    return [`${BG_VARS.image}: initial`, ...(parallax ? [`${PARALLAX_BG_VARS.image}: none`, `${PARALLAX_BG_VARS.scrim}: none`] : [])];
  return imageDecls(r.layers, span, files, parallax);
}
