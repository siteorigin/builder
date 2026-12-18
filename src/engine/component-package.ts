/**
 * Component packages (#371): what a project component takes with it to another project, and how it lands there.
 *
 * Export gathers the component and every component it places or imports, the site styles they use (with the values
 * they have here, so a project without them can make look-alikes) and the library images they show. Import gives
 * every definition a new identity in the destination, points the theme's own styles at the destination's, makes or
 * reuses the site's own styles, and points every image at the library record its bytes became, all in one edit.
 *
 * Nothing here reads or writes files: the main process reads the images for an export, and checks and stores them
 * for an import before the edit that lands the definitions runs.
 */
import { opaqueDataAttributes } from '@shared/data-attributes';
import { assetIconValue, isSvgIconAsset } from '@shared/asset-icons';
import { handlesProblems, partVariablesProblems } from '@shared/part-variables';
import { iconTokenPlaces, iconTokens } from './image-uses';
import type {
  AssetRecord,
  ComponentDefinition,
  GraphNode,
  OwnerRef,
  ProjectState,
  TextStyleValue,
  TokenDef,
  TokenGroup,
  TokenValue
} from '@shared/types';
import { COMPONENT_CATEGORIES, SCREEN_SIZES } from '@shared/types';
import {
  COMPONENT_PACKAGE_FORMAT,
  COMPONENT_PACKAGE_VERSION,
  MAX_PACKAGE_DEFINITIONS,
  MAX_PACKAGE_FONTS,
  PACKAGE_IMAGE_MIMES,
  type ComponentPackage,
  type PackageToken
} from '@shared/component-package';
import { definitionHash } from '@shared/definition-hash';
import { sha256Hex } from '@shared/sha256';
import { linkOf, TEXT_VAR_SUFFIXES, tokenVar, validateStyleValue } from '@shared/styles';
import { darkValue, hasDarkPalette, resolvedCss } from '@shared/color-scheme';
import { normalizeColorText } from '@shared/color-names';
import { slugify } from '@shared/routes';
import { CURRENT_COLLECTION, normalizeCollectionQuery } from '@shared/collection-query';
import { codeEntryQueries, entryQuery, listsEntries } from '@shared/entry-feed';
import { originFields, originOf } from '@shared/component-lineage';
import { newId } from '@shared/ids';
import { codeAxisProblems } from '@shared/variants';
import { publishedProblem } from '@shared/table-cells';
import { effectiveTokens } from './effective-tokens';
import { CUSTOM_DIR, defFile, defKey } from '@shared/component-paths';
import { siteTheme } from '@catalogue/index';
import { directDependencies, nameKey, numberedName } from './definitions';
import { codeImports } from './code-imports';
import { dropLeftBehind } from './business-details';
import { childLists, fail, getTree, instancesOf } from './tree';
import { FORM_DESTINATIONS, TURNSTILE_PROP, sendsFormMessages } from '@shared/form-contract';
import { clone, installComponent } from './install';
import { replaceDefinition } from './upsert';
import { definitionRequiredProblems } from './required';
import { FONT_FAMILY_RE, familiesUsedBy, fontStacksIn, projectFontFamilies } from '@shared/fonts';
import { fontFamilies, installedFontFamilies, siteHasFamily } from '@catalogue/fonts';
import { GRID_COLUMNS, GRID_GUTTER, gridColumnsValue } from '@shared/site-grid';

type OpResult = Record<string, unknown>;

const own = <T>(rec: Record<string, T> | undefined, key: string): T | undefined => (rec && Object.hasOwn(rec, key) ? rec[key] : undefined);
const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const quoted = (name: string) => `“${name}”`;

// ---------------------------------------------------------------------------
// References inside definitions
// ---------------------------------------------------------------------------

const TEXT_TOKEN = /^text\.[a-z0-9-]+$/;
/** What the generator writes after a text style's variable for each of its metrics. */
const VAR_SUFFIXES = ['', ...TEXT_VAR_SUFFIXES.map((k) => `-${k}`)];
const VAR_NAME = /--so-[A-Za-z0-9-]+/g;

/** Site styles by the CSS variable the generator names them with. */
type VarIndex = ReadonlyMap<string, { id: string; group: TokenGroup }>;
const varIndex = (tokens: ReadonlyArray<{ id: string; group: TokenGroup }>): VarIndex =>
  new Map(tokens.map((t) => [tokenVar(t.id), { id: t.id, group: t.group }]));

/**
 * The site style a CSS variable is for, and the metric suffix after its name. The generator writes a text style as
 * one variable per metric and never bare, and every other style bare, so `--so-text-title-size` is Title's size even
 * where a style "Title size" exists.
 */
function varToken(name: string, byVar: VarIndex): { id: string; suffix: string } | null {
  for (const suffix of VAR_SUFFIXES) {
    if (suffix && !name.endsWith(suffix)) continue;
    const t = byVar.get(suffix ? name.slice(0, -suffix.length) : name);
    if (t && (t.group === 'text') === !!suffix) return { id: t.id, suffix };
  }
  return null;
}

/** CSS text with each site style variable it names pointed at the style `visit` returns (unchanged when undefined). */
function mapVars(css: string, byVar: VarIndex, visit: (id: string) => string | undefined): string {
  return css.replace(VAR_NAME, (m) => {
    const hit = varToken(m, byVar);
    const to = hit ? visit(hit.id) : undefined;
    return hit && to !== undefined ? `${tokenVar(to)}${hit.suffix}` : m;
  });
}

/**
 * Visit every site style a definition names, wherever it is: `{ token }` values (styles, placement overrides, variant
 * rules, token properties and their defaults, a text style's font), a text style named as a bare string, and the CSS
 * variable of a style written into a value or a code component's source. `visit` returns the style to name instead,
 * or undefined to leave the reference as it is. The definition is changed in place.
 */
function mapTokenRefs(def: ComponentDefinition, byVar: VarIndex, visit: (id: string) => string | undefined) {
  const text = (s: string) => mapVars(s, byVar, visit);
  const walk = (v: unknown): unknown => {
    if (typeof v === 'string') return text(v);
    if (Array.isArray(v)) {
      for (let i = 0; i < v.length; i++) v[i] = walk(v[i]);
      return v;
    }
    if (!isRecord(v)) return v;
    const keys = Object.keys(v);
    // A link, or a style's colour link at part strength ({ token, alpha }), which keeps its strength.
    if (typeof v.token === 'string' && (keys.length === 1 || (keys.length === 2 && typeof v.alpha === 'number'))) {
      const to = visit(v.token);
      if (to !== undefined) v.token = to;
      return v;
    }
    for (const k of keys) {
      const x = v[k];
      // A node's own data attributes are literal text a script reads, never a style's name (#5390).
      if (opaqueDataAttributes(v, k)) continue;
      if (k === 'textStyle' && typeof x === 'string' && TEXT_TOKEN.test(x.trim())) {
        const to = visit(x.trim());
        if (to !== undefined) v[k] = to;
      } else v[k] = walk(x);
    }
    return v;
  };
  walk(def);
}

/** Point every library image a definition shows (`{ assetId }` values) at another, in place. */
function mapAssetRefs(def: ComponentDefinition, visit: (assetId: string, asIcon: boolean) => string) {
  const walk = (v: unknown) => {
    if (Array.isArray(v)) return v.forEach(walk);
    if (!isRecord(v)) return;
    if (typeof v.assetId === 'string' && v.assetId) v.assetId = visit(v.assetId, false);
    Object.values(v).forEach(walk);
  };
  walk(def);
  // An SVG shown as an icon (#2112) is named in a string, `asset:<id>`: in a property's default or options, or a
  // design's own icon or a placement's value. It goes with the package as its pictures do, and names its new ID there.
  const icon = (id: string, holder: Record<string, unknown> | unknown[], key: string | number) => {
    (holder as Record<string | number, unknown>)[key] = assetIconValue(visit(id, true));
  };
  for (const schema of Object.values(def.properties ?? {})) iconTokens(schema, icon);
  for (const n of Object.values(def.tree?.nodes ?? {})) iconTokenPlaces(n, icon);
}

const SITE_LINKS = new Set(['page', 'entry', 'document', 'collection']);
const LINK_KEYS = new Set(['type', 'target', 'anchor', 'newTab', 'open', 'rel', 'count']);
/** An entry's link may carry a query wherever it is (#2764), and a page's too (#6136). */
const ENTRY_LINK_KEYS = new Set([...LINK_KEYS, 'query']);
/** A collection's link may go to one of its terms' archive wherever it is (#2278, #3140). */
const COLLECTION_LINK_KEYS = new Set([...LINK_KEYS, 'term']);
/** A link in text is read loosely: what it holds besides is the text's to check. */
const TEXT_LINK_KEYS = new Set([...ENTRY_LINK_KEYS, 'term']);
// A link's rel is a list, and its count a set of settings: an object whose rel or count is anything else is no link (a
// property of the author's own).
const isSiteLink = (v: unknown, inText = false): boolean =>
  isRecord(v) &&
  SITE_LINKS.has(v.type as string) &&
  typeof v.target === 'string' &&
  (v.rel === undefined || Array.isArray(v.rel)) &&
  (v.count === undefined || isRecord(v.count)) &&
  // And its `open` is a yes or no: an object with any other is the author's own settings.
  (v.open === undefined || typeof v.open === 'boolean') &&
  (v.term === undefined || (isRecord(v.term) && typeof v.term.taxonomy === 'string' && typeof v.term.id === 'string')) &&
  Object.keys(v).every((k) =>
    (inText
      ? TEXT_LINK_KEYS
      : v.type === 'entry' || v.type === 'page'
        ? ENTRY_LINK_KEYS
        : v.type === 'collection'
          ? COLLECTION_LINK_KEYS
          : LINK_KEYS
    ).has(k)
  );

/**
 * Links to this site's own pages, collection entries and documents, which another project does not have. `drop` takes
 * each out and says how many there were: a link in rich text becomes plain text, and any other link is kept as one
 * that goes nowhere, so a list item or placement never falls back to a default link instead.
 */
function siteLinks(def: ComponentDefinition, drop: boolean): number {
  let n = 0;
  const walk = (v: unknown, inSpans: boolean) => {
    if (Array.isArray(v)) return v.forEach((x) => walk(x, inSpans));
    if (!isRecord(v)) return;
    for (const [k, x] of Object.entries(v)) {
      if (!isSiteLink(x, k === 'link' && typeof v.text === 'string')) {
        walk(x, k === 'spans');
        continue;
      }
      n++;
      if (!drop) continue;
      if (k === 'link' && inSpans) delete v[k];
      else v[k] = { type: 'none', target: '' };
    }
  };
  walk(def, false);
  return n;
}

