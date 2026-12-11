/**
 * Theme packs: a coherent implementation of the component catalogue with its tokens, base CSS, fonts and AI
 * guidance. A pack is authored in TypeScript (see `createPack` in ./dsl), built into static release files
 * (a `pack.json` manifest beside its font and preview files), and loaded from those files by the app. Loading
 * a pack only reads data: nothing in a release is ever run.
 */
import type { ComponentDefinition, TokenDef } from '@shared/types';
import type { ContrastPair } from '@shared/contrast';
import type { PackMedia, ThemeContent } from './content';

/**
 * Worked examples for the assistant, one per component family (ai-profile). A unit test runs every
 * example through the real component contract and value normalizers, so a catalogue change cannot leave one stale.
 */
export interface AiExample {
  id: string;
  componentId: string;
  /** Words in a request that make this example relevant. */
  keywords: string[];
  description: string;
  variant?: string;
  /** Options by axis, such as tone and layout together. */
  variants?: Record<string, string>;
  props: Record<string, unknown>;
}

export type FontCategory = 'sans-serif' | 'serif' | 'monospace' | 'display' | 'handwriting';

/** One web font file and the @font-face descriptors it is served with. */
export interface PackFontFace {
  /** The file inside the pack's release, such as `fonts/inter-latin-wght-normal.woff2`. */
  file: string;
  /** A weight or a variable weight range, such as `400` or `100 900`. */
  weight: string;
  style: 'normal' | 'italic';
  /** The characters this file covers, so a browser only downloads the files a page needs. */
  unicodeRange?: string;
  format: 'woff2' | 'woff2-variations';
}

/** A font family a pack ships, so a site can use it without installing anything. */
export interface PackFont {
  /** The CSS family name the faces declare, such as `Inter Variable`. */
  family: string;
  /** The name a person would use, such as `Inter`. */
  name: string;
  category: FontCategory;
  /** A complete font stack, for font tokens. */
  stack: string;
  /** SPDX identifier of the font's licence, which must allow redistribution in exported sites. */
  license: string;
  /** The licence text and copyright notice that travel with the font files. */
  notice: string;
  faces: PackFontFace[];
}

/** Insert thumbnails for one component: the default look, and one per variant option. */
export interface ComponentPreviews {
  /** The file inside the release, such as `previews/hero.split.webp`. */
  default: string;
  /** Axis ID → option ID → file, each drawn with the other axes at their defaults. */
  variants?: Record<string, Record<string, string>>;
  /**
   * Style variation ID → the same thumbnails drawn in that variation's colours and type, only of the looks a site
   * kit's pages show in New project (catalogue/kit-sheets.ts), so a kit chosen with a variation shows it throughout.
   */
  variations?: Record<string, { default?: string; variants?: Record<string, Record<string, string>> }>;
}

/** Every file a component's thumbnails name, its style variations' included. */
export function previewFiles(p: ComponentPreviews): string[] {
  const of = (x: { default?: string; variants?: ComponentPreviews['variants'] }) => [
    ...(x.default ? [x.default] : []),
    ...Object.values(x.variants ?? {}).flatMap((o) => Object.values(o))
  ];
  return [...of(p), ...Object.values(p.variations ?? {}).flatMap(of)];
}

/** A pack as the app uses it: what a release's `pack.json` holds, plus where it was loaded from. */
export interface ThemePack extends ThemeContent {
  id: string;
  name: string;
  version: string;
  /** SPDX identifier of the components' licence. */
  license: string;
  description: string;
  /** Words describing the theme's look, mood and focus for search. */
  tags?: string[];
  tokens: TokenDef[];
  /** The colour tokens the theme sets against each other, so Site styles can say when a pair stops being readable. */
  contrastPairs?: ContrastPair[];
  baseCss: string;
  /** Fonts served from the pack's own files through generated @font-face rules. */
  fonts: PackFont[];
  components: ComponentDefinition[];
  aiProfile: { guidance: string[]; examples?: AiExample[] };
  /** Compatibility fixtures are only offered in development builds. */
  devOnly?: boolean;
  /** Insert thumbnails by component ID, made when the pack was built. */
  previews?: Record<string, ComponentPreviews>;
  /** SHA-256 of the release's `pack.json`, which lists the hash of every other file in it. */
  digest?: string;
  /**
   * Packs shipped with the app, a theme author's development build named at launch (#3781, main/packs/dev-packs.ts),
   * trusted as the app's own for that launch, or installed by the person under `userData/packs`.
   */
  source?: 'bundled' | 'dev' | 'user';
  /**
   * How an installed pack (`user`) got here (#4989): downloaded from the theme catalogue, or installed from a `.sopack`
   * file a person chose. The installer records it beside the release's files, and the loader reads it back; a release
   * never says it of itself.
   */
  installOrigin?: 'catalog' | 'file';
  /**
   * A release whose `pack.sig` checks against the app's publisher keys: SiteOrigin signed it. An installed one's own
   * Svelte code is trusted as the app's own is (an unsigned installed pack brings data only). A committed one (#5459) is
   * the very release the catalogue publishes, so a project made with it is pinned to it as to the catalogue's copy.
   */
  signed?: boolean;
  /**
   * Its components checked to render the same without JavaScript (#1754, #4980), by component ID: each one's check and
   * the SHA-256 of its code as the release ships it and without the editor's markers. Written into `pack.json` when the
   * release is built (scripts/packs/locked-releases.ts staticHtmlRecord), so the release's signature covers it. The
   * generator honours it only from a release whose word it takes (attestsStaticHtml).
   */
  staticHtml?: Record<string, StaticHtmlRow>;
  /**
   * SiteOrigin's own release (#4981): one installed with a valid SiteOrigin release signature (`signed`), or one of the
   * releases committed to this repository that a checkout loads (`bundled`). Its code is what an unsigned release may
   * reuse unchanged, and its sample pictures carry BUNDLED_SAMPLE_LICENSE. A development release is not, and an
   * unsigned release that reuses first-party code is not either.
   */
  firstParty?: boolean;
}

