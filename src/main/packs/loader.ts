/**
 * Loading theme packs from disk: the releases shipped in the app's resources, those a person put in `userData/packs`,
 * and those in the development folders a launch names (dev-packs.ts). Each folder holds one release (`pack.json` and the files it lists). A pack is only data, so
 * loading one reads and checks files and never runs anything in it. A pack that fails any check is refused
 * whole, with a reason a person can act on, and the rest still load.
 */
import { validateRoute } from '@shared/routes';
import { promises as fs, type Stats } from 'node:fs';
import { basename, join } from 'node:path';
import type { ComponentDefinition, GraphNode, ProjectState } from '@shared/types';
import { LIST_FEEDS, SCHEMA_VERSION, conditionRef, isBinding, isStateRef, slotChildren } from '@shared/types';
import { slotDecl, slotDeclProblem, slotFill } from '@engine/slots';
import { BUNDLED_PACK_IDS, PACK_MANIFEST, previewFiles, type PackManifest, type ThemePack } from '@catalogue/pack';
import { keptReleaseFolders } from './install-recovery';
import { PACK_SIGNATURE, trustedPackKeys } from './signing';
import { sha256Hex } from '@shared/sha256';
import {
  BUNDLED_SAMPLE_LICENSE,
  CONTENT_REF_RE,
  COVER_SCALE,
  COVER_VIEWPORTS,
  coverPixels,
  type CoverViewport,
  type PackNode,
  type PackTree,
  type SiteKit
} from '@catalogue/content';
import { codeAxisProblems, variantIdsValid } from '@shared/variants';
import { propBindingSchema } from '@shared/bindings';
import { sampleDefaultProblem } from '@shared/sample-defaults';
import { copyFieldsProblems } from '@shared/copy-fields';
import { outlineProblems } from '@shared/section-outline';
import { shownWhenProblems } from '@shared/shown-when';
import { propRuleProblems } from '@shared/prop-rules';
import { paintProblems } from '@shared/section-paint';
import { clippedPicturesProblems } from '@shared/hover-presets';
import { rebuildReviewProblems } from '@engine/rebuild-review';
import { handlesProblems, partVariablesProblems } from '@shared/part-variables';
import { publishedProblem } from '@shared/table-cells';
import { isCarouselTrack } from '@engine/card-links';
import { bindingProblem, bindingSites, boundSchema, shopifyDefaultProblem, styleBindingSites } from '@engine/schema';
import { hasStylePropRef, styleBindingProblem, tokenVarNames } from '@shared/styles';
import { designHasMedia } from '@engine/design-styles';
import { slotIdent } from '@shared/component-names';
import {
  MAX_UI_STATES,
  dividerProblem,
  overlayProblem,
  stateEnterProblem,
  repeatFilterProblem,
  stateActionProblem,
  stateRefProblem,
  uiStateProblem
} from '@engine/schema';
import { inOrder, packManifestProblems } from '../codecheck-offload';
import type { PackFileSource } from './files';
import { plainPath, type ListedFile, type PackProblem } from './verify';
import { THREAD_BYTE_BUDGET, ThreadTaskError, type ThreadPool } from '../thread-pool';
import { readRegularBytes } from '../regular-file';
import type { ThreadTask } from '../thread-protocol';
import packManifest from '../thread-tasks/pack-manifest';
import packFiles from '../thread-tasks/pack-files';
import type { PackRefusal } from '@shared/api';
import { perf } from '../perf';
import { dataAttributesTreeProblem, opaqueDataAttributes } from '@shared/data-attributes';
import { GRID_COLUMNS, GRID_GUTTER, gridColumnsError, gridColumnsValue } from '@shared/site-grid';

/**
 * Whether a component property starts a token on the site's column count: its own default as a token property, or, at
 * any depth of an object's or list's fields, a token field's default or a value any default above gives it (`given`).
 */
function namesCount(prop: unknown, given: unknown[] = []): boolean {
  if (!prop || typeof prop !== 'object') return false;
  const p = prop as { type?: unknown; default?: unknown; fields?: unknown };
  const values = [p.default, ...given];
  if (p.type === 'token') return values.some((v) => !!v && typeof v === 'object' && (v as { token?: unknown }).token === GRID_COLUMNS);
  if (!p.fields || typeof p.fields !== 'object') return false;
  // An object's value, or each item of a list's.
  const rows = values
    .flatMap((v) => (Array.isArray(v) ? v : [v]))
    .filter((r): r is Record<string, unknown> => !!r && typeof r === 'object');
  return Object.entries(p.fields as Record<string, unknown>).some(([k, f]) =>
    namesCount(
      f,
      rows.map((r) => r[k])
    )
  );
}

/**
 * A folder of releases, and what its releases are: the app's own (`bundled`: committed to this repository, which a
 * checkout loads), a theme author's build output named at launch (`dev`), trusted as the app's own for that launch, or
 * installed by the person (`user`), SiteOrigin's own when it carries a valid SiteOrigin release signature.
 */
export interface PackRoot {
  dir: string;
  source: 'bundled' | 'dev' | 'user';
}

export type { PackRefusal };

export interface LoadedPack {
  pack: ThemePack;
  files: Map<string, PackFileSource>;
}

/**
 * The file in an installed release's folder that says how it was installed (ThemePack.installOrigin, #4989): written by
 * the installer after it has dropped every file the manifest doesn't list, so a release can never bring its own. It is
 * a dot-name outside the release's files (PACK_FILE_RE), so the manifest, its digest and its signature never see it.
 */
export const INSTALL_ORIGIN_FILE = '.install-origin';

/**
 * How an installed release in `dir` was installed, as its record says; undefined when it has none it can read. Read only
 * when a scan loads the themes folder (scanOne), never when the installer checks a staged archive, whose own copy of
 * the record is about to be replaced.
 */
async function installOriginOf(dir: string): Promise<ThemePack['installOrigin']> {
  const text = await readRegularBytes(join(dir, INSTALL_ORIGIN_FILE), 64).then(
    (b) => b.toString('utf8').trim(),
    () => ''
  );
  return text === 'catalog' || text === 'file' ? text : undefined;
}

export const LIMITS = {
  manifestBytes: 16 * 1024 * 1024,
  /**
   * How deep pack.json's objects and lists nest, and how many values it holds (verify.ts jsonShapeProblem): what its
   * parse builds in a task thread's capped memory. Foundation nests 18 deep and holds about 39,000.
   */
  manifestDepth: 128,
  manifestMarks: 500_000,
  files: 4096,
  fontBytes: 4 * 1024 * 1024,
  previewBytes: 512 * 1024,
  mediaBytes: 2 * 1024 * 1024,
  packBytes: 256 * 1024 * 1024
};

/** Licenses that allow the components and fonts to be copied into, and published with, a person's website. */
const licenseAllowed = (license: string) => COMPONENT_LICENSES.has(license);
const COMPONENT_LICENSES = new Set([
  'MIT-0',
  'GPL-3.0-or-later',
  'GPL-3.0-only',
  'GPL-2.0-or-later',
  'LGPL-3.0-or-later',
  'MPL-2.0',
  'Apache-2.0',
  'MIT',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'ISC',
  'CC0-1.0',
  'Unlicense'
]);
const FONT_LICENSES = new Set(['OFL-1.1', 'Apache-2.0', 'MIT', 'CC0-1.0', 'Unlicense', 'UFL-1.0']);
/** Licenses that let a sample picture be published in the websites made with it (`LicenseRef-…` for a named grant). */
const MEDIA_LICENSE = /^(CC0-1\.0|CC-BY-4\.0|CC-BY-SA-4\.0|MIT-0|Unlicense|LicenseRef-[A-Za-z0-9.-]{1,60})$/;

export class Refused extends Error {}
const refuse = (reason: string): never => {
  throw new Refused(reason);
};

/**
 * CSS a pack writes into every site unchanged: no other stylesheets, no remote or local resources, no markup. An
 * image written inline (`url("data:image/…")`, a small icon, say) loads nothing, so it is allowed.
 */
