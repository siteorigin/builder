/**
 * The files of an isolated component preview (see @shared/component-preview): one component definition, from the
 * project or the theme catalogue, rendered on its own with chosen variants and sample property values. Editor-only:
 * the files are written to the dev cache and generateProject never makes any of them.
 */
import type { ComponentDefinition, InstanceNode, ListItem, ProjectState, UiStateSchema } from '@shared/types';
import { isBinding } from '@shared/types';
import {
  PREVIEW_COMPONENT_STYLES,
  PREVIEW_META,
  PREVIEW_MODULE,
  PREVIEW_NODE_ID,
  PREVIEW_PROJECT_STYLES,
  PREVIEW_SITE_STYLES,
  PREVIEW_SURROUND,
  SAVED_PAGE_STYLES,
  previewCtx,
  previewSurround,
  type ComponentPreviewSpec
} from '@shared/component-preview';
import { axesOf } from '@shared/variants';
import { hasConditionalDefaults } from '@shared/prop-rules';
import { collectionDirection, collectionLanguage, pageDirection, pageLanguage, siteDirection, siteLanguage } from '@shared/languages';
import { siteEntries } from '@shared/collections';
import { catalogueComponent, siteTheme } from '@catalogue/index';
import { NEWSLETTER_RUNTIME_FILE, namesFormFields } from '@shared/form-contract';
import { defaultProps, installComponent } from '@engine/install';
import { isFrozenThrough } from '@shared/frozen';
import { declaredState, stateValueFits } from '@engine/schema';
import { normalizeProp } from '@engine/values';
import { placementContent } from '@engine/tree';
import { formDefaults, settleFormKeys } from '@engine/form-keys';
import {
  RUNTIME_DIR,
  STYLES_DIR,
  FONTS_DIR,
  entryFile,
  generateEntry,
  generateIsolatedInstance,
  generatePage,
  generateSavedPageView,
  libraryFiles,
  pageFile,
  type FileMap,
  type FileMaker,
  type LibraryFile
} from './index';
import { defFile } from '@shared/component-paths';
import { inGenerationRun } from './structured-data';
import { iconsJs } from './runtime-files';
import { newsletterJs } from './newsletter';

export { PREVIEW_NODE_ID, previewCtx };

/**
 * The design's starting values, its lists' items under their own IDs (see generateComponentPreview). An item a
 * hand-edited document left without an ID, or with one another item has, gets one of the preview's own, the same in
 * every preview of it, so each still renders as its own item.
 */
function startingProps(def: ComponentDefinition): Record<string, unknown> {
  // A setting whose default follows the variant shown or another setting (#4531) is left to it.
  const props = Object.fromEntries(Object.entries(defaultProps(def)).filter(([k]) => !hasConditionalDefaults(def.properties[k])));
  return settleRows(def, props);
}

/** `props` with each list's rows given IDs of their own where they lack one (or share one), as startingProps says. */
function settleRows(def: ComponentDefinition, props: Record<string, unknown>): Record<string, unknown> {
  for (const [name, schema] of Object.entries(def.properties)) {
    if (schema.type !== 'list' || !Array.isArray(props[name])) continue;
    const rows = (props[name] as unknown[]).map((it) => (it && typeof it === 'object' ? it : {}) as ListItem);
    // Every ID a row really has is its own (the first of two that share one); the rest take ones nobody has.
    const own = new Set<string>();
    const keeps = rows.map((r) => typeof r.id === 'string' && !!r.id && !own.has(r.id) && !!own.add(r.id));
    const taken = new Set(own);
    props[name] = rows.map((item, i) => {
      if (keeps[i]) return item;
      let n = i;
      while (taken.has(`preview-item-${n}`)) n++;
      const id = `preview-item-${n}`;
      taken.add(id);
      return { ...item, id };
    });
  }
  return props;
}

export type ComponentPreview = { files: FileMap; definitionId: string; name: string } | { error: string };