/** A static import's specifier, with comments allowed between the keyword and the quoted path. */
const IMPORT_SPEC = /(?<![.$\w])(from|import)((?:\s|\(|\/\*(?:[^*]|\*(?!\/))*\*\/|\/\/[^\n]*\n)*)(['"])([^'"\n]*)\3/g;

/** The project file an import specifier in the file `fromFile` names, or null for a package import. */
function resolveImport(spec: string, fromFile: string): string | null {
  const fromDir = fromFile.split('/').slice(0, -1).join('/');
  return spec.startsWith('#lib/')
    ? normalizePath(`src/lib/${spec.slice(5)}`)
    : spec.startsWith('./') || spec.startsWith('../')
      ? normalizePath(`${fromDir}/${spec}`)
      : null;
}

/** Every import specifier a module's text names, in order: static, re-exported and fixed dynamic imports (#2233). */
export function importSpecifiers(source: string): string[] {
  return [...source.matchAll(IMPORT_SPEC)].map((m) => m[4]);
}

/** The project files a code component's source imports. */
export function importedFiles(source: string, fromFile: string): string[] {
  const out: string[] = [];
  for (const m of source.matchAll(IMPORT_SPEC)) {
    const at = resolveImport(m[4], fromFile);
    if (at) out.push(at);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Export
// ---------------------------------------------------------------------------

/** The CSS text a site style's value holds: the value itself, or a text style's metrics. */
const cssStrings = (v: unknown): string[] =>
  typeof v === 'string' ? [v] : isRecord(v) ? Object.values(v).filter((x): x is string => typeof x === 'string') : [];

/** A definition in the project, or one of its theme's that a theme component it has would install. */
function findDefinition(state: ProjectState, id: string): ComponentDefinition | undefined {
  return own(state.components, id) ?? siteTheme(state).components.find((d) => d.id === id);
}

/**
 * The component and every component it needs, each once, the component first: the components a design places, the
 * ones a code component declares or imports, and theirs in turn.
 */
export function packageClosure(state: ProjectState, rootId: string): ComponentDefinition[] {
  const out = new Map<string, ComponentDefinition>();
  const queue = [rootId];
  while (queue.length) {
    const id = queue.shift()!;
    if (out.has(id)) continue;
    const def = findDefinition(state, id) ?? fail(`The component "${id}" is no longer in this project.`);
    out.set(id, def);
    if (out.size > MAX_PACKAGE_DEFINITIONS) fail(`It uses more than ${MAX_PACKAGE_DEFINITIONS} components, more than one package carries.`);
    const needs = new Set([...(def.kind === 'managed' ? directDependencies(def) : []), ...(def.dependencies ?? [])]);
    // A component a slot names by its own ID goes with it, so the slot takes something where it lands.
    for (const decl of Object.values(def.slots ?? {}))
      for (const named of Array.isArray(decl?.componentIds) ? decl.componentIds : [])
        if (Object.hasOwn(state.components, named)) needs.add(named);
    if (def.kind === 'code') {
      const files = new Set(importedFiles(def.source ?? '', defFile(def)));
      for (const other of Object.values(state.components))
        if (other.id !== def.id && (codeImports(state, def, other.id) || files.has(defFile(other)))) needs.add(other.id);
    }
    for (const dep of needs) {
      if (!findDefinition(state, dep)) fail(`${quoted(def.name)} uses a component that is no longer in this project ("${dep}").`);
      queue.push(dep);
    }
  }
  return [...out.values()];
}

/** A site style's value with every link followed, a text style's font included. */
function resolvedValue(tokens: readonly TokenDef[], t: TokenDef): string | TextStyleValue {
  const follow = (start: TokenDef): TokenValue => {
    let cur: TokenDef | undefined = start;
    const seen = new Set<string>();
    while (cur) {
      const link = linkOf(cur.value, cur.group);
      if (!link) return cur.value;
      if (seen.has(cur.id)) break;
      seen.add(cur.id);
      cur = tokens.find((x) => x.id === link);
    }
    fail(
      `The site style ${quoted(start.label)} follows a style that does not exist, or follows itself in a loop. Give it a value of its own first.`
    );
  };
  const v = follow(t);
  if (isRecord(v) && 'family' in v) {
    const text = clone(v) as unknown as TextStyleValue;
    const fam = linkOf(text.family);
    if (fam) {
      const font = tokens.find((x) => x.id === fam);
      const family = font ? follow(font) : undefined;
      if (typeof family !== 'string') fail(`The text style ${quoted(t.label)} uses a font style that no longer has a font.`);
      text.family = family;
    }
    return text;
  }
  return typeof v === 'string' ? v : String(v);
}

/** "The font “Inter”", "The fonts “Inter” and “Lora”". */
function fontNames(families: readonly string[]): string {
  const names = families.map(quoted);
  return `The ${names.length === 1 ? 'font' : 'fonts'} ${names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`}`;
}

/**
 * The fonts a package's components use that `state` doesn't have (#1418): the families of the source project's own
 * fonts, which stay with it, that are neither among this project's fonts nor its theme's. Case is ignored, as in CSS.
 */
export function missingPackageFonts(
  state: ProjectState,
  pkg: Pick<ComponentPackage, 'fonts'>,
  missingFiles: ReadonlySet<string> = new Set()
): string[] {
  const key = (f: string) => f.toLowerCase();
  // A family of the project's own counts only while one of its files is still in the project folder.
  const own = projectFontFamilies(state).filter((f) => f.faces.some((a) => !missingFiles.has(a.id)));
  const have = new Set([...own.map((f) => f.family), ...installedFontFamilies(state)].map(key));
  return (pkg.fonts ?? []).filter((f) => !have.has(key(f)));
}

/**
 * What an import tells the author about the fonts the package's components use that the project doesn't have.
 * `missingFiles` are the IDs of the project's fonts whose files are gone.
 */
export function missingFontNote(
  state: ProjectState,
  pkg: ComponentPackage,
  name: string,
  missingFiles?: ReadonlySet<string>
): string | undefined {
  const missing = missingPackageFonts(state, pkg, missingFiles);
  if (!missing.length) return undefined;
  const one = missing.length === 1;
  // Said of where it was made: a theme style it follows may take this project's own font here instead.
  return `${quoted(name)} was made with ${fontNames(missing).replace(/^The/, 'the')}, which this project doesn’t have. Add the font ${one ? 'file' : 'files'} in Assets → Fonts to use ${one ? 'it' : 'them'} here.`;
}

export interface PackagePlan {
  /** The package, without its images' bytes: `images` lists the library records to read them from. */
  pkg: ComponentPackage;
  images: AssetRecord[];
  /** What the package leaves out, for the author ("2 links to this site's pages"). */
  notes: string[];
  /** How many links to this site's own pages, entries and documents were left out. */
  links: number;
}

/**
 * Plan the package for one project component: its definitions as they are now, the site styles they use and the
 * library images they show. Fails, saying why, when the component can't travel. The caller reads the images' bytes
 * into `pkg.images`. `fingerprint` plans it for its fingerprint only (#3468): code naming a library file by its address
 * is no refusal, so what the library holds never decides it, and with `keepLinks` its links to this site's pages stay.
 */
export function planComponentPackage(state: ProjectState, rootId: string, app?: string, fingerprint?: { keepLinks: boolean }): PackagePlan {
  const root = own(state.components, rootId) ?? fail('That component is no longer in this project.');
  if (root.owner !== 'project') fail(`${quoted(root.name)} comes with the theme. Export your own components, or a copy of this one.`);
  const defs = packageClosure(state, rootId).map(clone);
  for (const def of defs) {
    for (const n of Object.values(def.tree?.nodes ?? {})) if (n.kind === 'instance') dropLeftBehind(n);
    if (def.category === 'shell') fail(`${quoted(def.name)} is part of the shared header or footer, which stays with its site.`);
    // A design's own file converted to code names the classes the design's ID makes, which take new names where the
    // package lands: its styles would not follow it.
    if (def.kind === 'code' && def.generatedFrom)
      fail(
        `${quoted(def.name)} is a design's file edited outside SiteOrigin Studio, which still relies on that design's styles. Convert the design to code from the Inspector, then export that.`
      );
    // Code converted by an early version still leans on the original design's stylesheet, which a package can't carry.
    const from = def.provenance?.forkedFrom;
    if (def.kind === 'code' && from && def.source?.includes(`so-${defKey(from)}__`))
      fail(
        `${quoted(def.name)} was converted to code by an earlier version and still relies on the original design's styles. Convert the design to code again, then export that.`
      );
  }
  // Code that writes a library file's address shows a file the other site won't have, wherever it lands: a cropped
  // picture's source (#1932) too.
  const files = Object.values(state.assets.assets).flatMap((a) =>
    [a?.file, ...(Array.isArray(a?.variants) ? a.variants.map((v) => v?.file) : []), a?.edit?.source?.file].flatMap((f) =>
      typeof f === 'string' && f.startsWith('static/') ? [{ name: a.name, url: f.slice('static'.length) }] : []
    )
  );
  for (const def of defs) {
    const hit = !fingerprint && def.kind === 'code' && files.find((f) => def.source?.includes(f.url));
    if (hit)
      fail(
        `The code of ${quoted(def.name)} shows ${quoted(hit.name)} from this site's library by its address, which a package can't carry. Give the component an image property for it instead.`
      );
  }
  const notes: string[] = [];
  // A required link left with nowhere to go would make a package that no site can take; a problem the definitions
  // already had is not the package's.
  const had = new Set(definitionRequiredProblems(state, defs).map((p) => p.key));
  const links = fingerprint?.keepLinks ? 0 : defs.reduce((n, d) => n + siteLinks(d, true), 0);
  const emptied = links ? definitionRequiredProblems(state, defs).find((p) => !had.has(p.key)) : undefined;
  if (emptied)
    fail(
      `${emptied.message} It goes to this site's own page or document, which a package can't carry. Give it a web address first, or make it optional.`
    );
  if (links)
    notes.push(
      `${links === 1 ? 'A link' : `${links} links`} to this site's pages or documents ${links === 1 ? 'was' : 'were'} left out, as another site doesn't have them.`
    );
  // Images: every one shown must be a picture still in the library.
  const images = new Map<string, AssetRecord>();
  for (const def of defs)
    mapAssetRefs(def, (id, asIcon) => {
      const a = own(state.assets.assets, id);
      if (!a) fail(`${quoted(def.name)} shows an image that is no longer in the library. Choose another image for it first.`);
      if (asIcon && !isSvgIconAsset(a))
        fail(`${quoted(def.name)} shows ${quoted(a.name)} as an icon, and it is not an SVG. Choose an SVG or a bundled icon for it first.`);
      if (a.kind === 'video')
        fail(
          `${quoted(def.name)} plays ${quoted(a.name)} from this site's library, which a package can't carry. Give it the video's web address instead, or no video.`
        );
      if (a.kind !== 'image' || !(PACKAGE_IMAGE_MIMES as readonly string[]).includes(a.mime))
        fail(`${quoted(def.name)} uses ${quoted(a.name)}, which is not a picture a package can carry.`);
      images.set(id, a);
      return id;
    });
  // Site styles: every one named, and every one those follow.
  const tokens = effectiveTokens(state);
  const darkTokens = effectiveTokens(state, 'dark');
  const byVar = varIndex(tokens);
  const wanted: Array<{ id: string; by: string }> = [];
  /**
   * A colour's look in the dark palette here, links followed (see PackageToken.dark): a style of the site's own's when
   * it has a dark colour of its own, and a theme style's when it differs from its light one. A colour of the site's own
   * with none follows its light value there, as it will where it lands.
   */
  const darkOf = (t: TokenDef, resolved: string | TextStyleValue): string | undefined => {
    if (t.group !== 'color') return undefined;
    const css = resolvedCss(darkTokens, t.id) ?? undefined;
    if (state.tokens.custom.some((c) => c.id === t.id)) return darkValue(own(state.tokens.darkOverrides, t.id)) !== null ? css : undefined;
    return css !== resolved ? css : undefined;
  };
  for (const def of defs)
    mapTokenRefs(def, byVar, (id) => {
      wanted.push({ id, by: def.name });
      return undefined;
    });
  const carried = new Map<string, PackageToken>();
  while (wanted.length) {
    const { id, by } = wanted.shift()!;
    if (carried.has(id)) continue;
    const t =
      tokens.find((x) => x.id === id) ??
      fail(`${quoted(by)} uses the site style "${id}", which this project no longer has. Choose another style for it first.`);
    const resolved = resolvedValue(tokens, t);
    const dark = darkOf(t, resolved);
    carried.set(id, {
      id,
      group: t.group,
      label: t.label,
      ...(t.description ? { description: t.description } : {}),
      custom: state.tokens.custom.some((c) => c.id === id),
      value: clone(t.value),
      resolved,
      ...(dark !== undefined ? { dark } : {})
    });
    // The styles its dark colour's CSS names go with it, as those its light one does.
    if (dark !== undefined) mapVars(dark, byVar, (ref) => void wanted.push({ id: ref, by: t.label }));
    const link = linkOf(t.value, t.group);
    if (link) wanted.push({ id: link, by: t.label });
    if (t.group === 'text' && isRecord(t.value)) {
      const fam = linkOf((t.value as Record<string, unknown>).family);
      if (fam) wanted.push({ id: fam, by: t.label });
    }
    // A value can name another style by its variable too (a shadow in the site's own colour).
    for (const css of cssStrings(t.value)) mapVars(css, byVar, (ref) => void wanted.push({ id: ref, by: t.label }));
  }
  // The project's own fonts the components use stay behind (#1418): the package names them, so the project importing it
  // can say which it lacks, and the author is told to send the font files too.
  const stacks = [...carried.values()].flatMap((t) =>
    t.group === 'font' && typeof t.resolved === 'string'
      ? [t.resolved]
      : t.group === 'text' && isRecord(t.resolved) && typeof t.resolved.family === 'string'
        ? [t.resolved.family]
        : []
  );
  // A stack led by a family the project has no file for (a component imported without its font, say) needs it too:
  // only the family meant to show, which is the one a project taking the package checks. The project's own come first.
  const strays = [...fontStacksIn(defs), ...stacks]
    .flatMap((stack) => fontFamilies(stack).slice(0, 1))
    .filter((f) => FONT_FAMILY_RE.test(f) && !siteHasFamily(state, f));
  const seen = new Set<string>();
  const fonts = [
    ...familiesUsedBy(
      projectFontFamilies(state).map((f) => f.family),
      defs,
      stacks
    ),
    ...strays
  ]
    .filter((f) => !seen.has(f.toLowerCase()) && !!seen.add(f.toLowerCase()))
    .slice(0, MAX_PACKAGE_FONTS)
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  if (fonts.length)
    notes.push(
      `${fontNames(fonts)} ${fonts.length === 1 ? 'stays' : 'stay'} with this project. Send the font ${fonts.length === 1 ? 'file' : 'files'} too, to add in Assets → Fonts wherever it is imported.`
    );
  const pkg: ComponentPackage = {
    format: COMPONENT_PACKAGE_FORMAT,
    version: COMPONENT_PACKAGE_VERSION,
    ...(app ? { app } : {}),
    exportedAt: new Date().toISOString(),
    projectId: state.manifest.projectId,
    rootId,
    definitions: defs,
    tokens: [...carried.values()],
    images: [],
    ...(fonts.length ? { fonts } : {})
  };
  return { pkg, images: [...images.values()], notes, links };
}

/** A collection a component's design reads its entries from (#3475), named as the project it was copied from names it. */
export interface PackageCollection {
  id: string;
  name: string;
  /** The component whose design reads it. */
  by: string;
}

/**
 * The collections `defs` read, each once (#3475): a collection loop's, a list connected to one, a form question whose
 * answers are its entries, or the one an entry feed (a list of posts) is set to list, by its placement or by default
 * (the default of `rootId`'s own, which is placed with nothing set). A
 * design shows these wherever it is placed, so a project taking it needs a collection by that ID, which its own checks
 * then hold the query to. Named as `state` has them.
 */
export function collectionsRead(state: ProjectState, defs: readonly ComponentDefinition[], rootId: string): PackageCollection[] {
  const out = new Map<string, PackageCollection>();
  const named = (id: string | undefined, by: string) => {
    if (!id || id === CURRENT_COLLECTION || out.has(id)) return;
    out.set(id, { id, name: own(state.collections, id)?.settings.name ?? id, by });
  };
  const add = (raw: unknown, by: string) => named(normalizeCollectionQuery(raw)?.collectionId, by);
  // A feed with no collection of its own lists whichever the project it is in has: it needs none in particular.
  const feed = (def: ComponentDefinition | undefined, props: Record<string, unknown>, by: string) => {
    if (def && listsEntries(def)) named(entryQuery(def.properties, props).collection || undefined, by);
  };
  const byId = new Map(defs.map((d) => [d.id, d]));
  // The pasted component is placed with nothing set, so a feed it is reads its own default; one it places reads what
  // that placement chose, its default only where it chose nothing.
  feed(byId.get(rootId), {}, byId.get(rootId)?.name ?? '');
  for (const def of defs) {
    // Code converted from a design keeps its feeds' reads in its source, each naming what its placement chose.
    if (typeof def.source === 'string')
      for (const { query } of codeEntryQueries(def.source)) named(query.collection || undefined, def.name);
    for (const n of Object.values(def.tree?.nodes ?? {})) {
      if (n?.kind === 'repeat' && isRecord(n.list) && Object.hasOwn(n.list, '$query'))
        add((n.list as { $query: unknown }).$query, def.name);
      if (n?.kind !== 'instance') continue;
      feed(byId.get(n.definitionId), isRecord(n.props) ? n.props : {}, def.name);
      for (const c of Object.values(n.listSources ?? {})) add(c?.query, def.name);
      for (const c of Object.values(n.choiceSources ?? {})) add(c?.query, def.name);
    }
  }
  return [...out.values()];
}

// ---------------------------------------------------------------------------
// Reading a package
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Import
// ---------------------------------------------------------------------------

/** One import, as the operation that lands it reads it. Only the editor's import makes one; nothing saves it. */
export interface ComponentImport {
  /** Names this import in its `component.import` operation. */
  id: string;
  /** The package, as decodeComponentPackage read it. */
  pkg: ComponentPackage;
  /** The library asset each of the package's images is now, by the package's image ID. */
  images: Record<string, string>;
  /**
   * Where the imported component is also placed, in the same change (a saved component inserted from the personal
   * library, #372): the place Insert worked out, the role it goes in as, and the ID its placement gets.
   */
  place?: ImportPlacement;
  /**
   * The project component the package's component updates in place (#2204), keeping its ID and placements, instead of
   * landing as a new one: a managed design of the project's own, as `updatableComponent` finds it. Never with `place`.
   */
  replace?: string;
}

/** Where an import places its component (see ComponentImport.place). */
export interface ImportPlacement {
  owner: OwnerRef;
  parentId: string | null;
  slot?: string;
  index?: number;
  /** An element going straight onto a page goes in a new section of its own, as Insert puts one. */
  role: 'section' | 'element';
  /** The placement's ID. */
  nodeId: string;
}

export interface ImportHelpers {
  /** Give a site style a value, as token.set checks and stores it. */
  setToken(state: ProjectState, tokenId: string, value: unknown): void;
}

const MAX_CUSTOM_TOKENS = 200;
const TEXT_KEYS = ['family', 'size', 'lineHeight', 'weight', 'tracking', 'transform', 'features', 'variations'] as const;
const SAFE_NODE_ID = /^[A-Za-z0-9_][A-Za-z0-9_-]{0,63}$/;

function pascal(name: string): string {
  const words = name
    .replace(/[^a-zA-Z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  const out = words.map((w) => w[0].toUpperCase() + w.slice(1)).join('');
  return /^[A-Za-z]/.test(out) ? out : `Component${out}`;
}

/** A path inside the project, with `.` and `..` steps worked out. */
function normalizePath(p: string): string {
  const out: string[] = [];
  for (const seg of p.split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') out.pop();
    else out.push(seg);
  }
  return out.join('/');
}

/** The relative import from a file in `fromDir` to `to`. */
function relativeSpec(fromDir: string, to: string): string {
  const a = fromDir.split('/');
  const b = to.split('/');
  let i = 0;
  while (i < a.length && i < b.length - 1 && a[i] === b[i]) i++;
  const up = a.length - i;
  return `${up ? '../'.repeat(up) : './'}${b.slice(i).join('/')}`;
}

/**
 * A code component's source as it lands: its imports of the package's other components pointed at their files here
 * (`moved` maps each file as the package named it to its file here), and the class names the generator derives from a
 * definition's ID (`so-{key}__part`, `so-{key}--variant`, `so-shown--{key}`) renamed with it (`keys`, old to new), so
 * variants, part styles and shown parts keep reaching converted code. Every other import is left as it is: the save
 * checks refuse one that names a component the package didn't bring.
 */
function relinkSource(
  source: string,
  fromFile: string,
  toFile: string,
  moved: ReadonlyMap<string, string>,
  keys: ReadonlyMap<string, string>
): string {
  const toDir = toFile.split('/').slice(0, -1).join('/');
  let out = source.replace(IMPORT_SPEC, (m, lead: string, gap: string, q: string, spec: string) => {
    const at = resolveImport(spec, fromFile);
    const target = at === null ? undefined : moved.get(at);
    if (!target) return m;
    return `${lead}${gap}${q}${spec.startsWith('#lib/') ? `#lib/${target.replace(/^src\/lib\//, '')}` : relativeSpec(toDir, target)}${q}`;
  });
  for (const [from, to] of keys) {
    const k = from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    out = out
      .replace(new RegExp(`(?<![\\w-])so-${k}(__|--)`, 'g'), `so-${to}$1`)
      .replace(new RegExp(`(?<![\\w-])so-shown--${k}(?![a-z0-9_]|-(?!-(?:${SCREEN_SIZES.join('|')})\\b))`, 'g'), `so-shown--${to}`);
  }
  return out;
}

/**
 * JSON text with keys in order, so two values that hold the same are told apart from two that don't. A field left
 * undefined is one the saved document doesn't have, so it is left out as JSON leaves it.
 */
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (isRecord(v))
    return `{${Object.keys(v)
      .filter((k) => v[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`)
      .join(',')}}`;
  return JSON.stringify(v) ?? 'null';
}

const NODE_KINDS = new Set(['element', 'text', 'image', 'link', 'icon', 'divider', 'instance', 'slot', 'repeat']);
const isIdList = (v: unknown) => Array.isArray(v) && v.every((x) => typeof x === 'string');

/**
 * The shape problems that would stop a definition from being read at all, named for the author: what the engine, the
 * checks and the editor walk must be there, in the form they walk it. What the values mean is checked as they land.
 */
function checkShape(def: ComponentDefinition, inPackage: ReadonlySet<string>) {
  const name = quoted(def.name);
  const damaged = (what: string): never => fail(`${name} is damaged: ${what}.`);
  if (def.category === 'shell') fail(`${name} is part of a shared header or footer, which can't be imported.`);
  if (!isRecord(def.parts) || !Object.values(def.parts).every((p) => isRecord(p) && typeof p.nodeId === 'string'))
    damaged('its parts are not in the expected form');
  if (!isRecord(def.properties)) damaged('its properties are not in the expected form');
  for (const [k, prop] of Object.entries(def.properties)) {
    const fields = (prop as { fields?: unknown }).fields;
    if (
      (prop.type === 'list' || prop.type === 'object') &&
      (!isRecord(fields) || !Object.values(fields).every((f) => isRecord(f) && typeof f.type === 'string'))
    )
      damaged(`its property "${k}" has no fields`);
    for (const f of [prop, ...(isRecord(fields) ? Object.values(fields) : [])] as Array<{
      type?: unknown;
      options?: unknown;
      published?: unknown;
    }>) {
      if (
        f.type === 'enum' &&
        !(Array.isArray(f.options) && f.options.every((o) => isRecord(o) && typeof o.value === 'string' && typeof o.label === 'string'))
      )
        damaged(`its property "${k}" has no options`);
      // A table's mark that it shows the whole table is kept as it is written, so it must be one the app reads.
      const published = publishedProblem(f, true, f !== prop);
      if (published) damaged(`its property "${k}" is marked wrongly: ${published}`);
    }
  }
  for (const [axis, a] of Object.entries(def.variantAxes ?? {}))
    if (
      !isRecord(a) ||
      typeof a.label !== 'string' ||
      !isRecord(a.options) ||
      !Object.values(a.options).every((o) => isRecord(o) && typeof o.label === 'string')
    )
      damaged(`its variant "${axis}" has no options`);
  const axisProblem = codeAxisProblems(def)[0];
  if (axisProblem) damaged(axisProblem.message.replace(/\.$/, ''));
  // Its parts' variables and the splits bound to them, held to what a release may declare (shared/part-variables.ts).
  const variableProblem = [...partVariablesProblems(def), ...handlesProblems(def)][0];
  if (variableProblem) damaged(variableProblem.replace(/\.$/, ''));
  if (def.kind === 'code') {
    if (typeof def.source !== 'string' || !def.source.trim()) fail(`${name} is a code component without its code.`);
    if (def.tree) fail(`${name} is a code component with a design as well, which no component has.`);
    if (def.dependencies !== undefined && !isIdList(def.dependencies))
      damaged('its list of components it needs is not in the expected form');
    for (const dep of def.dependencies ?? [])
      if (!inPackage.has(dep)) fail(`${name} needs a component the package doesn't include ("${dep}").`);
    return;
  }
  const tree = def.tree;
  if (!tree || !isRecord(tree.nodes) || !isIdList(tree.rootIds)) fail(`${name} has no design to show.`);
  if (def.source !== undefined) fail(`${name} is a design with code as well, which no component has.`);
  // Each element sits in one place: one shared or nested in itself would be generated over and over.
  const parents = new Map<string, number>(tree.rootIds.map((r) => [r, 1]));
  for (const [id, n] of Object.entries(tree.nodes)) {
    if (!SAFE_NODE_ID.test(id) || !isRecord(n) || n.id !== id || !NODE_KINDS.has(n.kind as string))
      damaged(`the element "${id.slice(0, 40)}" is not one the design can hold`);
    if ((n.kind === 'element' || n.kind === 'repeat') && !isIdList(n.children)) damaged(`the element "${id}" has no list of children`);
    if (n.kind === 'slot' && n.children !== undefined && !isIdList(n.children)) damaged(`the slot "${id}" has damaged fallback content`);
    if (n.kind === 'instance') {
      if (!inPackage.has(String(n.definitionId))) fail(`${name} places a component the package doesn't include.`);
      if (n.props !== undefined && !isRecord(n.props)) damaged(`the component placed as "${id}" has no settings`);
      if (n.slots !== undefined && (!isRecord(n.slots) || !Object.values(n.slots).every(isIdList)))
        damaged(`the component placed as "${id}" has damaged slots`);
    }
    for (const list of childLists(n as GraphNode))
      for (const c of list.ids) {
        if (!Object.hasOwn(tree.nodes, c)) damaged(`the element "${id}" lists a missing child`);
        parents.set(c, (parents.get(c) ?? 0) + 1);
        if (parents.get(c)! > 1) damaged(`the element "${c}" is placed in more than one place`);
      }
  }
  for (const r of tree.rootIds) if (!Object.hasOwn(tree.nodes, r)) fail(`${name} has a damaged design.`);
  // Nor inside itself, even out of sight: an element that is its own ancestor is never one an edit can walk out of.
  const parentOf = new Map<string, string>();
  for (const [id, n] of Object.entries(tree.nodes))
    for (const list of childLists(n as GraphNode)) for (const c of list.ids) parentOf.set(c, id);
  const clear = new Set<string>();
  for (const id of Object.keys(tree.nodes)) {
    const seen = new Set<string>();
    for (let at: string | undefined = id; at !== undefined && !clear.has(at); at = parentOf.get(at)) {
      if (seen.has(at)) damaged(`the element "${id}" is placed inside itself`);
      seen.add(at);
    }
    seen.forEach((x) => clear.add(x));
  }
}