function checkCss(css: string, where: string) {
  if (/<\/?\s*(style|script)/i.test(css)) refuse(`${where} contains markup.`);
  // Read as a browser would. Strings and comments are found together, left to right: "/*" inside a string starts no
  // comment, and text inside either (even the word url()) loads nothing. An escaped letter ("\\75 rl(") is the letter.
  // An inline image is found the same way, as one url() holding one plain string, so it can never start inside a
  // string or comment, or reach past its own closing bracket; one written any other way is still refused.
  const plain = css
    .replace(
      /(url\(\s*(?:"data:image\/[^"\\\n\r\f]*"|'data:image\/[^'\\\n\r\f]*')\s*\))|(\\[\s\S])|("(?:[^"\\\n]|\\[\s\S])*"?|'(?:[^'\\\n]|\\[\s\S])*'?)|\/\*[\s\S]*?(?:\*\/|$)/g,
      (_, inline: string | undefined, esc: string | undefined, str: string | undefined) => (inline ? ' ' : (esc ?? (str ? '""' : ' ')))
    )
    .replace(/\\([0-9a-fA-F]{1,6})[ \t\n\r\f]?/g, (_, hex: string) => String.fromCodePoint(Math.min(parseInt(hex, 16), 0x10ffff) || 0xfffd))
    .replace(/\\(.)/gs, '$1');
  if (/@import/i.test(plain)) refuse(`${where} imports another stylesheet (@import), which packs may not do.`);
  if (/url\s*\(|image-set\s*\(|expression\s*\(|javascript:|(?<![\w-])behavior\s*:|-moz-binding/i.test(plain))
    refuse(`${where} loads a resource (url() or similar), which packs may not do.`);
}

/** Every reference inside a managed definition's tree points at something the definition has. */
/** Node, part and slot IDs become class names and attributes in generated source, so only plain ones are allowed. */
const SAFE_ID = /^[A-Za-z0-9_][A-Za-z0-9_-]{0,63}$/;

/**
 * What a code section declares about its own markup, each refused when it names what the section can't show
 * (docs/themes.md, "What a section declares about its code"): the copy a live session's Copy Editor may change
 * (`copyFields`), what the Markdown copies read (`outline`), when its marked text shows for Find and Replace and
 * Project health (`shownWhen`), and how it paints its text and which of its pictures sit in a clipping frame for the
 * element contrast check and Zoom image (`paint`, `clippedPictures`), and whether Make it my own can rebuild it
 * (`rebuildReview`). A new declaration adds its check here.
 */
const SECTION_DECLARATIONS: ReadonlyArray<(def: ComponentDefinition) => string[]> = [
  copyFieldsProblems,
  outlineProblems,
  shownWhenProblems,
  paintProblems,
  clippedPicturesProblems,
  rebuildReviewProblems
];

function checkTree(def: ComponentDefinition) {
  const where = `Component ${def.componentId}`;
  const nodes = def.tree!.nodes;
  // A look's rule on a list or a slot would style nothing either: it renders no element of its own.
  for (const a of Object.values(def.variantAxes ?? {}))
    for (const o of Object.values(a.options ?? {}))
      for (const id of Object.keys(o.styles ?? {})) {
        const kind = Object.hasOwn(nodes, id) ? (nodes[id] as GraphNode | null)?.kind : undefined;
        if (kind === 'repeat' || kind === 'slot')
          refuse(
            `${where}: a look styles node "${id}", a ${kind === 'repeat' ? 'list' : 'slot'}, which renders no element of its own. Style the element around it or inside it.`
          );
      }
  for (const [id, n] of Object.entries(nodes)) {
    if (!SAFE_ID.test(id)) refuse(`${where}: the element ID "${id.slice(0, 40)}" may only use letters, digits, "-" and "_".`);
    if (n.id !== id) refuse(`${where}: node "${id}" is stored under another ID.`);
    // Style presets are a project's own (#5388): a theme's content has none to link.
    if (Object.hasOwn(n, 'stylePresets')) refuse(`${where}: node "${id}" links style presets, which only a project has.`);
    // A carousel mark the generator would ignore is refused, as project validation reports it.
    if ((n as { carousel?: unknown }).carousel !== undefined && !isCarouselTrack(n))
      refuse(`${where}: node "${id}" is marked as a carousel, which only a bulleted list (ul) that is not itself a link can be.`);
    const slot = (n as { slot?: unknown }).slot;
    if (slot !== undefined && (typeof slot !== 'string' || !SAFE_ID.test(slot)))
      refuse(`${where}: node "${id}" has an unusable slot name.`);
    const divider = dividerProblem(n as GraphNode);
    if (divider) refuse(`${where}: node "${id}" ${divider}`);
    const attrs = dataAttributesTreeProblem(n as GraphNode);
    if (attrs) refuse(`${where}: node "${id}" has data attributes that can’t be written. ${attrs}`);
    // A list or a slot renders no element of its own, so styles on one would show nowhere, as project validation reports.
    const structural = (n as GraphNode).kind === 'repeat' || (n as GraphNode).kind === 'slot';
    if (structural && Object.hasOwn(n, 'styles'))
      refuse(
        `${where}: node "${id}" is a ${(n as GraphNode).kind === 'repeat' ? 'list' : 'slot'}, which renders no element of its own, so it cannot have styles. Style the element around it or inside it.`
      );
    // A slot's fallback content is listed as its children, as an element's are.
    const kids = (n as { children?: unknown }).children;
    if (kids !== undefined && (!Array.isArray(kids) || kids.some((c) => typeof c !== 'string')))
      refuse(`${where}: node "${id}" lists its children in something other than a list of element IDs.`);
    for (const child of (kids as string[] | undefined) ?? [])
      if (!nodes[child]) refuse(`${where}: node "${id}" lists a child "${child}" that does not exist.`);
    // Bindings sit in a node's own fields, in its conditions, and in the properties it gives a nested component.
    const inst =
      (n as GraphNode).kind === 'instance'
        ? (n as GraphNode & { props?: Record<string, unknown>; variants?: Record<string, unknown>; slots?: Record<string, unknown> })
        : undefined;
    const values = [
      ...Object.values(n),
      conditionRef((n as GraphNode).when),
      conditionRef((n as GraphNode).unless),
      ...Object.values(inst?.props ?? {}),
      ...Object.values(inst?.variants ?? {})
    ];
    for (const v of values) {
      if (isBinding(v) && '$prop' in v && !(v.$prop in def.properties))
        refuse(`${where}: node "${id}" uses the property "${v.$prop}", which the component does not have.`);
      if (isBinding(v) && '$prop' in v && v.field !== undefined && !propBindingSchema(def.properties, v))
        refuse(
          `${where}: node "${id}" uses the field "${String(v.field).slice(0, 40)}" of "${v.$prop}", which is not a field of that property.`
        );
      if (isBinding(v) && '$item' in v && !boundSchema(def, id, v))
        refuse(
          `${where}: node "${id}" uses the item field "${String(v.$item).slice(0, 40)}", which the list it repeats over does not have.`
        );
    }
    // A slot's content is elements of the same design.
    if (inst)
      for (const ids of Object.values(inst.slots ?? {}))
        for (const c of Array.isArray(ids) ? ids : [])
          if (!nodes[c]) refuse(`${where}: node "${id}" puts "${String(c).slice(0, 40)}" in a slot, which does not exist.`);
    // UI state is read by conditions (checked as the project checks them) and nested variant axes, and changed by
    // buttons; nothing else reads it.
    const holdsState = (v: unknown) => JSON.stringify(v ?? null).includes('"$state"');
    for (const field of ['when', 'unless'] as const) {
      const c = n[field];
      const ref = conditionRef(c);
      if (!ref && holdsState(c))
        refuse(`${where}: node "${id}" has a ${field} condition that is neither UI state nor a comparison of it with one value.`);
      if (!isStateRef(ref)) continue;
      const problem =
        typeof ref.$state === 'string'
          ? stateRefProblem({} as ProjectState, def, { node: n, field, comparison: c === ref ? undefined : (c as never) }, ref)
          : 'reads UI state without naming it.';
      if (problem) refuse(`${where}: node "${id}" ${problem}`);
    }
    for (const [key, v] of Object.entries(n)) {
      if (key === 'when' || key === 'unless' || !v || typeof v !== 'object' || !Object.hasOwn(v, '$state')) continue;
      refuse(
        `${where}: node "${id}" reads UI state as its ${key.slice(0, 40)}; only conditions and the variants of a nested component read UI state.`
      );
    }
    if (n.kind === 'instance' && Object.values(n.props).some(holdsState))
      refuse(`${where}: node "${id}" gives a nested component UI state as a property; only conditions and variants read UI state.`);
    for (const v of Object.values((n as { variants?: Record<string, unknown> }).variants ?? {})) {
      if (!v || typeof v !== 'object' || !Object.hasOwn(v, '$state')) continue;
      const name = isStateRef(v) ? v.$state : undefined;
      const declared = typeof name === 'string' && def.state && Object.hasOwn(def.state, name) ? def.state[name] : undefined;
      if (declared?.type !== 'enum')
        refuse(`${where}: node "${id}" takes a variant from UI state that is not a choice the component declares.`);
    }
    if (Object.hasOwn(n, 'stateAction')) {
      const problem = n.kind === 'link' ? stateActionProblem(def, n.stateAction, n.id) : 'changes UI state, which only a button can.';
      if (problem) refuse(`${where}: node "${id}" ${problem}`);
    }
    if (Object.hasOwn(n, 'filter')) {
      const problem = n.kind === 'repeat' ? repeatFilterProblem(def, n) : 'has a category filter, which only a repeat can.';
      if (problem) refuse(`${where}: node "${id}" ${problem}`);
    }
    const overlay = overlayProblem(def, n);
    if (overlay) refuse(`${where}: node "${id}" ${overlay}`);
    const enter = stateEnterProblem(def, n);
    if (enter) refuse(`${where}: node "${id}" ${enter}`);
  }
  for (const id of def.tree!.rootIds) if (!nodes[id]) refuse(`${where}: its root "${id}" does not exist.`);
  // Every element is reached once from the roots: no element inside itself, and none in two places.
  const seen = new Set<string>();
  const walk = (id: string, path: Set<string>) => {
    if (path.has(id)) refuse(`${where}: element "${id}" contains itself.`);
    if (seen.has(id)) refuse(`${where}: element "${id}" is placed twice.`);
    seen.add(id);
    const inner = new Set(path).add(id);
    const n = nodes[id] as GraphNode & { children?: string[] };
    // Content a design puts in a nested component's slot is inside that placement.
    const slotted = n.kind === 'instance' ? Object.values(n.slots ?? {}).flatMap((ids) => (Array.isArray(ids) ? ids : [])) : [];
    for (const child of [...(n.children ?? []), ...slotted]) walk(child, inner);
  };
  for (const id of def.tree!.rootIds) walk(id, new Set());
  for (const [pid, part] of Object.entries(def.parts))
    if (!nodes[part.nodeId]) refuse(`${where}: part "${pid}" refers to an element that does not exist.`);
  // A style that follows a property must fit it, as node.setStyle and project validation require (theme designs are
  // checked only here); a nested placement's part or item never follows one.
  for (const site of styleBindingSites(def)) {
    const problem = styleBindingProblem(def, site.node, site.property, { $prop: site.prop });
    if (problem)
      refuse(`${where}: node "${site.nodeId}" has a ${site.property} style that follows "${site.prop.slice(0, 40)}": ${problem}`);
  }
  for (const [id, n] of Object.entries(nodes)) {
    if (n.kind !== 'instance') continue;
    const items = Object.values(n.itemOverrides ?? {}).flatMap((e) =>
      e && typeof e === 'object' && e.items && typeof e.items === 'object' ? Object.values(e.items) : []
    );
    if ([...Object.values(n.overrides ?? {}), ...items].some((rs) => hasStylePropRef(rs as never)))
      refuse(
        `${where}: node "${id}" styles a nested component's part to follow a property, which only an element of the design itself can.`
      );
  }
}

async function checkComponents(m: PackManifest, source: PackRoot['source'], reviewed: ReadonlySet<string>, signed = false) {
  const ids = new Set<string>();
  // Its code held to its manifests (below), asked for together so the compile workers share them (#4280), read in turn:
  // only code the pack may bring, so a pack refused for its code sets the workers nothing to do. A signed release is
  // held to them here too: signing (scripts/packs/sopack.ts) relies on this check, as a committed release relies on its build's.
  const code =
    source === 'bundled'
      ? []
      : m.components.filter(
          (d) =>
            d.kind === 'code' &&
            typeof d.source === 'string' &&
            d.source.trim() &&
            !(source === 'user' && !signed && !reviewed.has(d.source))
        );
  const manifestChecks = new Map(inOrder(code, (d) => packManifestProblems([d])).map((read, i) => [code[i], read]));
  for (const def of m.components) {
    const where = `Component ${def.componentId}`;
    if (def.schemaVersion !== SCHEMA_VERSION)
      refuse(`${where} is written for document schema ${def.schemaVersion}; this app reads ${SCHEMA_VERSION}.`);
    if (def.id !== `${m.id}.${def.componentId}`)
      refuse(`${where} has the ID "${def.id}"; a component of the ${m.id} pack must be "${m.id}.${def.componentId}".`);
    if (ids.has(def.componentId!)) refuse(`${where} is listed twice.`);
    ids.add(def.componentId!);
    if (!variantIdsValid(def))
      refuse(`${where} has a variant or option ID that is not allowed (letters and digits, starting with a letter).`);
    // Code takes each axis through the property its manifest names for it.
    const axisProblem = codeAxisProblems(def)[0];
    if (axisProblem) refuse(`${where}: ${axisProblem.message}`);
    // Its properties' rules and conditional defaults name what it has, in no circle (#4531).
    const ruleProblem = propRuleProblems(def)[0];
    if (ruleProblem) refuse(`${where}: ${ruleProblem.message}`);
    // Its parts' variables are its own CSS custom properties, each a number it bounds, and each handle is bound to one.
    const variableProblem = [...partVariablesProblems(def), ...handlesProblems(def)][0];
    if (variableProblem) refuse(`${where}: ${variableProblem}`);
    // A pack has no library of its own: a background image would name a picture no project it installs into has.
    if (def.kind === 'managed' && designHasMedia(def))
      refuse(`${where} sets a background image, which can only name a picture in a project's own library.`);
    for (const [name, p] of Object.entries(def.properties)) {
      const prop = p as {
        type: string;
        fields?: unknown;
        default?: unknown;
        options?: unknown;
        tokenGroup?: unknown;
        bindingKind?: unknown;
        sampleDefault?: unknown;
        published?: unknown;
        feed?: unknown;
      };
      // A computed list fills itself from a feed this version has: a collection's entries.
      if (prop.type === 'list' && prop.feed !== undefined && !(LIST_FEEDS as readonly unknown[]).includes(prop.feed))
        refuse(
          `${where}: the list property "${name}" fills itself from ${JSON.stringify(prop.feed)?.slice(0, 40)}, which this app does not have. A computed list's feed is ${LIST_FEEDS.map((f) => `"${f}"`).join(' or ')}.`
        );
      // A mark of sample content (shared/sample-defaults.ts) is kept as written, so it must be one the app reads.
      const sample = sampleDefaultProblem(prop);
      if (sample) refuse(`${where}: the property "${name}" is marked wrongly: ${sample}.`);
      // So is a table's mark that it shows the whole table (TableProp.published).
      const published = publishedProblem(prop, true);
      if (published) refuse(`${where}: the property "${name}" is marked wrongly: ${published}.`);
      const isRecord = (v: unknown) => !!v && typeof v === 'object' && !Array.isArray(v);
      if (prop.type === 'list' && (!isRecord(prop.fields) || !Array.isArray(prop.default)))
        refuse(`${where}: the list property "${name}" has no fields or no default items.`);
      // A token names its group and starts on a token; every field of a list or object is a typed value with a default.
      const tokenOk = (t: { tokenGroup?: unknown; default?: unknown }) =>
        typeof t.tokenGroup === 'string' && isRecord(t.default) && typeof (t.default as { token?: unknown }).token === 'string';
      if (prop.type === 'object' && (!isRecord(prop.fields) || !Object.keys(prop.fields as object).length || !isRecord(prop.default)))
        refuse(`${where}: the object property "${name}" has no fields or no default.`);
      if (prop.type === 'token' && !tokenOk(prop)) refuse(`${where}: the token property "${name}" has no token group or no default token.`);
      // Nor does any take the site's column count, at whatever depth of a list or object (#4899).
      if (namesCount(prop))
        refuse(`${where}: the property "${name}" starts on the site's column count, which is no size a property can take.`);
      // A Shopify property says what it takes, and starts with nothing: a pack knows no project's store.
      const shopifyOk = (t: { bindingKind?: unknown; default?: unknown }) =>
        (t.bindingKind === 'product' || t.bindingKind === 'collection') && t.default === null;
      if (prop.type === 'shopify' && !shopifyOk(prop))
        refuse(`${where}: the Shopify property "${name}" names neither products nor collections, or has a default.`);
      if ((prop.type === 'object' || prop.type === 'list') && isRecord(prop.fields))
        for (const [f, field] of Object.entries(prop.fields as Record<string, unknown>)) {
          const r = field as { type?: unknown; default?: unknown; tokenGroup?: unknown };
          if (
            !isRecord(field) ||
            typeof r.type !== 'string' ||
            r.default === undefined ||
            (r.type === 'token' && !tokenOk(r)) ||
            (r.type === 'shopify' && !shopifyOk(r))
          )
            refuse(`${where}: the field "${f}" of "${name}" has no type or no default.`);
          if (r.type === 'enum' && !Array.isArray((field as { options?: unknown }).options))
            refuse(`${where}: the choice field "${f}" of "${name}" has no options.`);
          const fieldSample = sampleDefaultProblem(field as { type?: unknown; sampleDefault?: unknown }, true);
          if (fieldSample) refuse(`${where}: the field "${f}" of "${name}" is marked wrongly: ${fieldSample}.`);
          const fieldPublished = publishedProblem(field as { type?: unknown; published?: unknown }, true, true);
          if (fieldPublished) refuse(`${where}: the field "${f}" of "${name}" is marked wrongly: ${fieldPublished}.`);
        }
      // Nor does a list's or an object's own default choose one for a field.
      const chosen =
        (prop.type === 'object' || prop.type === 'list') && isRecord(prop.fields) ? shopifyDefaultProblem(p, prop.default) : null;
      if (chosen) refuse(`${where}: the property "${name}" starts with one store's choice: ${chosen}.`);
      if (prop.type === 'enum' && !Array.isArray(prop.options)) refuse(`${where}: the choice property "${name}" has no options.`);
    }
    for (const problems of SECTION_DECLARATIONS) {
      const problem = problems(def)[0];
      if (problem) refuse(`${where}: ${problem}`);
    }
    if (def.state !== undefined) {
      if (def.kind !== 'managed' || !def.state || typeof def.state !== 'object' || Array.isArray(def.state))
        refuse(`${where} declares UI state that only a managed design can use.`);
      if (Object.keys(def.state).length > MAX_UI_STATES) refuse(`${where} declares more than ${MAX_UI_STATES} UI state variables.`);
      for (const [name, decl] of Object.entries(def.state)) {
        const problem = uiStateProblem(def, name, decl);
        if (problem) refuse(`${where}: ${problem}`);
      }
    }
    const idents = new Map<string, string>();
    for (const slot of Object.keys(def.slots ?? {})) {
      if (!SAFE_ID.test(slot)) refuse(`${where}: the slot name "${slot.slice(0, 40)}" is not allowed.`);
      // Each slot becomes a generated identifier; two that become the same one would not compile.
      const ident = slotIdent(slot);
      if (idents.has(ident)) refuse(`${where}: the slots "${idents.get(ident)}" and "${slot}" would generate the same name.`);
      idents.set(ident, slot);
      // A contract the project could not read would decide nothing once installed: the slot would take anything.
      const problem = slotDeclProblem(def.slots![slot]);
      if (problem) refuse(`${where}: the slot "${slot}" ${problem}.`);
    }
    if (def.provenance?.pack !== m.id || def.provenance?.packVersion !== m.version || def.provenance?.componentId !== def.componentId)
      refuse(`${where} says it comes from another pack or version.`);
    if (!licenseAllowed(def.license ?? ''))
      refuse(`${where} has the license "${def.license}", which does not allow it to be published in websites.`);
    if ('sourcePath' in def) refuse(`${where} names a source file; a pack's code is stored in the pack itself.`);
    if (def.kind === 'managed') {
      if (!def.tree) refuse(`${where} has no elements.`);
      checkTree(def);
    } else {
      if (typeof def.source !== 'string' || !def.source.trim()) refuse(`${where} is a code component without code.`);
      // Code runs in the preview's Node process, which no policy check can sandbox. An installed pack may reuse code
      // the app itself ships, exactly as it ships it, and otherwise brings data only: its components are managed.
      // A release signed by a publisher this app trusts (signing.ts) may bring code of its own, and so may one in a
      // development folder the launch named (dev-packs.ts).
      if (source === 'user' && !signed && !reviewed.has(def.source!))
        refuse(
          `${where} has code of its own, which an installed pack may not bring. Make it a managed component, or reuse a code component SiteOrigin Studio ships, unchanged.`
        );
      // Reused code under a manifest of the pack's own must take exactly what that manifest declares (a bundled pack's
      // code is held to its manifest when the pack is built; a development build may not have been, so it is here).
      if (source !== 'bundled') {
        const disagree = await (manifestChecks.get(def) ?? (() => packManifestProblems([def])))();
        if (disagree.length) refuse(disagree[0]);
      }
    }
  }
  // A component that places another of the pack's components keeps to the slot contracts of the one it places.
  const pack = { components: Object.fromEntries(m.components.map((c) => [c.id, c])) } as unknown as ProjectState;
  for (const def of m.components) {
    if (def.kind !== 'managed' || !def.tree) continue;
    const deps = new Set(def.dependencies ?? []);
    for (const dep of deps)
      if (!Object.hasOwn(pack.components, dep)) refuse(`Component ${def.componentId} depends on "${dep}", which the pack does not have.`);
    // Every binding fits what it is bound to, as project validation checks it, so a theme's section never brings a
    // binding the project then refuses (#4312): a property of a type the field cannot show, one passed to a nested
    // component that takes another, a compared value it never holds, a choice whose options the field cannot take.
    for (const site of bindingSites(def)) {
      if (isStateRef(site.binding) || '$entry' in site.binding) continue;
      const schema = boundSchema(def, site.node.id, site.binding);
      const problem = schema ? bindingProblem(pack, site, schema) : null;
      if (problem) refuse(`Component ${def.componentId}: node "${site.node.id}" ${problem}`);
    }
    for (const [id, n] of Object.entries(def.tree.nodes)) {
      if (n.kind !== 'instance') continue;
      // Placing a component installs it with what it names as dependencies, and nothing else.
      if (n.definitionId !== def.id && !deps.has(n.definitionId))
        refuse(
          `Component ${def.componentId}: node "${id}" places "${n.definitionId}", which the component does not list among its dependencies.`
        );
      for (const slot of Object.keys(n.slots ?? {})) {
        const decl = slotDecl(pack, n, slot);
        const target = pack.components[n.definitionId];
        // Content for a slot the placed component lacks, or not written as a list, would never show.
        if ((target && !decl) || !Array.isArray(n.slots![slot]))
          refuse(`Component ${def.componentId}: node "${id}" puts content in "${slot}", which its component does not have as a slot.`);
        if (!decl) continue;
        const fill = slotFill(pack, def.tree, slotChildren(n, slot), decl, def);
        if (fill.refused || (decl.max !== undefined && fill.count > decl.max))
          refuse(`Component ${def.componentId}: node "${id}" puts content in the "${slot}" slot that its component does not take.`);
      }
    }
  }
}

/**
 * A site kit's covers: each of its pages on every one of COVER_VIEWPORTS, once, at that screen's size drawn at a whole
 * density up to COVER_SCALE (coverPixels, #5210), and nothing else, in the kit's own style and in each other of the
 * theme's style `variations` it has covers in (#5133), so a picker that shows a kit's covers in a style has a whole
 * set of them or none.
 */
function checkCovers(kit: SiteKit, where: string, variations: ReadonlySet<string>): void {
  const keys = new Set(kit.pages.map((p) => p.key));
  const seen = new Set<string>();
  const styles = new Set<string | undefined>([undefined]);
  for (const c of kit.covers ?? []) {
    if (!keys.has(c.page)) refuse(`${where} has a cover of the page "${c.page}", which the kit does not have.`);
    const style = c.variation === undefined ? '' : ` in the style variation "${c.variation}"`;
    if (c.variation !== undefined) {
      if (!variations.has(c.variation))
        refuse(`${where}'s cover of the page "${c.page}" is drawn in the style variation "${c.variation}", which the pack does not have.`);
      if (c.variation === kit.variation)
        refuse(`${where}'s cover of the page "${c.page}" names the kit's own style variation "${c.variation}": its own covers name none.`);
      styles.add(c.variation);
    }
    const sizes = Array.from({ length: COVER_SCALE }, (_, i) => coverPixels(c.viewport, i + 1));
    if (!sizes.some((size) => c.width === size.width && c.height === size.height))
      refuse(
        `${where}'s ${c.viewport} cover of the page "${c.page}"${style} is ${c.width}×${c.height}; a ${c.viewport} cover is ${sizes.map((size) => `${size.width}×${size.height}`).join(' or ')}.`
      );
    if (!c.file.startsWith('covers/') || !c.file.endsWith('.webp'))
      refuse(`${where}'s cover of the page "${c.page}"${style} names ${c.file}, which is not a .webp image in the covers folder.`);
    const key = `${c.variation ?? ''}\n${c.page}\n${c.viewport}`;
    if (seen.has(key)) refuse(`${where} has two ${c.viewport} covers of the page "${c.page}"${style}.`);
    seen.add(key);
  }
  for (const variation of styles)
    for (const p of kit.pages)
      for (const viewport of Object.keys(COVER_VIEWPORTS) as CoverViewport[])
        if (!seen.has(`${variation ?? ''}\n${p.key}\n${viewport}`))
          refuse(
            variation === undefined
              ? `${where} has covers, but none of the page "${p.key}" on a ${viewport} screen.`
              : `${where} has covers in the style variation "${variation}", but none of the page "${p.key}" on a ${viewport} screen in it.`
          );
}

/**
 * The theme's content refers only to what the pack has: its components (by ID in the pack, never a project's
 * definition), its layouts, variations and sample pictures, and (in a kit) the kit's own pages. Every tree reaches each
 * of its nodes once. What a placement's values hold is checked when it is placed, as any edit is.
 */
/**
 * Each plain-HTML check a release records (ThemePack.staticHtml) names code it ships, as it ships it: a record that
 * does not is a broken build, refused whatever the release's source. Whether the generator takes the record's word is
 * decided where it reads it (attestsStaticHtml).
 */
function checkStaticHtml(m: PackManifest) {
  for (const [componentId, row] of Object.entries(m.staticHtml ?? {})) {
    const def = m.components.find((c) => c.componentId === componentId);
    if (def?.kind !== 'code' || typeof def.source !== 'string')
      return refuse(`The pack records a plain-HTML check of ${componentId}, which is not one of its code components.`);
    if (sha256Hex(def.source) !== row.shipped)
      refuse(`The pack records a plain-HTML check of ${componentId} for code other than the code it ships.`);
  }
}

function checkContent(m: PackManifest, firstParty: boolean) {
  const componentIds = new Set(m.components.map((c) => c.componentId));
  const mediaIds = new Set((m.media ?? []).map((x) => x.id));
  const unique = (kind: string, ids: string[]) => {
    const seen = new Set<string>();
    for (const id of ids) {
      if (seen.has(id)) refuse(`Two ${kind} have the ID "${id}".`);
      seen.add(id);
    }
  };
  unique(
    'page layouts',
    (m.pageLayouts ?? []).map((x) => x.id)
  );
  unique(
    'patterns',
    (m.patterns ?? []).map((x) => x.id)
  );
  unique(
    'site kits',
    (m.siteKits ?? []).map((x) => x.id)
  );
  unique(
    'style variations',
    (m.styleVariations ?? []).map((x) => x.id)
  );
  unique(
    'collection layouts',
    (m.collectionLayouts ?? []).map((x) => x.id)
  );
  unique(
    'sample pictures',
    (m.media ?? []).map((x) => x.id)
  );
  unique(
    'site styles',
    m.tokens.map((t) => t.id)
  );
  // Nor two that write the same custom property, the later overwriting the earlier on the page.
  const varOf = new Map<string, string>();
  for (const t of m.tokens)
    for (const name of tokenVarNames([t])) {
      const other = varOf.get(name);
      if (other !== undefined && other !== t.id) refuse(`The site styles "${other}" and "${t.id}" both write ${name}.`);
      varOf.set(name, t.id);
    }
  const tokenIds = new Set(m.tokens.map((t) => t.id));
  // The site's column count is a whole number in range (#4899), whatever a theme or its variation gives it, written as
  // the editor writes it; no other style follows it, as no size is a count. A theme that leaves it out is drawn on the
  // editor's own count.
  const countProblem = (v: unknown, label: string) => {
    const canonical = gridColumnsValue(v);
    if (canonical === null) return gridColumnsError(v, label);
    return canonical === v ? null : `"${String(v)}" is a column count for ${label} written another way: write it as ${canonical}.`;
  };
  const followsCount = (v: unknown) => !!v && typeof v === 'object' && (v as { token?: unknown }).token === GRID_COLUMNS;
  const columns = m.tokens.find((t) => t.id === GRID_COLUMNS);
  if (columns) {
    if (columns.group !== 'container') refuse(`The theme files ${GRID_COLUMNS} with its ${columns.group} styles; it is a page width.`);
    const problem = countProblem(columns.value, columns.label);
    if (problem) refuse(problem);
  }
  for (const t of m.tokens)
    if (followsCount(t.value))
      refuse(`The site style ${t.label} follows the site's column count, which is a number of columns, not a size.`);
  const gutter = m.tokens.find((t) => t.id === GRID_GUTTER);
  if (gutter && gutter.group !== 'space') refuse(`The theme files ${GRID_GUTTER} with its ${gutter.group} styles; it is a spacing size.`);
  const refs = (where: string, v: unknown, pages?: ReadonlySet<string>, collections?: ReadonlySet<string>) => {
    if (typeof v === 'string') {
      const r = CONTENT_REF_RE.exec(v);
      if (r?.[1] === 'media' && !mediaIds.has(r[2])) refuse(`${where} shows the sample picture "${r[2]}", which the pack does not have.`);
      if (r?.[1] === 'page' && pages && !pages.has(r[2])) refuse(`${where} links to the page "${r[2]}", which the kit does not have.`);
      if (r?.[1] === 'collection' && collections && !collections.has(r[2]))
        refuse(`${where} names the collection "${r[2]}", which the kit does not make.`);
      return;
    }
    if (Array.isArray(v)) return v.forEach((x) => refs(where, x, pages, collections));
    if (v && typeof v === 'object')
      for (const [k, x] of Object.entries(v)) if (!opaqueDataAttributes(v, k)) refs(where, x, pages, collections);
  };
  const tree = (where: string, t: PackTree, pages?: ReadonlySet<string>, collections?: ReadonlySet<string>) => {
    const seen = new Set<string>();
    const visit = (id: string) => {
      if (seen.has(id)) refuse(`${where}: node "${id}" is placed twice.`);
      const n = Object.hasOwn(t.nodes, id) ? (t.nodes[id] as PackNode) : refuse(`${where}: node "${id}" does not exist.`);
      seen.add(id);
      if (n.id !== id) refuse(`${where}: node "${id}" is stored under another ID.`);
      if (Object.hasOwn(n, 'stylePresets')) refuse(`${where}: node "${id}" links style presets, which only a project has.`);
      if (n.kind === 'instance') {
        if (Object.hasOwn(n, 'definitionId'))
          refuse(`${where}: node "${id}" names a project definition; theme content names components by their ID in the pack.`);
        if (
          typeof (n as { componentId?: unknown }).componentId !== 'string' ||
          !componentIds.has((n as { componentId: string }).componentId)
        )
          refuse(`${where}: node "${id}" places "${String((n as { componentId?: unknown }).componentId)}", which the pack does not have.`);
      }
      const divider = dividerProblem(n as unknown as GraphNode);
      if (divider) refuse(`${where}: node "${id}" ${divider}`);
      const attrs = dataAttributesTreeProblem(n as unknown as GraphNode);
      if (attrs) refuse(`${where}: node "${id}" has data attributes that can’t be written. ${attrs}`);
      const kids: unknown[] =
        n.kind === 'instance'
          ? Object.values((n as { slots?: Record<string, unknown> }).slots ?? {}).flatMap((l) => (Array.isArray(l) ? l : [l]))
          : ((n as { children?: unknown[] }).children ?? []);
      for (const k of kids) {
        if (typeof k !== 'string') refuse(`${where}: node "${id}" lists a child that is not a node ID.`);
        visit(k as string);
      }
    };
    t.rootIds.forEach(visit);
    for (const id of Object.keys(t.nodes)) if (!seen.has(id)) refuse(`${where}: node "${id}" is not placed anywhere.`);
    refs(where, t.nodes, pages, collections);
  };
  for (const l of m.pageLayouts ?? []) tree(`Page layout ${l.name}`, l.tree);
  for (const p of m.patterns ?? []) {
    if (!p.tree.rootIds.length) refuse(`Pattern ${p.name} has nothing in it.`);
    tree(`Pattern ${p.name}`, p.tree);
  }
  for (const l of m.collectionLayouts ?? []) tree(`Collection layout ${l.name}`, l.tree);
  for (const v of m.styleVariations ?? [])
    for (const id of Object.keys(v.tokens)) {
      if (!tokenIds.has(id)) refuse(`Style variation ${v.name} sets "${id}", which the pack does not define.`);
      const problem = id === GRID_COLUMNS ? countProblem(v.tokens[id], `style variation ${v.name}`) : null;
      if (problem) refuse(problem);
      if (followsCount(v.tokens[id]))
        refuse(`Style variation ${v.name} has "${id}" follow the site's column count, which is a number of columns, not a size.`);
    }
  const layouts = new Set((m.pageLayouts ?? []).map((l) => l.id));
  const variations = new Set((m.styleVariations ?? []).map((v) => v.id));
  const collectionLayouts = new Map((m.collectionLayouts ?? []).map((l) => [l.id, l]));
  for (const kit of m.siteKits ?? []) {
    const where = `Site kit ${kit.name}`;
    const keys = new Set<string>();
    for (const p of kit.pages) {
      if (keys.has(p.key)) refuse(`${where} has two pages with the key "${p.key}".`);
      keys.add(p.key);
    }
    if (kit.pages.filter((p) => p.route === '/').length !== 1) refuse(`${where} needs exactly one page at "/", its Home page.`);
    const routes = new Set<string>();
    for (const p of kit.pages) {
      const problem = validateRoute(p.route);
      if (problem) refuse(`${where}: the page "${p.key}" has the address ${p.route}: ${problem}`);
      if (routes.has(p.route.toLowerCase())) refuse(`${where} has two pages at ${p.route}.`);
      routes.add(p.route.toLowerCase());
    }
    if (kit.variation && !variations.has(kit.variation))
      refuse(`${where} uses the style variation "${kit.variation}", which the pack does not have.`);
    const collections = new Set((kit.collections ?? []).map((c) => c.key));
    // A collection is made in order, so its settings and entries name only those made before it, and itself.
    const before = new Set<string>();
    for (const c of kit.collections ?? []) {
      before.add(c.key);
      for (const [field, target] of [
        ['entryLayout', 'entry'],
        ['archiveLayout', 'archive']
      ] as const) {
        const id = c[field];
        if (id && collectionLayouts.get(id)?.target !== target)
          refuse(`${where}: the collection "${c.key}" uses the ${target} layout "${id}", which the pack does not have.`);
      }
      refs(`${where}: the collection "${c.key}"`, c, keys, new Set(before));
    }
    tree(`${where}: its header`, kit.header, keys, collections);
    tree(`${where}: its footer`, kit.footer, keys, collections);
    for (const p of kit.pages) {
      if (!p.layout === !p.tree) refuse(`${where}: the page "${p.key}" needs a layout or sections of its own (one of them).`);
      if (p.layout && !layouts.has(p.layout))
        refuse(`${where}: the page "${p.key}" uses the page layout "${p.layout}", which the pack does not have.`);
      if (p.tree) tree(`${where}: the page "${p.key}"`, p.tree, keys, collections);
    }
    if (kit.covers) checkCovers(kit, where, variations);
    // Its sample shop's pictures are the theme's own (#5045): drawn offline into its covers, and left out with the
    // theme's other pictures when a site is made without them.
    if (kit.shopSamples) {
      const images = [
        ...(kit.shopSamples.collections ?? []).flatMap((c) => (c.image ? [c.image] : [])),
        ...(kit.shopSamples.products ?? []).flatMap((p) => p.images ?? [])
      ];
      for (const img of images) {
        const named = 'assetId' in img ? img.assetId : img.url;
        if (!('assetId' in img) || CONTENT_REF_RE.exec(img.assetId)?.[1] !== 'media')
          refuse(`${where}: its sample shop shows "${named}", which is not one of the pack's pictures (@media:<id>).`);
      }
      refs(`${where}: its sample shop`, kit.shopSamples);
    }
  }
  for (const d of [
    m.defaults?.siteKit && !(m.siteKits ?? []).some((k) => k.id === m.defaults!.siteKit) ? `site kit "${m.defaults.siteKit}"` : '',
    m.defaults?.entryLayout && collectionLayouts.get(m.defaults.entryLayout)?.target !== 'entry'
      ? `entry layout "${m.defaults.entryLayout}"`
      : ''
  ])
    if (d) refuse(`The pack's defaults name the ${d}, which it does not have.`);
  for (const x of m.media ?? []) {
    if (x.file !== `media/${x.id}.webp`) refuse(`The sample picture ${x.id} must be the file media/${x.id}.webp.`);
    if (!MEDIA_LICENSE.test(x.license))
      refuse(`The sample picture ${x.id} has the license "${x.license}", which does not allow it to be published in websites.`);
    // One public-domain notice covers every first-party theme's pictures, so it stays true only while each is in it.
    if (firstParty && x.license !== BUNDLED_SAMPLE_LICENSE)
      refuse(
        `The sample picture ${x.id} has the license "${x.license}", but a SiteOrigin theme dedicates its sample pictures to the public domain (${BUNDLED_SAMPLE_LICENSE}).`
      );
  }
}

/** A path that is a real folder or file, never a link to somewhere else. */
async function plain(abs: string, kind: 'dir' | 'file'): Promise<Stats> {
  const st = await plainPath(abs, kind);
  return typeof st === 'string' ? refuse(st) : st;
}

/**
 * Where loadPackDir runs its checks of a release's bytes (verify.ts): on the app's task threads once the main process
 * names them at launch (app/themes.ts), and otherwise in this thread, as tests and scripts run it.
 */
export interface PackThreads {
  run: ThreadPool['run'];
  /** End the threads with nothing left to do: a scan is over, and they would only hold memory until their idle time. */
  trim(): void;
}

let threads: PackThreads | null = null;

/** Check releases on these threads from now on; null checks them in this thread again. */
export function usePackThreads(next: PackThreads | null): void {
  threads = next;
}

/** Run a pack task (thread-tasks/) on the task threads, holding up to `bytes` of their memory, or else here. */
async function runPackTask<I, O>(name: string, task: ThreadTask<I, O>, input: I, bytes: number): Promise<O> {
  if (!threads) return (await task(input)).value;
  return (await threads.run<ThreadTask<I, O>>(name, { bytes, prepare: () => ({ value: input }) })) as O;
}

/** The most files, and declared bytes, one batch of a release's file checks takes; and how many batches run at once. */
const FILE_BATCH = { files: 64, bytes: 4 * 1024 * 1024 };
const FILE_BATCHES_AT_ONCE = 3;

/**
 * Check a release's files (verify.ts checkPackFiles) in batches across the task threads, a few at a time, and give
 * the problem of the first file, in their order, that has one. Once a batch finds one, no later batch starts, and every
 * batch already started is waited for: one before it that also finds a problem decides, and nothing is still reading
 * the folder (an install's staging folder, say) when this returns. A task that could not run at all (the threads have
 * stopped, say) is thrown, in its place in that order.
 */
async function checkFiles(dir: string, files: ListedFile[]): Promise<PackProblem | undefined> {
  const batches: ListedFile[][] = [];
  let bytes = 0;
  for (const f of files) {
    const last = batches.at(-1);
    if (last && last.length < FILE_BATCH.files && bytes + f.size <= FILE_BATCH.bytes) last.push(f);
    else {
      batches.push([f]);
      bytes = 0;
    }
    bytes += f.size;
  }
  const outcomes: ({ problem: PackProblem } | { thrown: unknown } | undefined)[] = [];
  let stop = batches.length;
  let next = 0;
  const lane = async () => {
    while (next < stop) {
      const i = next++;
      const batch = batches[i];
      // A few of its files read at once, each whole (and one byte past it, to tell a file that grew), with room for
      // the batch as it is handed over and answered.
      const held = batch.reduce((n, f) => n + f.size + 1, 64 * 1024);
      try {
        const done = await runPackTask('pack-files', packFiles, { dir, files: batch }, held);
        perf.count('files.read', done.reads);
        perf.count('files.hashed', done.hashed);
        perf.count('files.hashedBytes', done.hashedBytes);
        if (!done.failure) continue;
        outcomes[i] = { problem: done.failure };
      } catch (thrown) {
        outcomes[i] = { thrown };
      }
      stop = Math.min(stop, i);
    }
  };
  // The task thread that checked the manifest is already warm. A few batches can finish
  // there in the time it takes to start another thread. Allow one thread per four batches,
  // still up to three. The in-process check has no startup cost.
  const lanes = threads ? Math.ceil(batches.length / 4) : batches.length;
  await Promise.all(Array.from({ length: Math.min(FILE_BATCHES_AT_ONCE, lanes) }, lane));
  const first = outcomes.find((o) => o !== undefined);
  if (first && 'thrown' in first) throw first.thrown;
  return first?.problem;
}

/**
 * Read and check one pack folder. `reviewed` holds the code of the first-party releases (ThemePack.firstParty), which an
 * unsigned installed pack may reuse as it is. Throws a refusal on the first problem.
 */
export async function loadPackDir(dir: string, root: PackRoot, reviewed: ReadonlySet<string> = new Set()): Promise<LoadedPack> {
  await plain(dir, 'dir');
  const manifestPath = join(dir, PACK_MANIFEST);
  const st = await plain(manifestPath, 'file');
  if (st.size > LIMITS.manifestBytes) refuse(`${PACK_MANIFEST} is larger than ${LIMITS.manifestBytes / 1024 / 1024} MB.`);
  // Read, parsed, and checked against its schema and any signature on a task thread (verify.ts readPackManifest). A scan
  // reads one release at a time, and what a parse builds can only be known once it is done, so it may take all of
  // the threads' memory.
  const read = await runPackTask(
    'pack-manifest',
    packManifest,
    {
      dir,
      user: root.source === 'user',
      bundled: root.source === 'bundled',
      keys: trustedPackKeys(),
      limits: { bytes: LIMITS.manifestBytes, depth: LIMITS.manifestDepth, marks: LIMITS.manifestMarks }
    },
    THREAD_BYTE_BUDGET
  );
  perf.count('files.read', read.reads);
  if ('refusal' in read) return refuse(read.refusal);
  if ('error' in read) throw new Error(read.error);
  const m = read.manifest as PackManifest;
  const signed = read.signed;
  // SiteOrigin's own release: committed to this repository, or installed with a valid SiteOrigin release signature.
  const firstParty = root.source === 'bundled' || (root.source === 'user' && signed);
  if (!licenseAllowed(m.license)) refuse(`The pack's license "${m.license}" does not allow its components to be published in websites.`);
  checkCss(m.baseCss, 'Its base CSS');
  await checkComponents(m, root.source, reviewed, signed);
  checkStaticHtml(m);
  checkContent(m, firstParty);
  if (m.devOnly && root.source === 'user') refuse('Development fixtures cannot be installed.');

  // Every file the pack uses is listed, and every listed file is used.
  const used = new Set<string>();
  for (const f of m.fonts) {
    if (!FONT_LICENSES.has(f.license))
      refuse(`The font ${f.name} has the license "${f.license}", which does not allow it to be published in websites.`);
    for (const face of f.faces) {
      if (!face.file.startsWith('fonts/') || !face.file.endsWith('.woff2'))
        refuse(`The font ${f.name} names ${face.file}, which is not a .woff2 file in the fonts folder.`);
      used.add(face.file);
    }
  }
  const componentIds = new Set(m.components.map((c) => c.componentId));
  for (const [componentId, p] of Object.entries(m.previews ?? {})) {
    if (!componentIds.has(componentId)) refuse(`There is a preview for ${componentId}, which the pack does not have.`);
    for (const v of Object.keys(p.variations ?? {}))
      if (!(m.styleVariations ?? []).some((x) => x.id === v))
        refuse(`The preview of ${componentId} is drawn in a style variation, ${v}, which the pack does not have.`);
    for (const f of previewFiles(p)) {
      if (!f.startsWith('previews/') || !f.endsWith('.webp'))
        refuse(`The preview of ${componentId} names ${f}, which is not a .webp image in the previews folder.`);
      used.add(f);
    }
  }
  // Sample pictures and the thumbnails of the theme's content.
  for (const x of m.media ?? []) used.add(x.file);
  const thumbs = [
    ...(m.pageLayouts ?? []),
    ...(m.patterns ?? []),
    ...(m.siteKits ?? []),
    ...(m.styleVariations ?? []),
    ...(m.collectionLayouts ?? [])
  ].flatMap((c) => (c.preview ? [c.preview] : []));
  for (const f of thumbs) {
    if (!f.startsWith('previews/')) refuse(`A thumbnail names ${f}, which is not in the previews folder.`);
    used.add(f);
  }
  // Each kit's covers, each held to the weight its screen allows and the size the manifest gives it.
  const covers = new Map<string, { maxBytes: number; pixels: { width: number; height: number } }>();
  for (const kit of m.siteKits ?? [])
    for (const c of kit.covers ?? []) {
      if (used.has(c.file)) refuse(`${c.file} is named for more than one use.`);
      used.add(c.file);
      covers.set(c.file, { maxBytes: COVER_VIEWPORTS[c.viewport].maxBytes, pixels: { width: c.width, height: c.height } });
    }
  const listed = Object.keys(m.files);
  if (listed.length > LIMITS.files) refuse(`The pack lists ${listed.length} files; at most ${LIMITS.files} are allowed.`);
  for (const f of used) if (!m.files[f]) refuse(`${f} is used but not listed in the pack's files.`);
  for (const f of listed) if (!used.has(f)) refuse(`${f} is listed but nothing in the pack uses it.`);
  const lower = new Set<string>();
  for (const f of listed) {
    if (lower.has(f.toLowerCase())) refuse(`Two files differ only in letter case (${f}).`);
    lower.add(f.toLowerCase());
  }

  // Each file's listed size is within the limits, in the manifest's order, before any file is read: the first that
  // is not stops the list there.
  const listedFiles: ListedFile[] = [];
  let tooLarge: string | undefined;
  let total = read.bytes;
  for (const [rel, want] of Object.entries(m.files)) {
    const cover = covers.get(rel);
    const limit =
      cover?.maxBytes ?? (rel.startsWith('fonts/') ? LIMITS.fontBytes : rel.startsWith('media/') ? LIMITS.mediaBytes : LIMITS.previewBytes);
    if (want.size > limit) tooLarge = `${rel} is larger than ${limit / 1024} KB.`;
    else if ((total += want.size) > LIMITS.packBytes) tooLarge = `The pack is larger than ${LIMITS.packBytes / 1024 / 1024} MB.`;
    if (tooLarge) break;
    listedFiles.push({ rel, size: want.size, sha256: want.sha256, ...(cover ? { pixels: cover.pixels } : {}) });
  }
  // Each file before it is the one listed: same size and hash, a real file inside the pack, of the expected type. A
  // problem with one of them comes before a later file's size, as when each file was checked in turn.
  const problem = await checkFiles(dir, listedFiles);
  if (problem && 'refusal' in problem) refuse(problem.refusal);
  if (problem && 'error' in problem) throw new Error(problem.error);
  if (tooLarge) refuse(tooLarge);
  const files = new Map<string, PackFileSource>(
    listedFiles.map(({ rel, size, sha256 }) => [rel, { abs: join(dir, ...rel.split('/')), size, sha256 }])
  );
  const { format: _f, schemaVersion: _s, files: _files, ...data } = m;
  void _f;
  void _s;
  void _files;
  perf.count('files.hashed');
  perf.count('files.hashedBytes', read.bytes);
  return {
    pack: {
      ...data,
      digest: read.digest,
      source: root.source,
      ...(signed ? { signed: true } : {}),
      ...(firstParty ? { firstParty: true } : {})
    },
    files
  };
}

/**
 * A bundled folder's packs in the order the app ships them (BUNDLED_PACK_IDS), not by name: the first that is not a
 * development fixture is the default theme, and a pack whose name sorts earlier would otherwise take it from Foundation. Folders the
 * list does not name follow, by name.
 */
function bundledOrder(names: string[], bundledIds: readonly string[]): string[] {
  const rank = (name: string) => {
    const i = bundledIds.indexOf(name);
    return i < 0 ? bundledIds.length : i;
  };
  return [...names].sort((a, b) => rank(a) - rank(b) || (a < b ? -1 : a > b ? 1 : 0));
}

/** A release folder as scanned: loaded and checked, or refused with why. */
export interface FoundPack {
  dir: string;
  root: PackRoot;
  loaded?: LoadedPack;
  refusal?: string;
  /** An earlier release kept for the projects that adopted it (#5350): the ID and digest its folder names. */
  kept?: { id: string; digest: string };
}

/** The code a release's components bring. */
export const packCode = (pack: ThemePack): string[] => pack.components.flatMap((c) => (c.kind === 'code' && c.source ? [c.source] : []));

/**
 * Whether `theme`, an unsigned installed release, reuses code `reviewed` does not hold: checked against it, it would be
 * refused (checkComponents). Any other release brings code of its own, or none.
 */
export function reusesBeyond(theme: ThemePack | undefined, reviewed: ReadonlySet<string>): boolean {
  return theme?.source === 'user' && !theme.signed && packCode(theme).some((code) => !reviewed.has(code));
}

/** Read and check one release folder of a scan, adding a first-party release's code to `reviewed` once all of it passes. */
async function scanOne(dir: string, root: PackRoot, reviewed: Set<string>): Promise<FoundPack> {
  try {
    const loaded = await loadPackDir(dir, root, reviewed);
    if (loaded.pack.firstParty) for (const code of packCode(loaded.pack)) reviewed.add(code);
    const origin = root.source === 'user' ? await installOriginOf(dir) : undefined;
    if (origin) loaded.pack = { ...loaded.pack, installOrigin: origin };
    return { dir, root, loaded };
  } catch (e) {
    // The app is quitting: the scan stops, rather than calling every release left unreadable.
    if (e instanceof ThreadTaskError && e.code === 'stopped') throw e;
    return { dir, root, refusal: e instanceof Refused ? e.message : `It could not be read: ${(e as Error).message}` };
  }
}

/**
 * Read and check every release under these folders. What an unsigned installed release may reuse unchanged is the code
 * of the first-party releases (ThemePack.firstParty), so those are read first, whatever order the folders come in: the
 * app's own, then each installed release that has a signature (`pack.sig`), which loads signed or not at all. Only then
 * are the development folders' and the unsigned installed releases read, against all of it: an unsigned release never
 * decides what counts as reviewed. They are listed as the folders hold them: the app's own, the development folders',
 * then the installed ones, each folder's by name. `bundledIds` orders a bundled folder (loadPacks).
 */
export async function scanPacks(roots: PackRoot[], bundledIds: readonly string[] = BUNDLED_PACK_IDS): Promise<FoundPack[]> {
  const reviewed = new Set<string>();
  const order: PackRoot['source'][] = ['bundled', 'dev', 'user'];
  const folders: { dir: string; root: PackRoot; first: boolean; kept?: FoundPack['kept'] }[] = [];
  try {
    const signedRelease = (dir: string) =>
      fs.lstat(join(dir, PACK_SIGNATURE)).then(
        () => true,
        () => false
      );
    for (const root of order.flatMap((source) => roots.filter((r) => r.source === source))) {
      const names = await fs.readdir(root.dir).catch(() => [] as string[]);
      for (const name of root.source === 'bundled' ? bundledOrder(names, bundledIds) : names.sort()) {
        if (name.startsWith('.')) continue;
        const dir = join(root.dir, name);
        const first = root.source === 'bundled' || (root.source === 'user' && (await signedRelease(dir)));
        folders.push({ dir, root, first });
      }
      // The earlier releases kept for projects (#5350), after the installed ones, checked as any installed release is.
      if (root.source === 'user')
        for (const k of await keptReleaseFolders(root.dir))
          folders.push({ dir: k.dir, root, first: await signedRelease(k.dir), kept: { id: k.id, digest: k.digest } });
    }
    const found: FoundPack[] = new Array(folders.length);
    for (const pass of [true, false])
      for (const [i, f] of folders.entries())
        if (f.first === pass) found[i] = { ...(await scanOne(f.dir, f.root, reviewed)), ...(f.kept ? { kept: f.kept } : {}) };
    return found;
  } finally {
    threads?.trim();
  }
}

/**
 * Load every pack under these folders, in order. IDs are unique: the app's own (committed) release takes precedence
 * over an installed one with its ID, an unsigned installed release never takes the ID of a theme SiteOrigin publishes
 * (`bundledIds`, and the app's own folders), and when two installed packs claim one ID, neither loads. A SiteOrigin-signed
 * release may hold such an ID where the app has no release of its own that loads. A development release (a `dev` root,
 * dev-packs.ts) is used in place of the shipped release with its ID, in its place, so Foundation built from a theme
 * author's checkout is still the default theme; one with an ID of its own follows the app's packs. An installed pack
 * keeps its ID from a development release, which says how to load it instead. `shipped` is the code the first-party
 * releases bring, whether or not another release takes their ID: what an unsigned installed pack may reuse.
 * `bundledIds` are the packs the app ships (BUNDLED_PACKS), in their order; a build or a test passes the list it declares.
 */
export async function loadPacks(roots: PackRoot[], bundledIds: readonly string[] = BUNDLED_PACK_IDS): Promise<ResolvedPacks> {
  return resolvePacks(await scanPacks(roots, bundledIds), bundledIds);
}

/**
 * What loads (loadPacks), with the app's own releases a development release stands in for (`shadowed`), and the IDs of
 * the app's own releases that loaded (`committed`), which an installed release with the same ID never takes.
 */
export interface ResolvedPacks {
  packs: LoadedPack[];
  /**
   * The earlier releases kept for the projects that adopted them (#5350) that load, each the release its folder names,
   * of a theme an installed release may have: never listed or found by ID, only by the exact release a lock records.
   */
  kept: LoadedPack[];
  /** Why the kept releases that do not load don't, apart from the themes that could not be loaded. */
  keptRefused: PackRefusal[];
  refused: PackRefusal[];
  shipped: ReadonlySet<string>;
  shadowed: ThemePack[];
  committed: ReadonlySet<string>;
}

/** Which of the scanned releases load, in what order, and why the others do not (loadPacks). */
export function resolvePacks(found: readonly FoundPack[], bundledIds: readonly string[] = BUNDLED_PACK_IDS): ResolvedPacks {
  const refused: PackRefusal[] = [];
  const packs: LoadedPack[] = [];
  // A bundled pack's folder is named for it, so its ID stays SiteOrigin's even when that release fails to load: an
  // unsigned installed release never takes it.
  const reserved = new Set([
    ...bundledIds,
    ...found.filter((f) => f.root.source === 'bundled').map((f) => f.loaded?.pack.id ?? basename(f.dir))
  ]);
  // The app's own releases that loaded (in a checkout, those committed to it) take precedence over an installed one.
  const committed = new Set(found.flatMap((f) => (f.root.source === 'bundled' && f.loaded ? [f.loaded.pack.id] : [])));
  // Two installed releases that could load claim one ID; an unsigned one refused for a reserved ID claims none.
  const userCount = new Map<string, number>();
  for (const f of found)
    if (f.loaded && f.root.source === 'user' && !f.kept && (f.loaded.pack.signed || !reserved.has(f.loaded.pack.id)))
      userCount.set(f.loaded.pack.id, (userCount.get(f.loaded.pack.id) ?? 0) + 1);
  // A release is in a folder named for its ID, so a development folder claims the ID it is named for, loaded or not: a
  // twin that failed its checks part way through a rebuild never lets the other one load in its place.
  const devClaims = new Map<string, number>();
  for (const f of found) if (f.root.source === 'dev') devClaims.set(basename(f.dir), (devClaims.get(basename(f.dir)) ?? 0) + 1);
  // The earlier releases kept for projects, each the very release its folder names, under the rules an installed one
  // keeps: never an unsigned one with an ID SiteOrigin publishes, nor one of a theme the app has a release of its own of.
  const kept: LoadedPack[] = [];
  const keptRefused: PackRefusal[] = [];
  for (const f of found) {
    if (!f.kept) continue;
    const refuseKept = (reason: string) => keptRefused.push({ dir: f.dir, packId: f.kept!.id, reason });
    const pack = f.loaded?.pack;
    if (!pack) refuseKept(f.refusal ?? 'It could not be read.');
    else if (pack.id !== f.kept.id || pack.digest !== f.kept.digest)
      refuseKept(`It is not the release its folder names: "${pack.id}" with the digest ${pack.digest ?? 'none'}.`);
    else if (!pack.signed && reserved.has(pack.id))
      refuseKept(`"${pack.id}" is the ID of a theme SiteOrigin publishes, so only a release SiteOrigin signed is kept with it.`);
    else if (committed.has(pack.id))
      refuseKept(`The release of "${pack.id}" committed to this copy of SiteOrigin Studio is used in its place.`);
    else kept.push(f.loaded!);
  }
  // The app's own packs and the installed ones first, as a launch without development folders loads them.
  for (const f of found) {
    if (f.root.source === 'dev' || f.kept) continue;
    if (f.refusal) {
      refused.push({ dir: f.dir, reason: f.refusal });
      continue;
    }
    const id = f.loaded!.pack.id;
    if (f.root.source === 'user' && !f.loaded!.pack.signed && reserved.has(id))
      refused.push({
        dir: f.dir,
        packId: id,
        reason: `"${id}" is the ID of a theme SiteOrigin publishes, so only a release SiteOrigin signed can be installed with it.`
      });
    else if (f.root.source === 'user' && committed.has(id))
      refused.push({
        dir: f.dir,
        packId: id,
        reason: `The release of "${id}" committed to this copy of SiteOrigin Studio is used in its place.`
      });
    else if (f.root.source === 'user' && userCount.get(id)! > 1)
      refused.push({ dir: f.dir, packId: id, reason: `More than one installed pack has the ID "${id}". Remove all but one.` });
    else if (f.root.source === 'bundled' && packs.some((p) => p.pack.id === id))
      refused.push({ dir: f.dir, packId: id, reason: `Another bundled pack already has the ID "${id}".` });
    // Each component's generated file is named for its whole ID (generator defKey), so packs whose IDs differ only in
    // punctuation sit side by side (#3799).
    else packs.push(f.loaded!);
  }
  // The code of every first-party release that loaded (scanPacks reviewed it so), whichever release takes its ID: a
  // development release standing in for the app's own, or the app's own taking an installed one's.
  const shipped = new Set(found.flatMap((f) => (f.loaded?.pack.firstParty ? packCode(f.loaded.pack) : [])));
  // Then each development release: in the place of the release with its ID, or after the app's own packs.
  const added: LoadedPack[] = [];
  const shadowed: ThemePack[] = [];
  for (const f of found) {
    if (f.root.source !== 'dev') continue;
    const refuseDev = (reason: string, packId?: string) => refused.push({ dir: f.dir, ...(packId ? { packId } : {}), reason, dev: true });
    if (f.refusal) {
      refuseDev(f.refusal);
      continue;
    }
    const id = f.loaded!.pack.id;
    const at = packs.findIndex((p) => p.pack.id === id);
    if (devClaims.get(id)! > 1) refuseDev(`More than one development folder has a release with the ID "${id}". Name only one of them.`, id);
    else if (at >= 0 && packs[at].pack.source === 'user')
      refuseDev(
        `An installed theme has the ID "${id}", so its development release does not load. Remove the installed theme in Settings → Themes to use the development release.`,
        id
      );
    else if (at >= 0) {
      shadowed.push(packs[at].pack);
      packs[at] = f.loaded!;
    } else added.push(f.loaded!);
  }
  // A theme the app ships but this installation lacks (the fixtures, in a packaged build) keeps the order it ships in,
  // ahead of development themes of their own: Foundation built from a checkout is the default without the shipped one.
  const rank = (id: string) => (bundledIds.includes(id) ? bundledIds.indexOf(id) : bundledIds.length);
  added.sort((a, b) => rank(a.pack.id) - rank(b.pack.id));
  const firstUser = packs.findIndex((p) => p.pack.source === 'user');
  packs.splice(firstUser < 0 ? packs.length : firstUser, 0, ...added);
  return { packs, kept, keptRefused, refused, shipped, shadowed, committed };
}