/** How a preview is made, beyond what it shows. */
export interface ComponentPreviewOptions {
  /**
   * The site's stylesheets (tokens, the theme's base styles and the Custom CSS) made from `state` and kept in the
   * preview's own folder, in place of the project's files as they are now: a picture of an earlier revision shows that
   * revision's brand (#3466). What they load by address (a font's file) still comes from the project.
   */
  ownStyles?: boolean;
}

/** The site's stylesheets a preview made with `ownStyles` keeps in its own folder, each where the project has it. */
export const OWN_STYLE_FILES: readonly string[] = [...PREVIEW_PROJECT_STYLES, PREVIEW_SITE_STYLES];

/**
 * Every file a preview of `spec` needs, by its path inside the preview's folder (which mirrors the project's): the
 * preview module, which places one instance of the component, and a copy of what it imports of the generated library
 * (runtime helpers, component files) with the component styles. The library is the preview's own because the instance
 * can need what the project's lacks: a catalogue component the project does not have, the helpers it brings, an icon
 * only its sample values name. Only the library files the module imports, and what they import in turn, are made:
 * the library's own files import each other by relative paths alone. Code written by hand can import any of them, in
 * any way, so a preview that reaches a code component has the whole library. The site's tokens and base styles come
 * from the project itself (see PREVIEW_PROJECT_STYLES), with the fonts they load. `state` is never changed.
 */
export function generateComponentPreview(
  state: ProjectState,
  spec: ComponentPreviewSpec,
  opts: ComponentPreviewOptions = {}
): ComponentPreview {
  return inGenerationRun(() => componentPreview(state, spec, opts));
}

