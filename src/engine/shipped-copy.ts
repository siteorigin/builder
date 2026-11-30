/**
 * The copy and pictures of the sections Foundation ships (#1344), which a live session's Copy Editor may change. The
 * sections are code, so nothing in a design shows what their properties do; the release marks none `copyEditable`
 * either. Builder vouches for its own release instead: these are the top-level properties each section's markup shows
 * only as the words of a text element, or as an `SoImage` picture or `SoRichText` text, and otherwise only tests
 * whether they are set. Never a button or link label, a heading level, an accessible name, a list's rows, or a
 * setting. tests/unit/shipped-copy.test.ts reads each committed release's Svelte source to hold the list to that.
 *
 * It grants nothing to a definition that is not exactly the bundled one (shippedAsIs): a copy made unique, one from an
 * installed pack, or one changed from what the app ships, decides in its own code what it does with its properties.
 */
import type { ComponentDefinition, ProjectState } from '@shared/types';
import { definitionHash } from '@shared/migrations';
import { findTheme } from '@catalogue/index';

/** The packs these grants are for: Foundation, and its development fixture, which ships the same sections. */
const PACKS = ['foundation', 'foundation-alt'];

const INTRO = ['eyebrow', 'heading', 'lead'] as const;

/** By component ID, the properties each section shows as copy. The footer is the shared one's. */
export const SHIPPED_COPY: Readonly<Record<string, readonly string[]>> = {
  'hero.centered': [...INTRO, 'note'],
  'hero.split': [...INTRO, 'image'],
  'hero.screenshot': [...INTRO, 'frameTitle', 'caption', 'image'],
  'intro.page': INTRO,
  'content.article': ['eyebrow'],
  'logos.strip': ['heading'],
  'features.grid': INTRO,
  'features.bento': INTRO,
  'features.alternating': INTRO,
  'content.media': ['eyebrow', 'heading', 'body', 'image'],
  'content.text': ['eyebrow', 'heading', 'body'],
  // Their headings also name the tabs and the slides for screen readers.
  'tabs.showcase': ['eyebrow', 'lead'],
  'media.carousel': ['eyebrow', 'lead'],
  'content.steps-media': INTRO,
  'content.steps': INTRO,
  'stats.row': [...INTRO, 'note'],
  'testimonials.grid': INTRO,
  'team.grid': INTRO,
  'pricing.plans': INTRO,
  'pricing.toggle': INTRO,
  'pricing.compare': [...INTRO, 'note'],
  'faq.list': INTRO,
  'content.pages': INTRO,
  'content.news': INTRO,
  'blog.featured': INTRO,
  'blog.grid': INTRO,
  'blog.list': INTRO,
  'media.gallery': INTRO,
  'media.video': INTRO,
  // A recording's title also names its player, so only who made it is plain copy (#1945).
  'media.audio': [...INTRO, 'artist'],
  'media.map': INTRO,
  'media.embed': INTRO,
  'cta.banner': INTRO,
  'contact.details': INTRO,
  // Their headings name the form and the search for screen readers (`aria-labelledby`).
  'contact.form': ['eyebrow', 'lead'],
  'site.search': ['eyebrow', 'lead'],
  'block.feature': ['title', 'badge', 'description', 'image'],
  'block.stat': ['value', 'unit', 'label', 'footnote'],
  'block.testimonial': ['quote', 'name', 'role', 'initials', 'disclosure', 'portrait'],
  'block.callout': ['eyebrow', 'heading', 'text'],
  'block.video': ['caption'],
  'block.audio': ['artist'],
  'block.map': ['caption'],
  'block.embed': ['caption'],
  'block.download': ['heading'],
  'block.facts': ['heading'],
  // The shared footer's own words (#2340); the header shows none as plain copy.
  'shell.footer': ['siteName', 'tagline', 'copyright', 'contactHeading']
};

/** The bundled definition `def` claims to be, when it is one of these packs' code. */
function bundled(def: ComponentDefinition): ComponentDefinition | undefined {
  const pack = def.provenance?.pack;
  if (def.kind !== 'code' || def.owner !== 'theme' || !pack || !PACKS.includes(pack)) return undefined;
  const theme = findTheme(pack);
  if (theme?.source !== 'bundled') return undefined;
  return theme.components.find((c) => c.id === def.id && c.componentId === def.componentId);
}

const shippedJson = new WeakMap<ComponentDefinition, string>();

/**
 * Whether `def` is exactly a definition the app bundles in one of these packs, as installing it copies it into a
 * project: its code, properties and everything else. Its provenance alone is only what the project says of it.
 */
export function shippedAsIs(def: ComponentDefinition): boolean {
  const shipped = bundled(def);
  if (!shipped) return false;
  if (shipped === def) return true;
  let json = shippedJson.get(shipped);
  if (json === undefined) shippedJson.set(shipped, (json = JSON.stringify(shipped)));
  return JSON.stringify(def) === json;
}

