/**
 * The editor's isolated component preview: one component definition shown on its own by the preview server, with
 * variants and property values the caller chooses, whether or not any page places it. Everything it needs is written
 * under the editor's dev cache and served from there by the dev server alone; the project's source, its exports and
 * its production build never contain any of it. No imports, so the preview server's plugin can read it too.
 */

/** What to show: exactly one of `definitionId` and `componentId`. */
export interface ComponentPreviewSpec {
  /** A component definition of the project, by its ID. */
  definitionId?: string;
  /** Or a component of the site's theme catalogue, by its catalogue ID: the project's copy, when it has one. */
  componentId?: string;
  /** The option to show on each variant axis, by axis ID; an axis left out shows its default. */
  variants?: Record<string, string>;
  /** Sample property values, by property name, in place of the definition's defaults. */
  props?: Record<string, unknown>;
  /**
   * Or a placement of the definition whose own content to show, as it is saved (Component Studio's view of a real
   * page's edge case): with `definitionId` only, never with `props`. A placement gone since shows the starting content.
   */
  placement?: PreviewPlacement;
  /** Show the preview's page right to left, whatever way the site's text runs. */
  dir?: 'rtl';
  /**
   * The value each named UI state variable starts at, in place of the one the design declares (a hidden tab chosen, a
   * drawer open), by state name: a dialog or drawer open in it shows in place while editing.
   */
  states?: Record<string, boolean | string | number>;
  /**
   * What a page gives the component around it (#4533), for Component Studio opened from a placement there: shown on
   * that surface, in that type and with those custom properties, rather than on the site's own. Checked and trimmed by
   * previewSurround wherever it is read, never refused with the rest of the request.
   */
  surround?: PreviewSurround;
}

/**
 * A placement's surroundings as its page computes them (#4533). `vars` and `text` are what the element around it hands
 * down (every custom property it holds, and the inherited properties of its type and colour), set on the preview's
 * `main`; `surface` is the background seen behind it, set on the preview's body. Plain CSS text, each value only ever
 * given to the preview page's CSSOM (style.setProperty), never written into a stylesheet or markup.
 */
export interface PreviewSurround {
  vars?: Record<string, string>;
  text?: Record<string, string>;
  surface?: Record<string, string>;
}

/** The inherited properties of type and colour a placement's surroundings carry. */
export const SURROUND_TEXT: readonly string[] = [
  'color',
  'color-scheme',
  'font-family',
  'font-feature-settings',
  'font-size',
  'font-stretch',
  'font-style',
  'font-variant',
  'font-variation-settings',
  'font-weight',
  'letter-spacing',
  'line-height',
  'text-align',
  'text-transform',
  'word-spacing'
];
/** The background a placement's surroundings carry: its colour as seen (opaque), and the nearest picture or gradient. */
export const SURROUND_SURFACE: readonly string[] = [
  'background-color',
  'background-image',
  'background-position',
  'background-repeat',
  'background-size'
];
/** The most custom properties surroundings carry, and the most text they hold in all (property names and values). */
export const SURROUND_MAX_VARS = 400;
export const SURROUND_MAX_CHARS = 64_000;
/** The longest one value can be: a gradient, a font stack or an inline picture's address, never a document. */
const SURROUND_MAX_VALUE = 8000;
/** A custom property's name: any characters but ASCII spaces and controls (CSS allows non-ASCII ones), not too long. */
const CUSTOM_PROPERTY = /^--[^\u0000-\u0020\u007f]{1,120}$/u;

/**
 * Surroundings as the preview takes them, from whatever claims to be some: each custom property with a plain name,
 * each property of type and background the preview sets, each value text without control characters, in order until
 * SURROUND_MAX_CHARS; the rest are left out. Undefined when nothing is left.
 */
export function previewSurround(v: unknown): PreviewSurround | undefined {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined;
  let budget = SURROUND_MAX_CHARS;
  const take = (group: unknown, fits: (name: string) => boolean, max = Infinity): Record<string, string> | undefined => {
    if (!group || typeof group !== 'object' || Array.isArray(group)) return undefined;
    const out: Record<string, string> = {};
    let n = 0;
    for (const [name, value] of Object.entries(group)) {
      if (n >= max) break;
      if (!fits(name) || typeof value !== 'string' || value.length > SURROUND_MAX_VALUE || /[\u0000-\u001f\u007f]/.test(value)) continue;
      const size = name.length + value.length;
      if (size > budget) continue;
      budget -= size;
      out[name] = value;
      n++;
    }
    return n ? out : undefined;
  };
  const { vars, text, surface } = v as Record<string, unknown>;
  // The surface and type first: a long list of custom properties never crowds them out.
  const s = take(surface, (name) => SURROUND_SURFACE.includes(name));
  const t = take(text, (name) => SURROUND_TEXT.includes(name));
  const c = take(vars, (name) => CUSTOM_PROPERTY.test(name), SURROUND_MAX_VARS);
  if (!s && !t && !c) return undefined;
  return { ...(c ? { vars: c } : {}), ...(t ? { text: t } : {}), ...(s ? { surface: s } : {}) };
}

/** The file beside a preview's module that holds its surroundings, when it has some, inside its key's folder. */
export const PREVIEW_SURROUND = 'surround.json';