function componentPreview(state: ProjectState, spec: ComponentPreviewSpec, opts: ComponentPreviewOptions): ComponentPreview {
  const named = [spec.definitionId, spec.componentId].filter((v) => v !== undefined);
  if (named.length !== 1 || typeof named[0] !== 'string')
    return { error: 'Name one component to preview: a component definition ID, or a catalog component ID.' };
  let shown = state;
  let def: ComponentDefinition | undefined;
  if (spec.definitionId !== undefined) {
    def = Object.hasOwn(state.components, spec.definitionId) ? state.components[spec.definitionId] : undefined;
    if (!def) return { error: `The project has no component "${spec.definitionId}".` };
  } else {
    const source = catalogueComponent(state, spec.componentId!);
    if (!source) return { error: `The theme has no component "${spec.componentId}".` };
    // A catalogue component the project does not have yet is shown as adding it would make it: copied, with what it
    // depends on, into a copy of the documents that holds only the new components beside the project's own.
    if (!Object.hasOwn(state.components, source.id)) {
      shown = {
        ...state,
        components: { ...state.components },
        themeLock: { ...state.themeLock, components: { ...state.themeLock.components } }
      };
      installComponent(shown, spec.componentId!);
    }
    def = shown.components[source.id];
  }
  if (def.kind === 'managed' ? !def.tree : !def.source) return { error: `"${def.name}" has nothing to show yet.` };

  const variants: Record<string, string> = {};
  const axes = new Map(axesOf(def));
  for (const [axis, option] of Object.entries(spec.variants ?? {})) {
    const a = axes.get(axis);
    if (!a) return { error: `"${def.name}" has no variant axis "${axis}".` };
    if (typeof option !== 'string' || !Object.hasOwn(a.options, option))
      return { error: `"${def.name}" has no option "${String(option)}" on its ${a.label} variant.` };
    variants[axis] = option;
  }

  // UI state previewed at another value (a hidden tab chosen, a drawer open): the preview's own copy of the design
  // starts there, so the component file it generates shows it. The project's design is never changed.
  const started: Record<string, boolean | string | number> = {};
  for (const [name, value] of Object.entries(spec.states ?? {})) {
    const declared = def.kind === 'managed' ? declaredState(def, name) : undefined;
    if (!declared) return { error: `"${def.name}" has no UI state "${name}".` };
    const fits = stateValueFits(declared, value);
    if (!fits)
      return { error: `"${def.name}" → ${declared.label || name}: ${JSON.stringify(value)?.slice(0, 80)} is not one of its values.` };
    if (value !== declared.initial) started[name] = value;
  }
  if (Object.keys(started).length) {
    const state = { ...def.state } as Record<string, UiStateSchema>;
    for (const [name, value] of Object.entries(started)) state[name] = { ...state[name], initial: value } as UiStateSchema;
    def = { ...def, state };
    shown = { ...shown, components: { ...shown.components, [def.id]: def } };
  }

  // Made as inserting it on a page makes a placement, but with the design's own list items, under their own IDs: the
  // same in every preview of it, so an item picked in Component Studio is still there after the next edit. Then the
  // sample values checked and stored as an edit stores them, and the fields of a new form given keys of their own.
  let pageId: string | undefined;
  const node: InstanceNode = {
    id: PREVIEW_NODE_ID,
    kind: 'instance',
    definitionId: def.id,
    props: startingProps(def),
    ...(Object.keys(variants).length ? { variants } : {})
  };
  if (spec.placement) {
    if (spec.props) return { error: 'Show either a placement’s content or sample values, not both.' };
    if (spec.definitionId === undefined) return { error: 'Only a component of the project’s own has placements to show the content of.' };
    // Its content as it is saved, as its page shows it (a picture whose file is gone included), over the starting
    // values; a placement gone since shows the starting content.
    const own = placementContent(state, def.id, spec.placement);
    if (own) {
      // A hand-edited list (rows without IDs) is settled as the starting content's is, so each row is its own.
      node.props = settleRows(def, { ...node.props, ...structuredClone(own.props) });
      // A list connected to a collection shows the entries it finds, and a breadcrumb its page's trail.
      if (own.listSources) node.listSources = structuredClone(own.listSources);
      // So does a form question that takes its choices from one.
      if (own.choiceSources) node.choiceSources = structuredClone(own.choiceSources);
      pageId = own.pageId;
    }
  }
  for (const [name, value] of Object.entries(spec.props ?? {})) {
    const schema = Object.hasOwn(def.properties, name) ? def.properties[name] : undefined;
    if (!schema) return { error: `"${def.name}" has no property "${name}".` };
    if (isBinding(value)) return { error: `${def.name} → ${schema.label}: a sample value cannot be bound to a property.` };
    try {
      node.props[name] = normalizeProp(schema, value, shown, `${def.name} → ${schema.label}`);
    } catch (e) {
      return { error: (e as Error).message };
    }
  }
  if (Array.isArray(node.props.fields) && spec.props && 'fields' in spec.props && namesFormFields(def))
    node.props.fields = settleFormKeys([], node.props.fields as ListItem[], new Set(), formDefaults(def));

  const module = generateIsolatedInstance(shown, PREVIEW_MODULE, node, previewCtx(def.id), pageId);
  // The preview's icons are the project's and those its sample values name, in place of the library's own.
  const icons = `${RUNTIME_DIR}/icons.js`;
  const library = libraryFiles(shown, { instrument: true, previewOpen: def.id, shopSamples: true }, previewMaker(shown));
  // Tokens, base styles and fonts are the project's own; page styles belong to pages.
  const unused = (path: string) =>
    path === icons || path.startsWith(`${FONTS_DIR}/`) || (path.startsWith(`${STYLES_DIR}/`) && path !== PREVIEW_COMPONENT_STYLES);
  const files = importedLibrary(shown, library, [[PREVIEW_MODULE, module]], [PREVIEW_COMPONENT_STYLES], unused);
  files.set(icons, iconsJs(shown, node.props));
  // A Signup form's sample settings send where they say, as a placement's would.
  const newsletter = `${RUNTIME_DIR}/${NEWSLETTER_RUNTIME_FILE}`;
  if (files.has(newsletter)) files.set(newsletter, newsletterJs(shown, true, undefined, node));
  files.set(PREVIEW_MODULE, module);
  if (opts.ownStyles)
    for (const path of OWN_STYLE_FILES) {
      const css = library.get(path)?.();
      if (typeof css === 'string') files.set(path, rootedUrls(css, path));
    }
  // What the preview's page needs to know of the site: the language its text is in, and the way that text runs.
  files.set(PREVIEW_META, JSON.stringify({ lang: siteLanguage(shown.site), dir: spec.dir ?? siteDirection(shown.site) }));
  // The surroundings of the placement Component Studio was opened from (#4533), which the preview's page sets before
  // the component goes on it: only what previewSurround keeps.
  const surround = previewSurround(spec.surround);
  if (surround) files.set(PREVIEW_SURROUND, JSON.stringify(surround));
  return { files, definitionId: def.id, name: def.name };
}