/** The packaged components a packaged definition renders: placed by its design, declared, or imported by its code. */
function needsOf(def: ComponentDefinition, byFile: ReadonlyMap<string, string>): string[] {
  const out = [...(def.kind === 'managed' && def.tree ? directDependencies(def) : []), ...(def.dependencies ?? [])];
  if (def.kind === 'code') for (const f of importedFiles(def.source ?? '', defFile(def))) if (byFile.has(f)) out.push(byFile.get(f)!);
  return out.filter((d) => d !== def.id);
}

/**
 * What deciding a packaged component's identity in a project needs, without the component itself: a saved component's
 * card keeps these (#372), so the library can say whether it would bring code into the project open now without
 * reading its package.
 */
export interface PackagedDefinition {
  id: string;
  owner: 'theme' | 'project';
  kind: 'managed' | 'code';
  name: string;
  /** definitionHash of it as packaged: a theme component the theme here has unchanged has the same. */
  hash: string;
  /** The packaged components it renders (see needsOf). */
  needs: string[];
}

/** The identity facts of a package's components (see PackagedDefinition). */
export function packagedDefinitions(defs: readonly ComponentDefinition[]): PackagedDefinition[] {
  const byFile = new Map(defs.map((d) => [normalizePath(defFile(d)), d.id]));
  const packaged = new Set(defs.map((d) => d.id));
  // A component a slot names by its own ID is needed too: kept as the project's while that one lands as a copy, the
  // slot would name the project's version and refuse the copy.
  const named = (d: ComponentDefinition) =>
    Object.values(d.slots ?? {})
      .flatMap((decl) => (Array.isArray(decl?.componentIds) ? decl.componentIds : []))
      .filter((id) => id !== d.id && packaged.has(id));
  // A component its design places and its declared dependencies name too is one need, listed once.
  return defs.map((d) => ({
    id: d.id,
    owner: d.owner,
    kind: d.kind,
    name: d.name,
    hash: definitionHash(d),
    needs: [...new Set([...needsOf(d, byFile), ...named(d)])]
  }));
}