/**
 * Whether the generator takes a loaded release's plain-HTML checks (ThemePack.staticHtml) as true: a release SiteOrigin
 * signed, or one the app ships (committed in this repository, loaded from a checkout or its packaged copy). Any other
 * release that claims checks has its pages rendered as ever, with their scripts.
 */
export const attestsStaticHtml = (pack: Pick<ThemePack, 'source' | 'signed'>): boolean => pack.source === 'bundled' || pack.signed === true;

/** Everything a pack is made from except its components and built files. */
export type PackMeta = Omit<
  ThemePack,
  'components' | 'previews' | 'digest' | 'source' | 'installOrigin' | 'signed' | 'firstParty' | 'fonts' | 'media' | 'staticHtml'
> & {
  fonts: PackFontSource[];
  media?: PackMediaSource[];
};

/** A sample picture as a pack author declares it: a JPEG, PNG or WebP file, made into the release's WebP when built. */
export interface PackMediaSource extends Omit<PackMedia, 'file' | 'width' | 'height'> {
  /** Absolute path of the source file. */
  src: string;
}

/**
 * A font as a pack author declares it: the faces come from a stylesheet of @font-face rules whose `src` names
 * local .woff2 files (a Fontsource package's `index.css`, for example), and from a second stylesheet of its italic
 * faces when the family has them (`wght-italic.css`), read when the pack is built.
 */
export interface PackFontSource extends Omit<PackFont, 'faces' | 'notice'> {
  /** Module path of the stylesheet of upright faces, such as `@fontsource-variable/inter/index.css`. */
  css: string;
  /** Module path of the stylesheet of italic faces beside it, such as `@fontsource-variable/inter/wght-italic.css`, when the family has an italic. */
  italicCss?: string;
  /** Module path of the licence file shipped beside it. */
  noticeFile: string;
  /** The script subsets to ship (`latin`, `latin-ext`, ...), by the name in each file (`inter-latin-wght-normal.woff2`); all of them when absent. */
  subsets?: string[];
}

/** An authored pack, ready to be built into release files. */
export interface AuthoredPack extends PackMeta {
  components: ComponentDefinition[];
}

/** A pack committed to this repository for a checkout to load, as BUNDLED_PACKS declares it. */
export interface BundledPack {
  id: string;
  /** A development fixture: committed in `resources/packs-dev/`, loaded only from a checkout, never packaged. */
  devOnly: boolean;
}

/**
 * The packs committed to this repository, declared once: adding a bundled theme starts here (CONTRIBUTING.md, "Theme
 * releases"). A checkout loads them (development, the unit tests, e2e). None is packaged: no theme ships with the app
 * (#5017), and people download the shipped ones from the theme catalogue. Their releases are built from
 * siteorigin/builder-themes, whose `BUNDLED_THEMES` must name exactly these, and committed under `resources/` with
 * `resources/packs.lock.json` (scripts/packs/locked-releases.ts). Only a release SiteOrigin signed can be installed
 * with one of these IDs.
 *
 * Listed in the order the app loads them: Foundation first, since the first that is not a development fixture is the
 * default theme, and the development fixtures last, since their folder loads after the shipped one's.
 */
export const BUNDLED_PACKS: readonly BundledPack[] = [
  { id: 'foundation', devOnly: false },
  { id: 'foundation-alt', devOnly: true }
];

/** The IDs of BUNDLED_PACKS, in their order. */
export const BUNDLED_PACK_IDS: readonly string[] = BUNDLED_PACKS.map((p) => p.id);

/**
 * How a bundled theme's component was checked to render the same without scripts (#1754, #3810): `static` passes
 * wherever it is placed, so it is declared only for code that needs no script whatever values and variants it is given; `header` is a site header passed by placement (it shows no notice as it sticks), whose phone
 * menu a page served as plain HTML closes with HEADER_MENU_SCRIPT; `ticker` is a logo strip passed only while it wraps.
 * `header` and `ticker` name Foundation's header and Logo strip contracts (src/generator/static-pages.ts).
 */