/**
 * The library files `modules` (each by its path in the preview's folder, and its text) import, and what those import
 * in turn, each as `library` makes it, with the files named in `also`; or, once any of them reaches a code component,
 * whose code can import any of the library in any way, the whole library. Files `unused` says are left out either way.
 */
function importedLibrary(
  state: ProjectState,
  library: Map<string, LibraryFile>,
  modules: Array<[string, string]>,
  also: string[],
  unused: (path: string) => boolean
): FileMap {
  const code = new Set(Object.values(state.components).flatMap((d) => (d.kind === 'code' ? [defFile(d)] : [])));
  const files: FileMap = new Map();
  const add = (specifier: string): boolean => {
    // Generated TypeScript modules, such as the storefront helpers, can be imported without an extension.
    const path = !library.has(specifier) && library.has(`${specifier}.ts`) ? `${specifier}.ts` : specifier;
    if (files.has(path) || unused(path)) return true;
    const make = library.get(path);
    if (!make) return true;
    if (code.has(path)) return false;
    const content = make();
    if (content === null) return true;
    files.set(path, content);
    return relativeImports(path, content).every(add);
  };
  if (![...modules.flatMap(([path, text]) => relativeImports(path, text)), ...also].every(add)) {
    files.clear();
    for (const [path, make] of library) {
      if (unused(path)) continue;
      const content = make();
      if (content !== null) files.set(path, content);
    }
  }
  return files;
}

/**
 * A page of a site other than the one open, as a saved version's view (#4062) or a conversation branch's live preview
 * (#5172) shows it, with the title it has; or why it can't be shown.
 */
export type PagePreview = { files: FileMap; title: string } | { error: string };

/** generatePagePreview for a saved version's view (#4062), which says so of a page the version lacks. */
export function generateSavedPagePreview(state: ProjectState, pageId: string): PagePreview {
  return generatePagePreview(state, pageId, 'That page isn’t in this saved version.');
}

/**
 * Every file a view of page `pageId` of the site `state` holds needs (a saved version's, #4062, or a conversation
 * branch's design, #5172), by its path inside the preview's folder, which mirrors the project's: the view's module
 * (generateSavedPageView), which places the page's own module, made at the page's own path so its imports resolve as on
 * the site; a copy of what they import of the generated library; and every stylesheet of the site made from `state`
 * (its tokens, base styles, component styles, page styles and Custom CSS), with their addresses made from the project's
 * root, so nothing the project holds now, nor any other such view, changes how the page looks. `missing` is said of a
 * page `state` lacks. `state` is never changed.
 */
export function generatePagePreview(state: ProjectState, pageId: string, missing = 'That page isn’t in this design.'): PagePreview {
  return inGenerationRun(() => pagePreview(state, pageId, missing));
}

function pagePreview(state: ProjectState, pageId: string, missing: string): PagePreview {
  const page = Object.hasOwn(state.pages, pageId) ? state.pages[pageId] : undefined;
  if (!page) return { error: missing };
  const opts = { instrument: true };
  const files = viewFiles(state, pageFile(page), generatePage(state, page, opts), page, {
    lang: pageLanguage(state.site, page),
    dir: pageDirection(state.site, page)
  });
  return { files, title: page.title?.trim() || 'Untitled page' };
}

/**
 * The files of a saved version's view of a collection entry's own page (#5897), as generatePagePreview's are for a
 * page: the entry's module, made as the site makes it (its collection's layout read for the entry, from `state`
 * alone) at the entry's own path, inside the header and footer every entry shows, in its collection's language. An
 * entry the version has no page for (a data-only collection, an address a page holds) is refused. A draft is shown as
 * any entry is: the view is the editor's own, and never part of the website. `state` is never changed.
 */