/**
 * The packaged theme components the project's theme has exactly as packaged (installed here or to install), and
 * whose every component they render is one of those too: one rendering a component that would land as a copy of its
 * own must land as a copy as well, or it would show this theme's version instead of the one it was packaged with.
 */
function reusedFromTheme(state: ProjectState, defs: readonly PackagedDefinition[]): Set<string> {
  const theme = siteTheme(state);
  const reused = new Set(
    defs
      .filter((def) => {
        if (def.owner !== 'theme') return false;
        const local = own(state.components, def.id) ?? theme.components.find((c) => c.id === def.id);
        return local?.owner === 'theme' && definitionHash(local) === def.hash;
      })
      .map((d) => d.id)
  );
  for (let changed = true; changed;) {
    changed = false;
    for (const def of defs) if (reused.has(def.id) && def.needs.some((d) => !reused.has(d))) changed = reused.delete(def.id);
  }
  return reused;
}

/** The packaged code components that would land in the project as its own: code the project does not already have. */
export function codeBrought(state: ProjectState, defs: readonly PackagedDefinition[]): PackagedDefinition[] {
  const reused = reusedFromTheme(state, defs);
  return defs.filter((d) => d.kind === 'code' && !reused.has(d.id));
}

/**
 * The code components an import would add to the project as its own: code the project does not already have, from its
 * theme or from an earlier import of the same code (#3468).
 */
export function importedCode(state: ProjectState, input: ComponentImport): ComponentDefinition[] {
  const { fromTheme, fromProject } = reusedDefinitions(state, input.pkg, input.replace, placedInside(input));
  return input.pkg.definitions.filter((d) => d.kind === 'code' && !fromTheme.has(d.id) && !fromProject.has(d.id));
}

// ---------------------------------------------------------------------------
// Identity across projects (#3468)
// ---------------------------------------------------------------------------

/** The component whose design an import places what it lands in, if any (see reusedDefinitions). */
const placedInside = (input: Pick<ComponentImport, 'place'>): string | undefined =>
  input.place?.owner.kind === 'component' ? input.place.owner.id : undefined;

/** What deciding which of a package's components a project already has reads of the package. */
export type PackageView = Pick<ComponentPackage, 'rootId' | 'definitions' | 'tokens' | 'images' | 'projectId'>;

/** What a fingerprint reads: components, the site styles they use, and the hash of each picture's bytes. */
interface FingerprintSource {
  definitions: readonly ComponentDefinition[];
  tokens: readonly PackageToken[];
  images: ReadonlyArray<{ id: string; hash: string }>;
}

/** The theme's own styles and components as the project a fingerprint is worked out for has them. */
interface ThemeHere {
  /** Whether the project's theme gives it this style, which then shows the theme's value there. */
  style(id: string, group: TokenGroup): boolean;
  /** Whether the project uses this theme component as its theme has it. */
  component(id: string): boolean;
}

/**
 * The fingerprint of a packaged component's content, which doesn't depend on IDs (#3468): a hash of it and every
 * component it renders, as `pkg` carries them. Components are named by the order they are first reached from it,
 * pictures by the hash of their bytes and the site's own styles by the values they carry; what only names a component
 * (its ID, name, file and provenance) is left out, and the order of its properties is kept. A theme style or component
 * the project has from its theme (`theme`) is named by its ID, as it shows the theme's there whatever the package says;
 * any other is taken as the package carries it, which is what would land. The same content carried by packages from
 * different projects gives the same fingerprint, whatever IDs either gave it. Undefined when `rootId` isn't in it.
 */