const bundledHash = new WeakMap<ComponentDefinition, string>();
const hashOfBundled = (shipped: ComponentDefinition): string => {
  let hash = bundledHash.get(shipped);
  if (hash === undefined) bundledHash.set(shipped, (hash = definitionHash(shipped)));
  return hash;
};

/**
 * By ID, the hash of each of the project's definitions that is exactly the bundled one (shippedAsIs), for a live
 * session's guests (#2184): they are sent definitions without their code, so cannot tell a shipped Section from one the
 * host changed. The hash is of the whole definition, code and all, as the app bundles it.
 */
export function shippedHashes(state: Pick<ProjectState, 'components'>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [id, def] of Object.entries(state.components)) {
    const shipped = shippedAsIs(def) ? bundled(def) : undefined;
    if (shipped) out[id] = hashOfBundled(shipped);
  }
  return out;
}

/**
 * The definitions a guest was sent without their code (shared/live/snapshot.ts), with this app's own bundled
 * definition in place of each the host vouches for as exactly that one (shippedHashes): only when this app bundles
 * one whose whole hash is the host's, so a host on another release, or one whose copy differs, gains nothing. The same
 * object when none is put back.
 */
export function withShippedCode(components: Readonly<Record<string, ComponentDefinition>>, hashes: Readonly<Record<string, string>> | undefined): Readonly<Record<string, ComponentDefinition>> {
  let out: Record<string, ComponentDefinition> | null = null;
  for (const [id, hash] of Object.entries(hashes ?? {})) {
    const sent = Object.hasOwn(components, id) ? components[id] : undefined;
    const shipped = sent ? bundled(sent) : undefined;
    if (!shipped || shipped.id !== id || typeof hash !== 'string' || hashOfBundled(shipped) !== hash) continue;
    (out ??= { ...components })[id] = shipped;
  }
  return out ?? components;
}

/**
 * An editor marker attribute in a code component's markup (shared/code-markers.ts), with the space before it, as the
 * exports take it out (withoutCodeMarkers, src/main/codecheck.ts). Read only from a bundled definition's own code, whose
 * markers and hook are all written this way: tests/unit/shipped-copy.test.ts holds every one to what the exports leave.
 */
const MARKER_ATTRIBUTE = /\s*\bdata-so-(?:part|text)\s*=\s*(?:"[^"]*"|'[^']*'|\{[^{}]*\})/gi;
/** The text hook's line in a bundled definition's $props(), which goes with the markers that called it. */
const TEXT_HOOK_LINE = /^[\t ]*so_text,\r?\n/m;
/** A bundled definition's code as the exports leave it. */
export const unmarkedSource = (source: string): string => source.replace(MARKER_ATTRIBUTE, '').replace(TEXT_HOOK_LINE, '');
const shippedUnmarked = new WeakMap<ComponentDefinition, string>();

/**
 * Whether `def` renders exactly as a definition the app bundles: it is that definition (shippedAsIs), or that
 * definition with the editor's markers and text hook taken out of its code and nothing else changed, as a publication carries it
 * (src/main/publication.ts), which shows visitors the same. For reading what a section shows visitors; what the editor
 * may do with one still needs shippedAsIs.
 */
export function rendersAsShipped(def: ComponentDefinition): boolean {
  if (shippedAsIs(def)) return true;
  const shipped = bundled(def);
  if (!shipped || typeof shipped.source !== 'string') return false;
  let json = shippedUnmarked.get(shipped);
  if (json === undefined) shippedUnmarked.set(shipped, (json = JSON.stringify({ ...shipped, source: unmarkedSource(shipped.source) })));
  return JSON.stringify(def) === json;
}

/**
 * By component ID, the slots each layout Foundation ships shows once: its markup renders the slot's snippet in one
 * place, inside plain elements, and nowhere else. tests/unit/shipped-copy.test.ts reads each release's Svelte source
 * to hold the list to that. What goes in one shows once wherever the layout does, so the canvas offers to add to it,
 * an empty picture in it takes a drop, and a copy editor may change its words (#1781).
 */
export const SHIPPED_ONCE_SLOTS: Readonly<Record<string, readonly string[]>> = {
  'layout.section': ['content'],
  'layout.split': ['primary', 'secondary']
};
const NONE: readonly string[] = [];

/** The slots `def` shows once (SHIPPED_ONCE_SLOTS), when it is exactly the bundled layout (shippedAsIs); none otherwise. */
export function shippedOnceSlots(def: ComponentDefinition): readonly string[] {
  const listed = Object.hasOwn(SHIPPED_ONCE_SLOTS, def.componentId) ? SHIPPED_ONCE_SLOTS[def.componentId] : undefined;
  return listed && shippedAsIs(def) ? listed : NONE;
}

/** Whether Builder vouches for `prop` of `def` as copy; the definition must still be checked to be as shipped. */
export function shippedCopyListed(def: ComponentDefinition, prop: string): boolean {
  const props = Object.hasOwn(SHIPPED_COPY, def.componentId) ? SHIPPED_COPY[def.componentId] : undefined;
  return !!props?.includes(prop);
}