export function generateSavedEntryPreview(state: ProjectState, collectionId: string, entryId: string): PagePreview {
  return inGenerationRun(() => {
    const listed = siteEntries(state).find((e) => e.collection.settings.id === collectionId && e.entry.id === entryId);
    if (!listed) return { error: 'That entry isn’t in this saved version, or has no page of its own there.' };
    const { collection, entry, route } = listed;
    const language = collectionLanguage(state, collection.settings);
    const files = viewFiles(
      state,
      entryFile(route),
      generateEntry(state, collectionId, entryId, { instrument: true }),
      { language, showHeader: true, showFooter: true },
      { lang: language, dir: collectionDirection(state, collection.settings) }
    );
    return { files, title: entry.title?.trim() || 'Untitled entry' };
  });
}

/**
 * Every file a view of a page's module (`pageModule`, at `pagePath`) needs, as generatePagePreview says: the view's
 * module around it, what they import of the library, every stylesheet of the site, and the language it is laid out in.
 */
function viewFiles(
  state: ProjectState,
  pagePath: string,
  pageModule: string,
  shell: Parameters<typeof generateSavedPageView>[2],
  meta: { lang: string; dir: string }
): FileMap {
  const module = generateSavedPageView(state, PREVIEW_MODULE, shell, pagePath);
  const library = libraryFiles(state, { instrument: true }, previewMaker(state));
  // The stylesheets are added below, each as the saved site has it; fonts are the project's (inlinePackFonts).
  const unused = (path: string) => path.startsWith(`${FONTS_DIR}/`) || path.startsWith(`${STYLES_DIR}/`);
  const files = importedLibrary(
    state,
    library,
    [
      [PREVIEW_MODULE, module],
      [pagePath, pageModule]
    ],
    [],
    unused
  );
  files.set(pagePath, pageModule);
  files.set(PREVIEW_MODULE, module);
  for (const path of SAVED_PAGE_STYLES) {
    const css = library.get(path)?.();
    if (typeof css === 'string') files.set(path, rootedUrls(css, path));
  }
  files.set(PREVIEW_META, JSON.stringify(meta));
  return files;
}

/**
 * `css`, the stylesheet at project path `file`, with each address relative to it (`url('../fonts/…')`, `url(paper.png)`)
 * made one from the project's root, so a copy of it kept elsewhere still loads the project's file.
 */