export function contentFingerprint(pkg: FingerprintSource, rootId: string, theme: ThemeHere): string | undefined {
  const defs = new Map(pkg.definitions.map((d) => [d.id, d]));
  if (!defs.has(rootId)) return undefined;
  const byFile = new Map(pkg.definitions.map((d) => [normalizePath(defFile(d)), d.id]));
  const images = new Map(pkg.images.map((i) => [i.id, i.hash]));
  const tokens = new Map(pkg.tokens.map((t) => [t.id, t]));
  const byVar = varIndex(pkg.tokens);
  // Each component reached, by its place in the order first reached; one that stays as it is, by its ID.
  const labels = new Map<string, string>();
  const order: ComponentDefinition[] = [];
  const reach = (id: string): string => {
    let label = labels.get(id);
    if (label === undefined) {
      const def = defs.get(id);
      label = !def || (def.owner === 'theme' && theme.component(id)) ? `=${id}` : `#${order.length}`;
      labels.set(id, label);
      if (def && label.startsWith('#')) order.push(def);
    }
    return label;
  };
  /** The components a definition names, in the order its content names them (its declared list last, as it is sorted by ID). */
  const named = (def: ComponentDefinition): string[] => {
    const nodes = def.tree?.nodes ?? {};
    const slots = def.slots ?? {};
    return [
      ...(def.kind === 'code' ? importedFiles(def.source ?? '', defFile(def)).flatMap((f) => (byFile.has(f) ? [byFile.get(f)!] : [])) : []),
      ...Object.keys(nodes)
        .sort()
        .flatMap((k) => (nodes[k]?.kind === 'instance' ? [(nodes[k] as Extract<GraphNode, { kind: 'instance' }>).definitionId] : [])),
      ...Object.keys(slots)
        .sort()
        .flatMap((k) => (Array.isArray(slots[k]?.componentIds) ? slots[k].componentIds! : [])),
      ...(typeof def.generatedFrom === 'string' ? [def.generatedFrom] : []),
      ...[...(def.dependencies ?? [])].sort()
    ];
  };
  reach(rootId);
  for (let i = 0; i < order.length; i++) named(order[i]).forEach(reach);
  // The site's own styles, and theme styles the project lacks, by what would land: labelled as first named.
  const styleLabels = new Map<string, string>();
  const styles: unknown[] = [];
  const styleValue = (value: unknown, group: TokenGroup): unknown => {
    const v = JSON.parse(canonical(value ?? null)) as unknown;
    const link = linkOf(v, group);
    if (link) return { token: style(link) ?? link };
    if (typeof v === 'string') return mapVars(v, byVar, style);
    if (isRecord(v)) {
      for (const [k, x] of Object.entries(v)) if (typeof x === 'string') v[k] = mapVars(x, byVar, style);
      if (isRecord(v.family) && typeof v.family.token === 'string') v.family = { token: style(v.family.token) ?? v.family.token };
    }
    return v;
  };
  function style(id: string): string | undefined {
    const t = tokens.get(id);
    if (!t || (!t.custom && theme.style(id, t.group))) return undefined;
    let label = styleLabels.get(id);
    if (label === undefined) {
      label = `${t.group}.fp${styleLabels.size}`;
      styleLabels.set(id, label);
      const at = styles.push(null) - 1;
      // As tokenFor lands it: a theme style or a text style following another by what it shows, any other by its value.
      const value = !t.custom || (t.group === 'text' && linkOf(t.value)) ? t.resolved : t.value;
      styles[at] = {
        group: t.group,
        value: styleValue(value, t.group),
        dark: typeof t.dark === 'string' ? mapVars(t.dark, byVar, style) : null
      };
    }
    return label;
  }
  // Code names the components it imports by file, and their parts by class names made from their IDs.
  const file = (label: string) => `fingerprint/${label.slice(1)}.svelte`;
  const moved = new Map<string, string>();
  const keys = new Map<string, string>();
  for (const [id, label] of labels) {
    const def = defs.get(id);
    if (!def) continue;
    const was = normalizePath(defFile(def));
    moved.set(was, label.startsWith('#') ? file(label) : was);
    if (label.startsWith('#')) keys.set(defKey(id), `fingerprint-${label.slice(1)}`);
  }
  const shapes = order.map((def) => {
    const d = clone(def);
    if (d.kind === 'code' && typeof d.source === 'string')
      d.source = relinkSource(d.source, defFile(def), file(reach(def.id)), moved, keys);
    for (const n of Object.values(d.tree?.nodes ?? {})) if (n?.kind === 'instance') n.definitionId = reach(n.definitionId);
    for (const decl of Object.values(d.slots ?? {}))
      if (Array.isArray(decl?.componentIds)) decl.componentIds = decl.componentIds.map(reach);
    if (Array.isArray(d.dependencies)) d.dependencies = d.dependencies.map(reach).sort();
    if (typeof d.generatedFrom === 'string') d.generatedFrom = reach(d.generatedFrom);
    mapAssetRefs(d, (asset) => `sha256-${images.get(asset) ?? asset}`);
    const { id: _id, name: _name, provenance: _provenance, sourcePath: _path, owner: _owner, ...content } = d;
    // The order of what is kept by name counts where it shows: the properties and their fields in the Inspector, the
    // slot a placement fills first, which variant axis wins when two style the same thing, and a part's variables.
    const namesIn = (v: unknown) => (isRecord(v) ? Object.keys(v) : []);
    const variables = Object.entries(def.parts ?? {}).flatMap(([k, p]) =>
      isRecord(p) && isRecord(p.variables) ? [[k, namesIn(p.variables)]] : []
    );
    const order = {
      properties: namesIn(def.properties),
      fields: Object.entries(def.properties ?? {}).map(([k, p]) => [k, namesIn(isRecord(p) ? p.fields : undefined)]),
      slots: namesIn(def.slots),
      axes: Object.entries(def.variantAxes ?? {}).map(([k, a]) => [k, namesIn(isRecord(a) ? a.options : undefined)]),
      ...(variables.length ? { variables } : {})
    };
    const shape = JSON.parse(canonical({ ...content, order })) as ComponentDefinition;
    mapTokenRefs(shape, byVar, style);
    return shape;
  });
  return `sha256:${sha256Hex(canonical({ components: shapes, styles }))}`;
}

/** In the project a package is made from, every theme style and theme component it names is its theme's. */
const THEME_HERE: ThemeHere = { style: () => true, component: () => true };

/**
 * The fingerprint a component of the project's own has now (see contentFingerprint), taken from the package exporting
 * it would make: with what only this project has (its links to its own pages, say) kept, so a change to that here
 * counts, unless `portable`, as its package carries it. Undefined for one no package could carry (one showing an image
 * no longer in the library, say).
 */
function fingerprintHere(state: ProjectState, defId: string, portable = false): string | undefined {
  try {
    const { pkg, images } = planComponentPackage(state, defId, undefined, { keepLinks: !portable });
    return contentFingerprint(
      { definitions: pkg.definitions, tokens: pkg.tokens, images: images.map((a) => ({ id: a.id, hash: a.hash })) },
      defId,
      THEME_HERE
    );
  } catch {
    return undefined;
  }
}

/** Each packaged component's fingerprint as the project `state` would take it, worked out once when first asked. */
function incomingFingerprints(
  state: ProjectState,
  pkg: FingerprintSource,
  fromTheme: ReadonlySet<string>
): (id: string) => string | undefined {
  const here = new Map(effectiveTokens(state).map((t) => [t.id, t.group]));
  const theme: ThemeHere = { style: (id, group) => here.get(id) === group, component: (id) => fromTheme.has(id) };
  const known = new Map<string, string | undefined>();
  return (id) => {
    if (!known.has(id)) {
      let fp: string | undefined;
      try {
        fp = contentFingerprint(pkg, id, theme);
      } catch {
        // A damaged component matches nothing: the import says what is wrong with it.
        fp = undefined;
      }
      known.set(id, fp);
    }
    return known.get(id);
  };
}

/** The components a project component names: what its design places, its slots take, it declares and its code imports. */
function namedHere(state: ProjectState): (id: string) => ReadonlySet<string> {
  const byFile = new Map(Object.values(state.components).map((d) => [normalizePath(defFile(d)), d.id]));
  const known = new Map<string, Set<string>>();
  return (id) => {
    let out = known.get(id);
    if (!out) {
      const d = own(state.components, id);
      out = new Set([
        ...(d?.kind === 'managed' && d.tree ? directDependencies(d) : []),
        ...(d?.dependencies ?? []),
        ...Object.values(d?.slots ?? {}).flatMap((s) => (Array.isArray(s?.componentIds) ? s.componentIds : [])),
        ...(d?.kind === 'code' ? importedFiles(d.source ?? '', defFile(d)).flatMap((f) => (byFile.has(f) ? [byFile.get(f)!] : [])) : [])
      ]);
      known.set(id, out);
    }
    return out;
  };
}

/**
 * Whether component `defId` renders `targetId`, however deep, as the engine's insertion check reads it (dependsOn in
 * apply): what its design places and what its code imports. What a slot only allows is not rendered.
 */
function renders(state: ProjectState, defId: string, targetId: string, seen = new Set<string>()): boolean {
  if (seen.has(defId)) return false;
  seen.add(defId);
  const def = own(state.components, defId);
  if (def?.kind === 'code')
    for (const other of Object.values(state.components))
      if (codeImports(state, def, other.id) && (other.id === targetId || renders(state, other.id, targetId, seen))) return true;
  const tree = def?.tree ?? (def?.provenance?.forkedFrom ? own(state.components, def.provenance.forkedFrom)?.tree : undefined);
  return Object.values(tree?.nodes ?? {}).some(
    (n) => n.kind === 'instance' && (n.definitionId === targetId || renders(state, n.definitionId, targetId, seen))
  );
}

/** What an import of a package leaves to what the project has already (see reusedDefinitions). */
export interface PackageReuse {
  /** Packaged theme components the project's theme has exactly as packaged, installed here or to install. */
  fromTheme: Set<string>;
  /** Packaged components the project has a component of its own for, by the ID of that one. */
  fromProject: Map<string, string>;
  /** Each packaged component's fingerprint as this project takes it (see contentFingerprint). */
  fingerprint: (id: string) => string | undefined;
}

/**
 * The packaged components an import of `pkg` uses what the project has for, rather than landing (#3468): a theme
 * component its theme has exactly as packaged (see reusedFromTheme), and a component of the project's own from the same
 * origin with the same content, changed on neither side since it was imported (its fingerprint now is the one it landed
 * with, and the package's is the one it was imported with) or the same as the package's now. Among several, one a
 * design reused with it places, then the one placed most often. One stays reused only while everything it needs is
 * reused too, as the very component it names here, so nothing reused places a component landing new or another than
 * the one reused for it. Two packaged components are never one here. `replacing`, the component an update replaces, is
 * never reused, nor is the package's own. `inside` is the component whose design the import places it in, which
 * nothing reused that the placed component renders may be or render: the placement would render itself.
 */