export type StaticHtmlCheck = 'static' | 'header' | 'ticker';
/** Every StaticHtmlCheck, as a release may record them. */
export const STATIC_HTML_CHECK_KINDS: readonly [StaticHtmlCheck, ...StaticHtmlCheck[]] = ['static', 'header', 'ticker'];

/**
 * A checked component as its release's `pack.json` records it (ThemePack.staticHtml): its check and the SHA-256 of its
 * source as the release ships it and as both exports ship it, without the editor's markers. Building the release
 * writes it; nothing else does.
 */
export interface StaticHtmlRow {
  check: StaticHtmlCheck;
  shipped: string;
  unmarked: string;
}

/** The release format this version of the app reads. */
export const PACK_FORMAT = 2;
export const PACK_MANIFEST = 'pack.json';

/** A release's manifest: the pack's data and the size and hash of every file it ships. */
export interface PackManifest extends Omit<ThemePack, 'digest' | 'source' | 'installOrigin' | 'signed' | 'firstParty'> {
  format: number;
  /** The document schema the component definitions are written in. */
  schemaVersion: number;
  files: Record<string, { size: number; sha256: string }>;
}

/** Pack IDs and component IDs are short, lower-case and safe in file and CSS names. */
export const PACK_ID_RE = /^[a-z][a-z0-9-]{0,39}$/;
/** A canonical semver release (no leading zeros or empty parts), so two spellings never name one release. */
export const PACK_VERSION_RE =
  /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*)?$/;

/**
 * Semver precedence of two pack versions (PACK_VERSION_RE): negative when `a` is older than `b`, 0 when they rank
 * the same, positive when it is newer. A prerelease ranks below its release.
 */
export function comparePackVersions(a: string, b: string): number {
  // Canonical numbers (no leading zeros) rank by length, then digit by digit: exact past 2^53, never NaN.
  const num = (p: string, q: string) => (p.length !== q.length ? p.length - q.length : p < q ? -1 : p > q ? 1 : 0);
  const split = (v: string) => {
    const dash = v.indexOf('-');
    return { core: (dash < 0 ? v : v.slice(0, dash)).split('.'), pre: dash < 0 ? [] : v.slice(dash + 1).split('.') };
  };
  const x = split(a);
  const y = split(b);
  for (let i = 0; i < 3; i++) {
    const order = num(x.core[i] ?? '0', y.core[i] ?? '0');
    if (order) return order;
  }
  if (!x.pre.length || !y.pre.length) return y.pre.length - x.pre.length;
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
    const p = x.pre[i];
    const q = y.pre[i];
    if (p === undefined || q === undefined) return p === undefined ? -1 : 1;
    if (p === q) continue;
    const pn = /^\d+$/.test(p);
    const qn = /^\d+$/.test(q);
    if (pn && qn) return num(p, q);
    if (pn !== qn) return pn ? -1 : 1;
    return p < q ? -1 : 1;
  }
  return 0;
}
/** A file in a release: one folder deep, lower-case, no dots or slashes that could leave the pack. */
export const PACK_FILE_RE = /^(fonts|previews|media|covers)\/[a-z0-9][a-z0-9._-]{0,119}\.(woff2|webp)$/;

/**
 * The tokens every theme defines (the theme contract): a component from any installed theme reads these, so it
 * renders in the site's look on a site made with another theme. A theme may define more; a component that reads one
 * of those gives a fallback (`var(--so-x, …)`), so it still renders where the site's theme lacks it.
 */
export const CORE_TOKEN_IDS: readonly string[] = [
  'color.background',
  'color.surface',
  'color.surface-alt',
  'color.text',
  'color.muted',
  'color.brand',
  'color.brand-strong',
  'color.on-brand',
  'color.accent',
  'color.inverse',
  'color.on-inverse',
  'color.border',
  'color.focus',
  'color.error',
  'color.error-on-inverse',
  'font.body',
  'font.display',
  'text.display',
  'text.h1',
  'text.h2',
  'text.h3',
  'text.lead',
  'text.body',
  'text.small',
  'text.eyebrow',
  'text.stat',
  'text.button',
  'space.2xs',
  'space.xs',
  'space.sm',
  'space.md',
  'space.lg',
  'space.xl',
  'space.2xl',
  'space.3xl',
  'space.section',
  'container.reading',
  'container.content',
  'container.gutter',
  'grid.columns',
  'grid.gutter',
  'radius.sm',
  'radius.md',
  'radius.lg',
  'radius.pill',
  'radius.button',
  'border.default',
  'border.strong',
  'shadow.sm',
  'shadow.md',
  'shadow.lg'
];

/**
 * The file a preview is written to, inside the release. One drawn in a style variation starts with the variation's ID
 * and an underscore, which no component ID holds, so it never shares a name with one of the theme's own.
 */
export function previewFile(componentId: string, axis?: string, option?: string, variation?: string): string {
  return `previews/${variation ? `${variation}_` : ''}${componentId}${axis ? `--${axis}-${option}` : ''}.webp`;
}