export function rootedUrls(css: string, file: string): string {
  const dir = file.split('/').slice(0, -1);
  // A string or a comment is passed over whole, so text that only reads like an address (`content: "url(x)"`) stays.
  return css.replace(
    /("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\/\*[\s\S]*?\*\/)|url\(\s*(['"]?)([^'")]*?)\2\s*\)/g,
    (m, text: string | undefined, quote: string, rel: string) => {
      // Already from the root, another site's, inline data, or a fragment: the same from anywhere.
      if (text !== undefined || !rel || /^(?:[a-z][a-z0-9+.-]*:|\/|#)/i.test(rel)) return m;
      const parts = [...dir];
      for (const seg of rel.split('/')) {
        if (seg === '..') parts.pop();
        else if (seg !== '.' && seg !== '') parts.push(seg);
      }
      return `url(${quote}/${parts.join('/')}${quote})`;
    }
  );
}

/**
 * What to show of definition `definitionId` in pictures of it before a change (`before`) and after it (`after`), so
 * both show the same variant and sample content (#3466). On each variant axis both have: the option the earlier one
 * started on, or else the first of its options the later still has. On each property both have whose starting values
 * differ: the earlier one's starting value, else the later one's, else (a choice) the first option both offer, whichever
 * both take as the same value. An axis or property only one of them has, or one both start the same, shows each one's
 * own start. An error when either has no such definition, or an axis or property both have has no option or value both
 * take: the two could not show the same thing.
 */
export function comparisonSpecs(
  before: ProjectState,
  after: ProjectState,
  definitionId: string
): { before: ComponentPreviewSpec; after: ComponentPreviewSpec } | { error: string } {
  const was = Object.hasOwn(before.components, definitionId) ? before.components[definitionId] : undefined;
  const now = Object.hasOwn(after.components, definitionId) ? after.components[definitionId] : undefined;
  if (!was || !now) return { error: 'The component is not there both before and after the change.' };
  const variants: Record<string, string> = {};
  const later = new Map(axesOf(now));
  for (const [axis, a] of axesOf(was)) {
    const other = later.get(axis);
    if (!other) continue;
    const option = [a.default, ...Object.keys(a.options)].find((o) => Object.hasOwn(other.options, o));
    if (option === undefined) return { error: `Its ${a.label || axis} variant has no option both before and after the change.` };
    variants[axis] = option;
  }
  const props: Record<string, unknown> = {};
  const [then, next] = [defaultProps(was), defaultProps(now)];
  for (const [name, schema] of Object.entries(was.properties)) {
    const other = Object.hasOwn(now.properties, name) ? now.properties[name] : undefined;
    // A list of a collection's entries takes no sample value: each shows the entries its own revision lists.
    if (!other || (schema.type === 'list' && schema.feed) || (other.type === 'list' && other.feed)) continue;
    const both = (value: unknown) => {
      if (value === undefined || isBinding(value)) return false;
      try {
        return JSON.stringify(normalizeProp(schema, value, before, name)) === JSON.stringify(normalizeProp(other, value, after, name));
      } catch {
        return false;
      }
    };
    // Both start from the same value (or none): each shows it as its own start, as an ordinary preview does.
    if (JSON.stringify(then[name]) === JSON.stringify(next[name])) continue;
    // Then a choice both offer, in the earlier one's order.
    const shared =
      schema.type === 'enum' && other.type === 'enum'
        ? schema.options.map((o) => o.value).filter((v) => other.options.some((o) => o.value === v))
        : [];
    const value = [then[name], next[name], ...shared].find(both);
    if (value === undefined)
      return { error: `Its ${schema.label || name} property has no sample value both before and after the change take.` };
    props[name] = value;
  }
  const spec = (): ComponentPreviewSpec => ({
    definitionId,
    ...(Object.keys(variants).length ? { variants: { ...variants } } : {}),
    ...(Object.keys(props).length ? { props: structuredClone(props) } : {})
  });
  return { before: spec(), after: spec() };
}

/**
 * The library paths a generated file imports by relative path (`import … from './x'`, `import('./x')`), resolved
 * from the file's own folder. Anything else (svelte, $app/…) is the preview server's to resolve.
 */
export function relativeImports(file: string, content: string): string[] {
  const dir = file.split('/').slice(0, -1);
  const found: string[] = [];
  const IMPORT = /\b(?:import|export)\s*(?:\(\s*|[^'"`;()]*?\bfrom\s*|)(['"])(\.{1,2}\/[^'"]+)\1/g;
  for (const m of content.matchAll(IMPORT)) {
    const parts = [...dir];
    for (const seg of m[2].split('/')) {
      if (seg === '..') parts.pop();
      else if (seg !== '.' && seg !== '') parts.push(seg);
    }
    found.push(parts.join('/'));
  }
  return found;
}

/**
 * The component styles of one state with the theme it was made with: every preview of the same project state (each
 * of Insert's thumbnails after a change) has the same ones. Only a state frozen through and through is kept (as the
 * session holds every one, src/engine/draft.ts): it never changes, and a theme pack registered again is a new object, so an entry is
 * never stale.
 */
const componentStyles = new WeakMap<ProjectState, { theme: unknown; css: Map<string, string> }>();

/** Makes the preview's library files from `shown`, its component styles once per state and theme. */
function previewMaker(shown: ProjectState): FileMaker {
  return (key, make) => {
    // Kept by key: the editor's styles (components.css#dev) differ from the site's.
    if (!key.startsWith('components.css') || !isFrozenThrough(shown)) return make(shown);
    const theme = siteTheme(shown);
    let known = componentStyles.get(shown);
    if (!known || known.theme !== theme) componentStyles.set(shown, (known = { theme, css: new Map() }));
    const kept = known.css.get(key);
    if (kept !== undefined) return kept;
    const css = make(shown);
    known.css.set(key, css);
    return css;
  };
}