export function reusedDefinitions(state: ProjectState, pkg: PackageView, replacing?: string, inside?: string): PackageReuse {
  const packaged = packagedDefinitions(pkg.definitions);
  const needs = new Map(packaged.map((d) => [d.id, d.needs]));
  const fromTheme = reusedFromTheme(state, packaged);
  const fingerprint = incomingFingerprints(state, pkg, fromTheme);
  const fromProject = new Map<string, string>();
  const here = state.manifest.projectId;
  const mine = Object.values(state.components).filter((d) => d.owner === 'project' && d.category !== 'shell' && d.id !== replacing);
  if (!mine.length) return { fromTheme, fromProject, fingerprint };
  const now = new Map<string, string | undefined>();
  const fingerprintNow = (id: string, portable: boolean) => {
    const key = `${portable ? 'p' : 'h'}${id}`;
    if (!now.has(key)) now.set(key, fingerprintHere(state, id, portable));
    return now.get(key);
  };
  const same = (d: ComponentDefinition, incoming: string, packagedId: string) => {
    const p = d.provenance;
    // One this project made, or the very one this package was exported from: the same as its package would carry it
    // now, as what only this project has (a link to one of its pages) can't travel in any package.
    if ((!p?.importedFrom || (pkg.projectId === here && packagedId === d.id)) && fingerprintNow(d.id, true) === incoming) return true;
    // One imported here: changed on neither side since it landed, or the same as the package now, a link only this
    // project has counting as a change.
    const at = fingerprintNow(d.id, false);
    return at !== undefined && (at === incoming || (p?.importedHash === incoming && p.landedHash === at));
  };
  const named = namedHere(state);
  /** Whether a component here is `inside`, or renders it however deep. */
  const rendersInside = (id: string): boolean => inside !== undefined && (id === inside || renders(state, id, inside));
  const uses = new Map<string, number>();
  const used = (id: string) => (uses.has(id) ? uses.get(id)! : uses.set(id, instancesOf(state, id).length).get(id)!);
  // Designs before what they place, so each component can prefer the one a design reused with it places here.
  const order: string[] = [];
  const queue = [pkg.rootId];
  while (queue.length) {
    const id = queue.shift()!;
    if (order.includes(id) || !needs.has(id)) continue;
    order.push(id);
    queue.push(...needs.get(id)!);
  }
  for (const d of pkg.definitions) if (!order.includes(d.id)) order.push(d.id);
  const defs = new Map(pkg.definitions.map((d) => [d.id, d]));
  // What the placed component renders, however deep: only those could render the design it is placed in. What a slot
  // only allows is checked with the rest of what it names, below.
  const rendered = new Set<string>();
  if (inside !== undefined) {
    const byFile = new Map(pkg.definitions.map((d) => [normalizePath(defFile(d)), d.id]));
    const queue = [pkg.rootId];
    while (queue.length) {
      const id = queue.shift()!;
      const d = defs.get(id);
      if (!d || rendered.has(id)) continue;
      rendered.add(id);
      queue.push(...needsOf(d, byFile));
    }
  }
  for (const id of order) {
    const def = defs.get(id)!;
    if (fromTheme.has(id) || (replacing !== undefined && id === pkg.rootId)) continue;
    const origin = originOf(def, pkg.projectId);
    const taken = new Set(fromProject.values());
    const candidates =
      origin === undefined ? [] : mine.filter((d) => d.kind === def.kind && !taken.has(d.id) && originOf(d, here) === origin);
    const incoming = candidates.length ? fingerprint(id) : undefined;
    const matches =
      incoming === undefined ? [] : candidates.filter((d) => same(d, incoming, id) && !(rendered.has(id) && rendersInside(d.id)));
    if (!matches.length) continue;
    const placed = new Set(
      packaged.filter((p) => p.needs.includes(id) && fromProject.has(p.id)).flatMap((p) => [...named(fromProject.get(p.id)!)])
    );
    const rank = (d: ComponentDefinition) => (placed.has(d.id) ? 1 : 0);
    fromProject.set(
      id,
      [...matches].sort((a, b) => rank(b) - rank(a) || used(b.id) - used(a.id) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))[0].id
    );
  }
  for (let changed = true; changed;) {
    changed = false;
    for (const def of packaged) {
      const to = fromProject.get(def.id);
      if (to === undefined) continue;
      const names = named(to);
      if (def.needs.every((n) => names.has((fromTheme.has(n) ? n : fromProject.get(n)) ?? '\0'))) continue;
      fromProject.delete(def.id);
      changed = true;
    }
  }
  return { fromTheme, fromProject, fingerprint };
}

/**
 * The component of the project's own an import of `pkg` would use as it is, adding nothing (#3468): every component
 * the package carries is one the project has already, so nothing would land or be installed.
 */
export function reusedComponent(state: ProjectState, pkg: PackageView): ComponentDefinition | undefined {
  const { fromTheme, fromProject } = reusedDefinitions(state, pkg);
  const id = fromProject.get(pkg.rootId);
  if (
    id === undefined ||
    !pkg.definitions.every((d) => fromProject.has(d.id) || (fromTheme.has(d.id) && Object.hasOwn(state.components, d.id)))
  )
    return undefined;
  return own(state.components, id);
}

/** A package style's value and stand-in in the form its kind takes: text for most kinds, metrics for a text style. */
function tokenShapeOk(t: PackageToken): boolean {
  const literal = (v: unknown) =>
    t.group === 'text'
      ? isRecord(v) &&
        'family' in v &&
        TEXT_KEYS.every(
          (k) => v[k] === undefined || typeof v[k] === 'string' || typeof v[k] === 'number' || (k === 'family' && isRecord(v[k]))
        )
      : typeof v === 'string';
  // A text style may still follow another as a whole, as older sites stored it; it lands with the metrics it resolves to.
  const link = (v: unknown) => isRecord(v) && Object.keys(v).length === 1 && typeof v.token === 'string';
  // A dark colour is a colour's alone, with its links followed.
  const dark =
    t.dark === undefined || (t.group === 'color' && typeof t.dark === 'string' && !validateStyleValue('color', normalizeColorText(t.dark)));
  // The site grid's styles are named for the grid and filed with the page widths and spacing sizes (#4899); its count
  // is a count of its own, never a link.
  // Both are the theme's, never a project's own.
  const named =
    t.id === GRID_COLUMNS
      ? !t.custom && t.group === 'container' && gridColumnsValue(t.value) !== null && gridColumnsValue(t.resolved) !== null
      : t.id === GRID_GUTTER
        ? !t.custom && t.group === 'space'
        : t.id.startsWith(`${t.group}.`);
  return named && (literal(t.value) || link(t.value)) && literal(t.resolved) && dark;
}

/**
 * What the author chose here for the component an import updates (#2204), carried into its new version `next`: the
 * components of an earlier import of the package that placements hold in a slot, which the slot still takes beside the
 * ones this import brings, so the content stays where it is. `origins` says where each packaged component came from.
 */
function keepSlotChoices(
  state: ProjectState,
  was: ComponentDefinition,
  next: ComponentDefinition,
  ids: ReadonlyMap<string, string>,
  origins: ReadonlyMap<string, string>
) {
  const origin = (id: string) => {
    const d = own(state.components, id);
    return d ? originOf(d, state.manifest.projectId) : undefined;
  };
  const from = new Map([...ids].map(([source, to]) => [to, source]));
  for (const [slot, decl] of Object.entries(next.slots ?? {})) {
    const earlier = own(was.slots ?? {}, slot)?.componentIds;
    if (!Array.isArray(decl.componentIds) || !Array.isArray(earlier)) continue;
    const sources = new Set(decl.componentIds.map((c) => from.get(c) ?? c));
    const came = new Set([...sources].flatMap((c) => (origins.has(c) ? [origins.get(c)!] : [])));
    const used = placedInSlot(state, was.id, slot);
    // Named by the package as the component it is here, or as one that came from where it did.
    const kept = earlier.filter((c) => !decl.componentIds!.includes(c) && used.has(c) && (sources.has(c) || came.has(origin(c) ?? '')));
    if (kept.length) decl.componentIds = [...decl.componentIds, ...kept];
  }
}

/** The components placed directly in `slot` of each placement of `defId`. */
function placedInSlot(state: ProjectState, defId: string, slot: string): Set<string> {
  const out = new Set<string>();
  for (const { node, owner } of instancesOf(state, defId)) {
    const nodes = getTree(state, owner).nodes;
    for (const id of node.slots?.[slot] ?? []) {
      const child = own(nodes, id);
      if (child?.kind === 'instance') out.add(child.definitionId);
    }
  }
  return out;
}

/** Whether a component renders a contact form, however deep, among the definitions `lookup` finds. */
function placesForm(def: ComponentDefinition, lookup: (id: string) => ComponentDefinition | undefined, seen = new Set<string>()): boolean {
  if (sendsFormMessages(def)) return true;
  if (seen.has(def.id)) return false;
  seen.add(def.id);
  // What its design places, and what its code imports.
  const inner = [
    ...Object.values(def.tree?.nodes ?? {}).flatMap((n) => (n.kind === 'instance' ? [n.definitionId] : [])),
    ...(def.dependencies ?? [])
  ];
  return inner.some((id) => {
    const d = lookup(id);
    return !!d && placesForm(d, lookup, seen);
  });
}

/**
 * Whether an update would touch a contact form: where a form sends visitors' messages is the author's to set here, and a
 * package never brings it, so a component either version of which places a form is imported as a copy, never updated.
 */
function updateTouchesForm(
  state: ProjectState,
  target: ComponentDefinition,
  pkg: Pick<ComponentPackage, 'rootId' | 'definitions'>
): boolean {
  const packaged = new Map(pkg.definitions.map((d) => [d.id, d]));
  const root = packaged.get(pkg.rootId);
  return (
    placesForm(target, (id) => own(state.components, id)) ||
    (!!root && placesForm(root, (id) => packaged.get(id) ?? own(state.components, id)))
  );
}

/**
 * The project component an import of `pkg` could update in place rather than land beside (#2204): a managed design of
 * the project's own, for a package whose component is one too, from the same origin (the component the package was
 * exported from, or one an earlier import of the same component landed as), whatever either is called now. Among
 * several, the one placed most often. None where the import would use one as it is, the same on either side (#3468),
 * nor for a component of the same name from elsewhere, which lands beside it under a name of its own.
 */
export function updatableComponent(state: ProjectState, pkg: PackageView): ComponentDefinition | undefined {
  const root = pkg.definitions.find((d) => d.id === pkg.rootId);
  if (!root || root.kind !== 'managed' || root.owner !== 'project') return undefined;
  if (reusedDefinitions(state, pkg).fromProject.has(pkg.rootId)) return undefined;
  const origin = originOf(root, pkg.projectId);
  if (origin === undefined) return undefined;
  const same = Object.values(state.components).filter(
    (d) =>
      d.owner === 'project' &&
      d.kind === 'managed' &&
      !!d.tree &&
      d.category !== 'shell' &&
      originOf(d, state.manifest.projectId) === origin
  );
  const eligible = same.filter((d) => !updateTouchesForm(state, d, pkg));
  if (!eligible.length) return undefined;
  const uses = (d: ComponentDefinition) => instancesOf(state, d.id).length;
  return [...eligible].sort((a, b) => uses(b) - uses(a) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))[0];
}