/** A placement, by the tree it is in (a page, the shared header or footer, a design, a layout) and its node there. */
export interface PreviewPlacement {
  owner: { kind: PreviewOwnerKind; id: string };
  nodeId: string;
}
/** The kinds of tree a placement can be in (the project's OwnerKind, repeated here so this module imports nothing). */
export type PreviewOwnerKind = 'page' | 'shell' | 'component' | 'template' | 'archive';
export const PREVIEW_OWNER_KINDS: readonly PreviewOwnerKind[] = ['page', 'shell', 'component', 'template', 'archive'];

/** Where the preview server shows a prepared preview: this, then its key, then "/". A page's address never starts with "_". */
export const COMPONENT_PREVIEW_ROUTE = '/__siteorigin/component/';

/** The ID of the one instance a preview shows. */
export const PREVIEW_NODE_ID = 'preview';

/** The identity context of a preview's markup (`data-so-ctx`), told apart from a page's ("page:…") and the shell's. */
export const previewCtx = (definitionId: string) => `preview:${definitionId}`;

/** The folder in the dev cache (.siteorigin/cache/dev) that holds each prepared preview's files, a folder per key. */
export const ISOLATED_DIR = 'isolated';

/**
 * The preview's own module, inside its key's folder. Its folder mirrors the project's (src/lib/siteorigin/…), so
 * the generated files it imports keep their relative imports.
 */
export const PREVIEW_MODULE = 'src/lib/siteorigin/preview/Preview.svelte';

/** What the preview's page needs to know of the site (its language), inside its key's folder. */
export const PREVIEW_META = 'preview.json';

/** The project stylesheets every preview loads from the project itself, as the site's layout does. */
export const PREVIEW_PROJECT_STYLES = ['src/lib/siteorigin/styles/tokens.css', 'src/lib/siteorigin/styles/theme.css'];
/** The component stylesheet, from the preview's own folder: it also has the rules of a catalogue component the project does not have. */
export const PREVIEW_COMPONENT_STYLES = 'src/lib/siteorigin/styles/components.css';
/** The site's Custom CSS (SiteDoc.globalCss), from the project itself, loaded after every other stylesheet as the site's layout does. */
export const PREVIEW_SITE_STYLES = 'src/lib/siteorigin/styles/global.css';

/**
 * The page styles (each placement's and page node's own rules), from the preview's own folder, after the component
 * styles as the site's layout loads them: only the view of a saved version's page (#4062) has a copy of them.
 */
export const PREVIEW_PAGE_STYLES = 'src/lib/siteorigin/styles/site.css';
/** Every stylesheet the view of a saved version's page carries of its own (#4062), in the order the site's layout loads them. */
export const SAVED_PAGE_STYLES: readonly string[] = [
  ...PREVIEW_PROJECT_STYLES,
  PREVIEW_COMPONENT_STYLES,
  PREVIEW_PAGE_STYLES,
  PREVIEW_SITE_STYLES
];

/**
 * The folder, inside a preview's own, that holds the saved bytes of the media a saved version's page shows (#4062), by
 * their project paths: the preview server answers the page's requests for those files from here, so an image deleted
 * or replaced since shows as it was saved.
 */
export const PREVIEW_MEDIA_DIR = 'media';

/** A preview's key: made by the editor, letters and digits only, so it is always one safe path segment. */
export const PREVIEW_KEY = /^[a-z0-9]{16,64}$/;

/** The key in a request for a preview's page, or null for any other address. */
export function previewKeyOf(url: string | undefined): string | null {
  if (!url) return null;
  const path = url.split(/[?#]/)[0];
  if (!path.startsWith(COMPONENT_PREVIEW_ROUTE)) return null;
  const rest = path.slice(COMPONENT_PREVIEW_ROUTE.length);
  const key = rest.endsWith('/') ? rest.slice(0, -1) : rest;
  return PREVIEW_KEY.test(key) ? key : null;
}

/** A preview prepared by the editor for the preview server running now. */
export type PreparedComponentPreview = { ok: true; key: string; path: string; definitionId: string } | { ok: false; message: string };

/** One request to a component preview frame: show `spec` at `width` CSS pixels wide. */
export interface ComponentPreviewStep {
  spec: ComponentPreviewSpec;
  width: number;
  /** Which of a request's frames shows it (0 to 3), so several can be open at once. Default 0. */
  frame?: number;
}

/** How a batch of component previews is measured, when not as Insert's thumbnails are (see the AI's inspect_component). */
export interface ComponentPreviewMeasure {
  /** Also run the readability checks a page gets: contrast, overlaps, clipped text and tap targets. */
  readability?: boolean;
  /** Also report the space between stacked elements, to compare a preview with content left empty against it shown. */
  gaps?: boolean;
  /** Start no step after this many milliseconds: the results end with the last step started. */
  budgetMs?: number;
  /**
   * On a site with a dark palette, the palette to show the components in; omitted, the one the canvas previews. Each
   * report says which it was measured in (`scheme`).
   */
  scheme?: 'light' | 'dark';
}

/** What a component preview frame reports once it has shown a request, or why it could not. */
export interface ComponentPreviewResult {
  state: 'ready' | 'error';
  error?: string;
  /** The definition shown: for a catalogue component, the ID it has in the project or would be given there. */
  definitionId?: string;
  width: number;
  /** The component's box on the preview page in CSS pixels, or null when it renders nothing that takes up room. */
  bounds?: { x: number; y: number; width: number; height: number } | null;
  /** The text it shows, as a reader would read it (at most about 1000 characters). */
  text?: string;
  /** The bridge's inspection of the preview page: viewport and document size, layout and image findings, errors. */
  report?: unknown;
}