/**
 * Land a package's components in the project: each gets an identity of its own here, except one the project already
 * has (see reusedDefinitions): a theme component the project's theme has exactly as packaged, which is installed from
 * the theme, and a component of the project's own from the same origin with the same content, which is used as it is
 * (#3468). One landing new beside another of the same name gets a name of its own ("Pricing card 2"), and records where
 * it came from and its fingerprint, as packaged and as it landed. Styles the theme here also has are used as they are here; the site's own styles are reused when this
 * project has the same one, and made otherwise (under a new name when the name is taken by a different style); a theme
 * style this project's theme lacks becomes a style of the site's own with the value it had. Every image points at the
 * library record the main process stored its bytes as, which must still be in the library. With `replace`, the
 * package's component updates that project component instead (see replaceDefinition), keeping its name, and the
 * components it places land as above. Returns the imported component's ID here and every packaged definition's.
 */
export function importComponentPackage(state: ProjectState, input: ComponentImport, helpers: ImportHelpers): OpResult {
  const { pkg } = input;
  const defs = pkg.definitions.map(clone);
  const inPackage = new Set(defs.map((d) => d.id));
  for (const def of defs) checkShape(def, inPackage);
  // Identities: what the project has already is used as it is; every other one is a new component.
  const { fromTheme, fromProject, fingerprint } = reusedDefinitions(state, pkg, input.replace, placedInside(input));
  const target = input.replace === undefined ? undefined : own(state.components, input.replace);
  if (input.replace !== undefined) {
    if (input.place) fail('A component package placed as it is imported never updates a component in place.');
    const root = defs.find((d) => d.id === pkg.rootId);
    if (!target || target.owner !== 'project' || target.kind !== 'managed' || !target.tree || target.category === 'shell')
      fail('The component to update is no longer in this project. Import the package again.');
    if (!root || root.kind !== 'managed' || fromTheme.has(root.id))
      fail(
        `${quoted(root?.name ?? 'The component')} isn’t a design of a project’s own, so it can’t update ${quoted(target!.name)}. Import it as a separate copy.`
      );
    if (updateTouchesForm(state, target!, pkg))
      fail(
        `${quoted(target!.name)} or its new version places a contact form, whose messages only this project decides where to send, so it can't be updated in place. Import it as a separate copy.`
      );
  }
  const ids = new Map<string, string>();
  const keys = new Map<string, string>();
  const moved = new Map<string, string>();
  const fileOf = new Map<string, string>();
  const takenIds = new Set(Object.keys(state.components));
  const takenFiles = new Set(Object.values(state.components).map((d) => defFile(d).toLowerCase()));
  const packagedFiles = new Set<string>();
  const imported: ComponentDefinition[] = [];
  for (const def of defs) {
    // Two components naming one file would land as one: the package can't say which an import of it means.
    const was = normalizePath(defFile(def));
    if (packagedFiles.has(was))
      fail(`The package has two components saved as the same file ("${was.split('/').pop()}"), so it can't be imported.`);
    packagedFiles.add(was);
    if (fromTheme.has(def.id)) {
      ids.set(def.id, def.id);
      // Kept where it is, but an importer that moves imports it from its own new place.
      moved.set(was, was);
      continue;
    }
    const same = fromProject.get(def.id);
    if (same !== undefined) {
      // The project's own, used as it is: what lands names it by its ID and file here.
      ids.set(def.id, same);
      keys.set(defKey(def.id), defKey(same));
      moved.set(was, defFile(state.components[same]));
      continue;
    }
    if (target && def.id === pkg.rootId) {
      // The component it updates keeps its ID, and so its file.
      ids.set(def.id, target.id);
      keys.set(defKey(def.id), defKey(target.id));
      moved.set(was, defFile(target));
      imported.push(def);
      continue;
    }
    let id: string;
    let file: string;
    do {
      id = `${def.kind === 'code' ? 'code' : 'proj'}.${slugify(def.name) || 'component'}-${newId('x', 5).slice(2)}`;
      file =
        def.kind === 'code'
          ? `${CUSTOM_DIR}/${pascal(def.name)}-${id.slice(-5).replace(/[^A-Za-z0-9]/g, '')}.svelte`
          : defFile({ ...def, id, sourcePath: undefined });
    } while (takenIds.has(id) || takenFiles.has(file.toLowerCase()));
    takenIds.add(id);
    takenFiles.add(file.toLowerCase());
    ids.set(def.id, id);
    keys.set(defKey(def.id), defKey(id));
    moved.set(was, file);
    fileOf.set(def.id, file);
    imported.push(def);
  }
  const installs = defs.filter((d) => fromTheme.has(d.id) && !Object.hasOwn(state.components, d.id));
  // Images: each is the library record the main process stored it as, still here as the picture packaged.
  for (const img of pkg.images) {
    const asset = own(input.images, img.id);
    const rec = asset ? own(state.assets.assets, asset) : undefined;
    if (!rec || rec.kind !== 'image' || rec.hash !== img.hash)
      fail(`The image ${quoted(img.name)} is no longer in this project's library as it was packaged. Import the component again.`);
  }
  // Site styles, decided as they are first needed, so a style only another (already here) would have followed is not made.
  const tokens = new Map(pkg.tokens.map((t) => [t.id, t]));
  const here = new Map(effectiveTokens(state).map((t) => [t.id, t]));
  const reserved = new Set([...here.keys(), ...pkg.tokens.filter((t) => t.custom && !here.has(t.id)).map((t) => t.id)]);
  const tokenIds = new Map<string, string>();
  const created: string[] = [];
  const visiting = new Set<string>();
  const byVar = varIndex(pkg.tokens);
  // Visitors here see a dark palette: a style of the site's own stands for the package's only when it looks the same in both.
  const dual = hasDarkPalette(state.tokens);
  /** Styles of this site's own used as they are, whose dark colour differs from the package's (said after the import). */
  const keptDark = new Set<string>();
  // A name taken here, or kept for one of the package's own styles that is free here, is never given to another.
  const freeId = (base: string) => {
    let id = base;
    for (let i = 2; reserved.has(id); i++) id = `${base}-${i}`;
    reserved.add(id);
    return id;
  };
  const same = (existing: TokenDef | undefined, group: TokenGroup, value: unknown) =>
    !!existing && existing.group === group && canonical(existing.value) === canonical(value);
  /** Colours this import made, by their name here, whose dark colour lands once every style is decided (see landDark). */
  const darkToLand = new Map<string, PackageToken>();
  /**
   * A package colour's dark colour, the style variables in its CSS pointed at what they became here: undefined when it
   * has none, null when one names a style of the package's not decided yet. Only `land` decides those: one may follow
   * this colour back in light, which is no loop, as each palette is checked alone.
   */
  const darkCss = (t: PackageToken, how: 'look' | 'land'): string | null | undefined => {
    if (t.dark === undefined) return undefined;
    let unknown = false;
    const css = mapVars(normalizeColorText(t.dark), byVar, (ref) => {
      // Looking decides nothing, so knows only a style this site has under its own name: one the package doesn't
      // describe, or a theme style this site's theme has too (see tokenFor).
      const pkgStyle = tokens.get(ref);
      const as = here.get(ref);
      const kept = as && (!pkgStyle || (!pkgStyle.custom && as.group === pkgStyle.group)) ? ref : undefined;
      const to = tokenIds.get(ref) ?? (how === 'land' ? tokenFor(ref, t.label) : kept);
      if (to === undefined) unknown = true;
      return to;
    });
    return unknown ? null : css;
  };
  /** The colour a style shows here in the dark palette, links followed. */
  const darkHere = (value: unknown): string | null => {
    const link = linkOf(value, 'color');
    return link ? resolvedCss(effectiveTokens(state, 'dark'), link) : typeof value === 'string' ? value : null;
  };
  /**
   * Whether this site's colour `id` shows in the dark palette what the package's would where it lands: its own dark
   * colour, or else its light `value` (pointed at the styles here) followed through this site's dark palette.
   */
  const sameDark = (id: string, value: unknown, dark: string | null | undefined) => {
    if (dark === null) return false;
    const mine = resolvedCss(effectiveTokens(state, 'dark'), id);
    return mine !== null && mine === (dark ?? darkHere(value));
  };
  /** This site's styles named `base` or a numbered name after it ("color.custom-sea-2"), in order. */
  const numbered = (base: string): string[] => {
    const re = new RegExp(`^${base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:-(\\d+))?$`);
    return [...here.keys()]
      .flatMap((k) => {
        const m = re.exec(k);
        return m ? [{ k, n: m[1] ? Number(m[1]) : 1 }] : [];
      })
      .sort((x, y) => x.n - y.n)
      .map((x) => x.k);
  };
  /**
   * The style of this site's own that stands for the package's `t` with `value` (and `dark`), among `base` and the
   * numbered names after it: one that looks the same in both palettes. On a site with one palette, one that looks the
   * same in light will do (one that also does in dark first), keeping its own dark colour, which is said after the
   * import. A package style never takes the name of another style the package brings, a style of the site's own in it
   * never one another package style took, and none one this import made that has yet to get its dark colour.
   */
  const lookalike = (base: string, t: PackageToken, value: unknown, dark: string | null | undefined): string | undefined => {
    const taken = new Set(tokenIds.values());
    let light: string | undefined;
    for (const at of numbered(base)) {
      if (darkToLand.has(at) || (at !== t.id && tokens.has(at)) || (t.custom && at !== t.id && taken.has(at))) continue;
      if (!same(here.get(at), t.group, value)) continue;
      if (t.group !== 'color' || sameDark(at, value, dark)) return at;
      light ??= at;
    }
    if (dual || !light) return undefined;
    if (dark !== undefined) keptDark.add(t.label);
    return light;
  };
  const make = (t: PackageToken, id: string, value: unknown) => {
    if (state.tokens.custom.length >= MAX_CUSTOM_TOKENS)
      fail(`Importing it would give the site more than ${MAX_CUSTOM_TOKENS} styles of its own. Remove some in Site styles first.`);
    const v =
      t.group === 'text' && isRecord(value)
        ? Object.fromEntries(TEXT_KEYS.filter((k) => value[k] !== undefined).map((k) => [k, value[k]]))
        : value;
    const def: TokenDef = {
      id,
      label: t.label,
      group: t.group,
      value: v as TokenValue,
      ...(t.description ? { description: t.description } : {})
    };
    state.tokens.custom.push(def);
    helpers.setToken(state, id, v);
    here.set(
      id,
      state.tokens.custom.find((c) => c.id === id)!
    );
    created.push(id);
    if (t.group === 'color' && t.dark !== undefined) darkToLand.set(id, t);
  };
  /**
   * Give each colour made here the package's dark colour, deciding the styles its CSS names (which may make more, with
   * dark colours of their own). A site with no dark palette yet keeps them for when it first has one (see darkPending).
   */
  const landDark = () => {
    for (let next = darkToLand.entries().next(); !next.done; next = darkToLand.entries().next()) {
      const [id, t] = next.value;
      const css = darkCss(t, 'land') as string;
      darkToLand.delete(id);
      const doc = state.tokens;
      if (!isRecord(doc.darkOverrides)) {
        doc.darkOverrides = {};
        if (!dual) doc.darkPending = true;
      }
      doc.darkOverrides[id] = css;
    }
  };
  /** A value with its links to other styles, and the style variables in its CSS, pointed at what they became here. */
  const relinked = (value: unknown, group: TokenGroup, by: string): unknown => {
    const v = clone(value);
    const link = linkOf(v, group);
    if (link) return { token: tokenFor(link, by) };
    const vars = (css: string) => mapVars(css, byVar, (ref) => tokenFor(ref, by));
    if (typeof v === 'string') return vars(v);
    if (isRecord(v)) {
      for (const [k, x] of Object.entries(v)) if (typeof x === 'string') v[k] = vars(x);
      if (isRecord(v.family) && typeof v.family.token === 'string') v.family = { token: tokenFor(v.family.token, by) };
    }
    return v;
  };
  const tokenFor = (id: string, by: string): string => {
    const known = tokenIds.get(id);
    if (known) return known;
    const t = tokens.get(id);
    if (!t) {
      // A style the package doesn't describe can only be one this project has too.
      if (here.has(id)) return id;
      fail(`${quoted(by)} uses the site style "${id}", which neither the package nor this project has.`);
    }
    if (!tokenShapeOk(t!)) fail(`The site style ${quoted(t!.label)} in the package is damaged.`);
    if (visiting.has(id)) fail(`The site style ${quoted(t!.label)} follows itself in a loop.`);
    visiting.add(id);
    const existing = here.get(id);
    let to: string;
    if (!t!.custom) {
      // The theme's own style: this site's version of it, or a look-alike of the site's own when its theme lacks it
      // (the same look-alike an earlier import made, under whichever name it took, when it still looks the same).
      if (existing && existing.group === t!.group) to = id;
      else if (id === GRID_COLUMNS)
        // A count has no look-alike to make among the page widths: the component reads a grid this site's theme lacks.
        fail(`${quoted(by)} uses the site's column count, which this site's theme does not define.`);
      else {
        const base = `${t!.group}.custom-${slugify(t!.label) || 'style'}`;
        const value = relinked(t!.resolved, t!.group, t!.label);
        const match = lookalike(base, t!, value, darkCss(t!, 'look'));
        if (match) to = match;
        else {
          to = freeId(base);
          make(t!, to, value);
        }
      }
    } else {
      const value = relinked(t!.group === 'text' && linkOf(t!.value) ? t!.resolved : t!.value, t!.group, t!.label);
      // The same style here under its name, or under a numbered one an earlier import of it took.
      const match = lookalike(id, t!, value, darkCss(t!, 'look'));
      if (match) to = match;
      else {
        // Free here: it keeps its name, which was kept for it. Taken by a different style: the next free name.
        to = existing ? freeId(id) : id;
        make(t!, to, value);
      }
    }
    visiting.delete(id);
    tokenIds.set(id, to);
    return to;
  };
  // Each definition as it lands: its identity, the components it uses, its styles and its images.
  const landed: ComponentDefinition[] = [];
  const names = new Set([...Object.values(state.components), ...installs].map((d) => nameKey(d.name)));
  for (const def of imported) {
    const id = ids.get(def.id)!;
    if (siteLinks(def, false))
      fail(`${quoted(def.name)} links to pages or documents of the site it came from, which this project doesn't have.`);
    mapTokenRefs(def, byVar, (ref) => tokenFor(ref, def.name));
    mapAssetRefs(def, (asset, asIcon) => {
      const to = own(input.images, asset) ?? fail(`${quoted(def.name)} shows an image the package doesn't include.`);
      if (asIcon && !isSvgIconAsset(own(state.assets.assets, to)))
        fail(`${quoted(def.name)} shows an icon the package carries as a picture that is not an SVG.`);
      return to;
    });
    for (const n of Object.values(def.tree?.nodes ?? {})) if (n.kind === 'instance') n.definitionId = ids.get(n.definitionId)!;
    // A slot naming a component the package brings names it by the ID it lands under; contract IDs stay as they are.
    for (const decl of Object.values(def.slots ?? {}))
      if (Array.isArray(decl.componentIds)) decl.componentIds = [...new Set(decl.componentIds.map((c) => ids.get(c) ?? c))];
    if (def.kind === 'code') {
      const file = fileOf.get(def.id)!;
      def.source = relinkSource(def.source ?? '', defFile(def), file, moved, keys);
      def.sourcePath = file;
      if (def.dependencies?.length) def.dependencies = [...new Set(def.dependencies.map((d) => ids.get(d)!))].sort();
      // The design a converted file was made by lands beside it under its new ID; one the package lacks names nothing.
      const design = typeof def.generatedFrom === 'string' ? ids.get(def.generatedFrom) : undefined;
      if (design) def.generatedFrom = design;
      else delete def.generatedFrom;
    } else {
      delete def.sourcePath;
      delete def.generatedFrom;
    }
    // Where it was copied from is another project's history: it names nothing here.
    const prov = def.provenance ?? {};
    const packaged = fingerprint(def.id);
    def.provenance = {
      ...(prov.pack ? { pack: prov.pack } : {}),
      ...(prov.packVersion ? { packVersion: prov.packVersion } : {}),
      ...(prov.componentId ? { componentId: prov.componentId } : {}),
      // Who made it is the package's word for a component new here; one it updates in place keeps who made it, or that
      // nobody said (#3461).
      ...(target && id === target.id
        ? target.provenance?.createdBy
          ? { createdBy: target.provenance.createdBy }
          : {}
        : { createdBy: prov.createdBy === 'ai' ? 'ai' : 'user' }),
      // Where it first came from, so importing a newer version can update it (#2204) and the same one again is it
      // (#3468), with its content as packaged. The component an update replaces keeps where it came from.
      ...((target && id === target.id ? originFields(target, state.manifest.projectId) : originFields(def, pkg.projectId)) ?? {}),
      ...(packaged ? { importedHash: packaged } : {})
    };
    def.id = id;
    // An update keeps the name the component has here, which may be one its author chose; one landing beside another
    // of the same name takes a name of its own.
    if (target && id === target.id) def.name = target.name;
    else def.name = numberedName(names, def.name);
    names.add(nameKey(def.name));
    def.owner = 'project';
    if (!(COMPONENT_CATEGORIES as readonly string[]).includes(def.category)) def.category = 'custom';
    landed.push(def);
  }
  landDark();
  // A form a package brings never sends visitors' messages to the package author's account. Every setting that decides
  // where (the form's own, and any property of a component around it that passes one on, however deep) is emptied, so
  // whoever imports it sets the service up here. Its Turnstile site key is that author's too, and goes the same way.
  // What it reuses of the project's own (and everything that places) is read here as it is, so a form one of them
  // places or passes on is found whatever lands around it.
  const reusedHere = [...new Set(fromProject.values())].flatMap((id) => {
    try {
      return packageClosure(state, id);
    } catch {
      return [state.components[id]];
    }
  });
  const all = [...landed, ...defs.filter((d) => fromTheme.has(d.id)), ...reusedHere];
  const destinations = new Map<string, Set<string>>();
  for (const d of all) if (sendsFormMessages(d)) destinations.set(d.id, new Set([...FORM_DESTINATIONS, TURNSTILE_PROP]));
  for (let changed = true; changed;) {
    changed = false;
    for (const d of all)
      for (const n of Object.values(d.tree?.nodes ?? {})) {
        if (n.kind !== 'instance') continue;
        for (const k of destinations.get(n.definitionId) ?? []) {
          const v = n.props?.[k];
          if (isRecord(v) && v.field !== undefined)
            fail(`${quoted(d.name)} passes a contact form's destination on from part of a property, which a package can't bring.`);
          if (!isRecord(v) || typeof v.$prop !== 'string' || !Object.hasOwn(d.properties, v.$prop)) continue;
          const mine = destinations.get(d.id) ?? new Set<string>();
          if (mine.has(v.$prop)) continue;
          destinations.set(d.id, mine.add(v.$prop));
          changed = true;
        }
      }
  }
  // Code decides in its source what it passes on: a package's code never places a form, or what passes one on.
  const guarded = new Set([...destinations.keys()].map((id) => defFile(all.find((d) => d.id === id)!)));
  for (const def of landed)
    if (def.kind === 'code' && !sendsFormMessages(def) && importedFiles(def.source ?? '', defFile(def)).some((f) => guarded.has(f)))
      fail(
        `The code of ${quoted(def.name)} places a contact form, which a package can't bring in code. Place the form in a design instead.`
      );
  for (const def of landed) {
    for (const k of destinations.get(def.id) ?? [])
      if (Object.hasOwn(def.properties, k) && 'default' in def.properties[k]) (def.properties[k] as { default: unknown }).default = '';
    for (const n of Object.values(def.tree?.nodes ?? {})) {
      if (n.kind !== 'instance') continue;
      for (const k of destinations.get(n.definitionId) ?? []) {
        const v = n.props?.[k];
        if (n.props && Object.hasOwn(n.props, k) && !(isRecord(v) && typeof v.$prop === 'string')) delete n.props[k];
      }
    }
  }
  const updated = target ? landed.find((d) => d.id === target.id) : undefined;
  if (target && updated)
    keepSlotChoices(
      state,
      target,
      updated,
      ids,
      new Map(
        pkg.definitions.flatMap((d) => {
          const o = originOf(d, pkg.projectId);
          return o === undefined ? [] : [[d.id, o] as const];
        })
      )
    );
  for (const def of installs) {
    const installed = installComponent(state, def.componentId);
    if (installed !== def.id) fail(`${quoted(def.name)} could not be installed from the theme.`);
  }
  // The components it places land first: the one it updates is moved to its new version with them in the project. One
  // of the package's that places it lands after, as its placements are made for the new version already.
  const placesTarget = (d: ComponentDefinition) =>
    !!target && Object.values(d.tree?.nodes ?? {}).some((n) => n.kind === 'instance' && n.definitionId === target.id);
  for (const def of landed) if (def.id !== target?.id && !placesTarget(def)) state.components[def.id] = def;
  if (updated) replaceDefinition(state, updated);
  for (const def of landed) if (def.id !== target?.id && placesTarget(def)) state.components[def.id] = def;
  // What each landed as, so a later import can tell whether it has changed here since (#3468).
  for (const def of landed) {
    const at = own(state.components, def.id);
    const now = at && fingerprintHere(state, def.id);
    if (at && now) at.provenance = { ...at.provenance, landedHash: now };
  }
  const kept = [...keptDark].map(quoted);
  const notes = kept.length
    ? [
        `This site’s own ${kept.length === 1 ? kept[0] : `${kept.slice(0, -1).join(', ')} and ${kept.at(-1)}`} ${kept.length === 1 ? 'is' : 'are'} used as ${kept.length === 1 ? 'it is' : 'they are'}, so the dark ${kept.length === 1 ? 'color' : 'colors'} from the project the component came from ${kept.length === 1 ? 'was' : 'were'} left out.`
      ]
    : [];
  return {
    definitionId: ids.get(pkg.rootId),
    definitionIds: pkg.definitions.map((d) => ids.get(d.id)),
    tokenIds: created,
    guarded: [...destinations.keys()],
    ...(updated ? { updated: true } : {}),
    ...(fromProject.has(pkg.rootId) ? { reused: true } : {}),
    ...(notes.length ? { notes } : {})
  };
}
