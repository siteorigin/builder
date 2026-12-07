/**
 * Loading theme packs from disk: the releases shipped in the app's resources, those a person put in `userData/packs`,
 * and those in the development folders a launch names (dev-packs.ts). Each folder holds one release (`pack.json` and the files it lists). A pack is only data, so
 * loading one reads and checks files and never runs anything in it. A pack that fails any check is refused
 * whole, with a reason a person can act on, and the rest still load.
 */
import { validateRoute } from '@shared/routes';
import { promises as fs, type Stats } from 'node:fs';
import { basename, join, relative, sep, isAbsolute } from 'node:path';
import { z } from 'zod';
import type { AppearPreset, ComponentDefinition, GraphNode, MotionSpeed, ProjectState } from '@shared/types';
import {
  APPEAR_PRESETS,
  COMPONENT_CATEGORIES,
  LIST_FEEDS,
  MOTION_SPEEDS,
  SCHEMA_VERSION,
  SLOT_PRIMITIVES,
  conditionRef,
  isBinding,
  isStateRef,
  slotChildren
} from '@shared/types';
import { slotDecl, slotDeclProblem, slotFill } from '@engine/slots';
import {
  BUNDLED_PACK_IDS,
  PACK_FILE_RE,
  PACK_FORMAT,
  PACK_ID_RE,
  PACK_MANIFEST,
  PACK_VERSION_RE,
  previewFiles,
  type PackManifest,
  type ThemePack
} from '@catalogue/pack';
import { PACK_SIGNATURE, checkPackSignature } from './signing';
import { BUNDLED_SAMPLE_LICENSE, CONTENT_REF_RE, PAGE_LAYOUT_CATEGORIES, type PackNode, type PackTree } from '@catalogue/content';
import { FONT_FAMILY_RE } from '@shared/fonts';
import { codeAxisProblems, variantIdsValid } from '@shared/variants';
import { propBindingSchema } from '@shared/bindings';
import { sampleDefaultProblem } from '@shared/sample-defaults';
import { copyFieldsProblems } from '@shared/copy-fields';
import { outlineProblems } from '@shared/section-outline';
import { shownWhenProblems } from '@shared/shown-when';
import { paintProblems } from '@shared/section-paint';
import { clippedPicturesProblems } from '@shared/hover-presets';
import { publishedProblem } from '@shared/table-cells';
import { isCarouselTrack } from '@engine/card-links';
import { boundSchema, shopifyDefaultProblem, styleBindingSites } from '@engine/schema';
import { hasStylePropRef, styleBindingProblem } from '@shared/styles';
import { designHasMedia } from '@engine/design-styles';
import { slotIdent } from '@shared/component-names';
import {
  MAX_UI_STATES,
  dividerProblem,
  overlayProblem,
  repeatFilterProblem,
  stateActionProblem,
  stateRefProblem,
  uiStateProblem
} from '@engine/schema';
import { sha } from '../project/fsutil';
import { packManifestProblems } from '../codecheck';
import { readRegularFile, type PackFileSource } from './files';
import type { PackRefusal } from '@shared/api';
import { perf } from '../perf';

/**
 * A folder of releases, and what its releases are: the app's own (`bundled`), a theme author's build output named at
 * launch (`dev`), trusted as the app's own for that launch, or installed by the person (`user`).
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

export const LIMITS = {
  manifestBytes: 16 * 1024 * 1024,
  files: 4096,
  fontBytes: 4 * 1024 * 1024,
  previewBytes: 512 * 1024,
  mediaBytes: 2 * 1024 * 1024,
  packBytes: 256 * 1024 * 1024
};

/** Licenses that allow the components and fonts to be copied into, and published with, a person's website. */
/**
 * SiteOrigin's license for a sold theme: its code may be published in the websites a license holder makes with it
 * (that is what it is for) but not redistributed as a theme. Only a release SiteOrigin signed may carry it.
 */
export const COMMERCIAL_THEME_LICENSE = 'LicenseRef-SiteOrigin-Commercial-1.0';
const licenseAllowed = (license: string, signed: boolean) =>
  COMPONENT_LICENSES.has(license) || (signed && license === COMMERCIAL_THEME_LICENSE);
/** Whether a release is SiteOrigin's for this launch: signed, or a theme author's own build in a development folder. */
const vouched = (source: PackRoot['source'], signed: boolean) => signed || source === 'dev';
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

const ID = z
  .string()
  .regex(/^[a-z][a-z0-9-]*(\.[a-z0-9][a-z0-9-]*)*$/)
  .max(80);
const text = (max: number) => z.string().max(max);
const file = z.string().regex(PACK_FILE_RE);

const fontFace = z.strictObject({
  file,
  weight: z.string().regex(/^([1-9]\d{0,2}|1000)( ([1-9]\d{0,2}|1000))?$/),
  style: z.enum(['normal', 'italic']),
  unicodeRange: z
    .string()
    .regex(/^U\+[0-9A-Fa-f?]{1,6}(-[0-9A-Fa-f]{1,6})?(,\s*U\+[0-9A-Fa-f?]{1,6}(-[0-9A-Fa-f]{1,6})?)*$/)
    .max(4000)
    .optional(),
  format: z.enum(['woff2', 'woff2-variations'])
});

const font = z.strictObject({
  family: z.string().regex(FONT_FAMILY_RE),
  name: text(60).min(1),
  category: z.enum(['sans-serif', 'serif', 'monospace', 'display', 'handwriting']),
  stack: text(300).regex(/^[^;{}<>\\]*$/),
  license: z.string(),
  notice: text(64 * 1024).min(1),
  faces: z.array(fontFace).min(1).max(64)
});

const tokenRef = z.strictObject({ token: z.string().regex(/^[a-z][a-z0-9-]*(\.[a-z0-9-]+)*$/) });
const cssText = z
  .string()
  .max(500)
  .regex(/^[^;{}<>\\]*$/);
const tokenValue = z.union([
  cssText,
  tokenRef,
  z.strictObject({
    family: z.union([cssText, tokenRef]),
    size: cssText,
    lineHeight: cssText,
    weight: z.union([cssText, z.number()]),
    tracking: cssText,
    transform: cssText.optional()
  })
]);
const contrastPair = z.strictObject({
  id: z.string().max(80),
  use: text(200),
  fg: z.string().max(80),
  bg: z.union([z.string().max(80), z.strictObject({ mix: z.tuple([z.string().max(80), z.number(), z.string().max(80)]) })]),
  state: z.enum(['rest', 'hover']),
  varyingGround: z.boolean().optional(),
  group: z.string().max(80),
  fixable: z.boolean().optional(),
  min: z.number().positive().max(21).optional(),
  opacity: z.number().gt(0).max(1).optional()
});

/** The parts of a definition the loader relies on; the rest is checked by what reads it (the engine and generator). */
const component = z
  .object({
    schemaVersion: z.number(),
    id: z.string(),
    componentId: ID,
    contractVersion: z.number().int().positive(),
    kind: z.enum(['managed', 'code']),
    owner: z.literal('theme'),
    name: text(80).min(1),
    description: text(1000),
    category: z.string().max(40),
    tags: z.array(text(60)).max(40),
    icon: text(60).optional(),
    properties: z.record(z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,59}$/), z.object({ type: z.string(), label: z.string() }).loose()),
    parts: z.record(z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,59}$/), z.object({ nodeId: z.string(), label: z.string() }).loose()),
    slots: z
      .record(
        z.string(),
        z.strictObject({
          label: z.string(),
          description: text(300).optional(),
          categories: z
            .array(z.enum(COMPONENT_CATEGORIES as unknown as [string, ...string[]]))
            .max(20)
            .optional(),
          componentIds: z.array(text(120).min(1)).max(50).optional(),
          primitives: z
            .array(z.enum(SLOT_PRIMITIVES as unknown as [string, ...string[]]))
            .max(6)
            .optional(),
          max: z.number().int().min(0).max(1000).optional()
        })
      )
      .optional(),
    variantAxes: z
      .record(
        z.string(),
        z
          .object({
            label: z.string(),
            prop: z.string().optional(),
            default: z.string(),
            options: z.record(z.string(), z.object({ label: z.string() }).loose())
          })
          .loose()
      )
      .optional(),
    tree: z
      .object({ rootIds: z.array(z.string()).min(1), nodes: z.record(z.string(), z.object({ id: z.string(), kind: z.string() }).loose()) })
      .optional(),
    source: z
      .string()
      .max(256 * 1024)
      .optional(),
    copyFields: z.array(z.string().max(130)).max(200).optional(),
    outline: z.unknown().optional(),
    shownWhen: z.record(z.string().max(130), z.unknown()).optional(),
    paint: z.record(z.string(), z.unknown()).optional(),
    clippedPictures: z.array(z.string().max(60)).max(20).optional(),
    provenance: z.object({ pack: z.string(), packVersion: z.string(), componentId: z.string() }).loose(),
    license: z.string(),
    examples: z.array(z.unknown()).optional()
  })
  .loose();

const previewVariants = z.record(z.string(), z.record(z.string(), file));
const previews = z.strictObject({
  default: file,
  variants: previewVariants.optional(),
  variations: z.record(z.string(), z.strictObject({ default: file.optional(), variants: previewVariants.optional() })).optional()
});

/** Theme content (catalogue/content.ts): the shapes the loader relies on; what each node holds is checked when placed. */
const CONTENT_ID = z.string().regex(/^[a-z0-9][a-z0-9-]{0,79}$/);
const packTree = z.strictObject({
  rootIds: z.array(z.string().max(80)).max(200),
  nodes: z.record(
    z.string().max(80),
    z
      .object({
        id: z.string().max(80),
        kind: z.enum(['element', 'text', 'image', 'link', 'icon', 'divider', 'repeat', 'slot', 'instance'])
      })
      .loose()
  )
});
const card = {
  id: CONTENT_ID,
  name: text(80).min(1),
  description: text(600),
  tags: z.array(text(60)).max(40).optional(),
  preview: file.optional()
};
const pageLayout = z.strictObject({
  ...card,
  category: z.enum(PAGE_LAYOUT_CATEGORIES),
  tree: packTree,
  showHeader: z.boolean().optional(),
  showFooter: z.boolean().optional()
});
const pattern = z.strictObject({ ...card, category: z.string().max(40), tree: packTree });
const styleVariation = z.strictObject({ ...card, tokens: z.record(z.string().regex(/^[a-z][a-z0-9-]*(\.[a-z0-9-]+)*$/), tokenValue) });
const collectionLayout = z.strictObject({
  ...card,
  target: z.enum(['entry', 'archive']),
  kind: z.enum(['editorial', 'structured']).optional(),
  tree: packTree
});
const media = z.strictObject({
  id: CONTENT_ID,
  file,
  name: text(120).min(1),
  alt: text(400),
  width: z.number().int().positive().max(10000),
  height: z.number().int().positive().max(10000),
  license: z.string().max(80),
  attribution: text(300).optional()
});
const kitPage = z.strictObject({
  key: CONTENT_ID,
  title: text(80).min(1),
  route: z
    .string()
    .max(200)
    .regex(/^\/([^\s?#]*\/)?$/),
  description: text(400).optional(),
  layout: CONTENT_ID.optional(),
  tree: packTree.optional(),
  showHeader: z.boolean().optional(),
  showFooter: z.boolean().optional(),
  inMenu: z.boolean().optional()
});
const kitCollection = z.strictObject({
  key: z.string().regex(/^[a-z][a-z0-9-]{0,59}$/),
  settings: z.record(z.string(), z.unknown()),
  entryLayout: CONTENT_ID.optional(),
  archiveLayout: CONTENT_ID.optional(),
  entries: z.array(z.record(z.string(), z.unknown())).max(100),
  inMenu: z.boolean().optional()
});
const siteKit = z.strictObject({
  ...card,
  variation: CONTENT_ID.optional(),
  siteDescription: text(400).optional(),
  header: packTree,
  footer: packTree,
  pages: z.array(kitPage).min(1).max(60),
  collections: z.array(kitCollection).max(20).optional(),
  pagePreviews: z.record(CONTENT_ID, file).optional()
});

const manifestSchema = z.strictObject({
  format: z.literal(PACK_FORMAT),
  schemaVersion: z.number().int(),
  id: z.string().regex(PACK_ID_RE),
  name: text(80).min(1),
  version: z.string().regex(PACK_VERSION_RE),
  license: z.string(),
  description: text(400),
  tokens: z
    .array(
      z.strictObject({
        id: z.string().regex(/^[a-z][a-z0-9-]*(\.[a-z0-9-]+)*$/),
        label: text(80),
        group: z.enum(['color', 'font', 'text', 'space', 'container', 'radius', 'shadow', 'border']),
        value: tokenValue,
        description: text(400).optional()
      })
    )
    .max(400),
  contrastPairs: z.array(contrastPair).max(200).optional(),
  baseCss: text(512 * 1024),
  fonts: z.array(font).max(32),
  components: z.array(component).min(1).max(400),
  aiProfile: z
    .object({
      guidance: z.array(text(600)).max(40),
      examples: z
        .array(
          z
            .object({
              id: z.string(),
              componentId: z.string(),
              keywords: z.array(z.string()),
              description: z.string(),
              props: z.record(z.string(), z.unknown())
            })
            .loose()
        )
        .max(200)
        .optional()
    })
    .loose(),
  devOnly: z.boolean().optional(),
  pageLayouts: z.array(pageLayout).max(400).optional(),
  patterns: z.array(pattern).max(800).optional(),
  siteKits: z.array(siteKit).max(60).optional(),
  styleVariations: z.array(styleVariation).max(60).optional(),
  collectionLayouts: z.array(collectionLayout).max(200).optional(),
  media: z.array(media).max(1000).optional(),
  defaults: z
    .strictObject({
      siteKit: CONTENT_ID.optional(),
      entryLayout: CONTENT_ID.optional(),
      motion: z
        .strictObject({
          entrance: z.enum(['none', ...APPEAR_PRESETS] as ['none', ...AppearPreset[]]),
          speed: z.enum(MOTION_SPEEDS as [MotionSpeed, ...MotionSpeed[]])
        })
        .optional()
    })
    .optional(),
  switchFamily: z
    .string()
    .regex(/^[a-z][a-z0-9-]{0,39}$/)
    .optional(),
  previews: z.record(ID, previews).optional(),
  files: z.record(file, z.strictObject({ size: z.number().int().nonnegative(), sha256: z.string().regex(/^[0-9a-f]{64}$/) }))
});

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
 * element contrast check and Zoom image (`paint`, `clippedPictures`). A new declaration adds its check here.
 */
const SECTION_DECLARATIONS: ReadonlyArray<(def: ComponentDefinition) => string[]> = [
  copyFieldsProblems,
  outlineProblems,
  shownWhenProblems,
  paintProblems,
  clippedPicturesProblems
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
    // A carousel mark the generator would ignore is refused, as project validation reports it.
    if ((n as { carousel?: unknown }).carousel !== undefined && !isCarouselTrack(n))
      refuse(`${where}: node "${id}" is marked as a carousel, which only a bulleted list (ul) that is not itself a link can be.`);
    const slot = (n as { slot?: unknown }).slot;
    if (slot !== undefined && (typeof slot !== 'string' || !SAFE_ID.test(slot)))
      refuse(`${where}: node "${id}" has an unusable slot name.`);
    const divider = dividerProblem(n as GraphNode);
    if (divider) refuse(`${where}: node "${id}" ${divider}`);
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
    if (!licenseAllowed(def.license ?? '', vouched(source, signed)))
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
          `${where} has code of its own, which an installed pack may not bring. Make it a managed component, or reuse a code component SiteOrigin Builder ships, unchanged.`
        );
      // Reused code under a manifest of the pack's own must take exactly what that manifest declares (a bundled pack's
      // code is held to its manifest when the pack is built; a development build may not have been, so it is here).
      if (source !== 'bundled') {
        const disagree = await packManifestProblems([def]);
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
 * The theme's content refers only to what the pack has: its components (by ID in the pack, never a project's
 * definition), its layouts, variations and sample pictures, and (in a kit) the kit's own pages. Every tree reaches each
 * of its nodes once. What a placement's values hold is checked when it is placed, as any edit is.
 */
function checkContent(m: PackManifest, source: PackRoot['source']) {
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
  const tokenIds = new Set(m.tokens.map((t) => t.id));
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
    if (v && typeof v === 'object') for (const x of Object.values(v)) refs(where, x, pages, collections);
  };
  const tree = (where: string, t: PackTree, pages?: ReadonlySet<string>, collections?: ReadonlySet<string>) => {
    const seen = new Set<string>();
    const visit = (id: string) => {
      if (seen.has(id)) refuse(`${where}: node "${id}" is placed twice.`);
      const n = Object.hasOwn(t.nodes, id) ? (t.nodes[id] as PackNode) : refuse(`${where}: node "${id}" does not exist.`);
      seen.add(id);
      if (n.id !== id) refuse(`${where}: node "${id}" is stored under another ID.`);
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
    for (const id of Object.keys(v.tokens))
      if (!tokenIds.has(id)) refuse(`Style variation ${v.name} sets "${id}", which the pack does not define.`);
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
    // One public-domain notice covers every bundled theme's pictures, so it stays true only while each is in it.
    if (source === 'bundled' && x.license !== BUNDLED_SAMPLE_LICENSE)
      refuse(
        `The sample picture ${x.id} has the license "${x.license}", but a theme that ships with SiteOrigin Builder dedicates its sample pictures to the public domain (${BUNDLED_SAMPLE_LICENSE}).`
      );
  }
}

/** Is this a WOFF2 font or a WebP image, by its first bytes? */
/** Is this a whole WOFF2 font or WebP image: its signature, and the length its header gives as the file's own? */
const isWoff2 = (b: Buffer) => b.length >= 48 && b.subarray(0, 4).toString('latin1') === 'wOF2' && b.readUInt32BE(8) === b.length;
const isWebp = (b: Buffer) =>
  b.length >= 20 &&
  b.subarray(0, 4).toString('latin1') === 'RIFF' &&
  b.subarray(8, 12).toString('latin1') === 'WEBP' &&
  b.readUInt32LE(4) + 8 === b.length;

/** A path that is a real folder or file, never a link to somewhere else. */
async function plain(abs: string, kind: 'dir' | 'file'): Promise<Stats> {
  const st = await fs.lstat(abs).catch(() => refuse(`${abs} is missing.`));
  if (st.isSymbolicLink()) refuse(`${abs} is a link, which packs may not contain.`);
  if (kind === 'dir' ? !st.isDirectory() : !st.isFile()) refuse(`${abs} is not a ${kind === 'dir' ? 'folder' : 'file'}.`);
  return st;
}

/**
 * Read and check one pack folder. `reviewed` holds the code the app's own packs ship, which an installed pack may
 * reuse as it is. Throws a refusal on the first problem.
 */
export async function loadPackDir(dir: string, root: PackRoot, reviewed: ReadonlySet<string> = new Set()): Promise<LoadedPack> {
  await plain(dir, 'dir');
  const manifestPath = join(dir, PACK_MANIFEST);
  const st = await plain(manifestPath, 'file');
  if (st.size > LIMITS.manifestBytes) refuse(`${PACK_MANIFEST} is larger than ${LIMITS.manifestBytes / 1024 / 1024} MB.`);
  const raw = await readRegularFile(manifestPath, LIMITS.manifestBytes).catch((e: Error) =>
    refuse(`${PACK_MANIFEST} could not be read: ${e.message}`)
  );
  let json: unknown;
  try {
    json = JSON.parse(raw.toString('utf8'));
  } catch (e) {
    refuse(`${PACK_MANIFEST} is not valid JSON: ${(e as Error).message}`);
  }
  if (json && typeof json === 'object' && 'format' in json && (json as { format: unknown }).format !== PACK_FORMAT)
    refuse(`The pack is in release format ${String((json as { format: unknown }).format)}; this app reads format ${PACK_FORMAT}.`);
  const parsed = manifestSchema.safeParse(json);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    refuse(`${PACK_MANIFEST} is malformed at ${issue.path.join('.') || 'the top level'}: ${issue.message}`);
  }
  // The checked shape is the manifest as written: its definitions are kept as stored, byte for byte.
  const m = json as PackManifest;
  if (m.schemaVersion !== SCHEMA_VERSION)
    refuse(`The pack is written for document schema ${m.schemaVersion}; this app reads ${SCHEMA_VERSION}.`);
  const folder = dir.split(sep).pop();
  if (folder !== m.id) refuse(`The folder is named "${folder}" but holds the pack "${m.id}". Name the folder after the pack.`);
  // An installed release may be signed (pack.sig): a bad or untrusted signature refuses it outright, never loads it as
  // unsigned. A bundled release is the app's own and needs none, and a development one is trusted by the launch.
  let signed = false;
  if (root.source === 'user') {
    const sigPath = join(dir, PACK_SIGNATURE);
    const sigStat = await fs.lstat(sigPath).catch(() => null);
    if (sigStat) {
      if (!sigStat.isFile() || sigStat.size > 4096) refuse(`${PACK_SIGNATURE} is not a signature file.`);
      const checked = checkPackSignature(raw, (await readRegularFile(sigPath, 4096)).toString('utf8'));
      if (!checked.ok) refuse(checked.reason);
      signed = true;
    }
  }
  if (!licenseAllowed(m.license, vouched(root.source, signed)))
    refuse(`The pack's license "${m.license}" does not allow its components to be published in websites.`);
  checkCss(m.baseCss, 'Its base CSS');
  await checkComponents(m, root.source, reviewed, signed);
  checkContent(m, root.source);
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
  for (const kit of m.siteKits ?? []) thumbs.push(...Object.values(kit.pagePreviews ?? {}));
  for (const f of thumbs) {
    if (!f.startsWith('previews/')) refuse(`A thumbnail names ${f}, which is not in the previews folder.`);
    used.add(f);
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

  // Each file is the one listed: same size and hash, a real file inside the pack, of the expected type.
  const files = new Map<string, PackFileSource>();
  let total = raw.length;
  for (const [rel, want] of Object.entries(m.files)) {
    const limit = rel.startsWith('fonts/') ? LIMITS.fontBytes : rel.startsWith('media/') ? LIMITS.mediaBytes : LIMITS.previewBytes;
    if (want.size > limit) refuse(`${rel} is larger than ${limit / 1024} KB.`);
    total += want.size;
    if (total > LIMITS.packBytes) refuse(`The pack is larger than ${LIMITS.packBytes / 1024 / 1024} MB.`);
    const [sub] = rel.split('/');
    await plain(join(dir, sub), 'dir');
    const abs = join(dir, ...rel.split('/'));
    const inside = relative(dir, abs);
    if (inside.startsWith('..') || isAbsolute(inside)) refuse(`${rel} is outside the pack.`);
    const fst = await plain(abs, 'file');
    if (fst.size !== want.size)
      refuse(`${rel} is ${fst.size} bytes, but the pack lists ${want.size}. The pack is damaged or was changed after it was built.`);
    const bytes = await readRegularFile(abs, want.size).catch((e: Error) => refuse(`${rel} could not be read: ${e.message}`));
    if (bytes.length !== want.size)
      refuse(`${rel} is ${bytes.length} bytes, but the pack lists ${want.size}. The pack is damaged or was changed after it was built.`);
    perf.count('files.hashed');
    perf.count('files.hashedBytes', bytes.length);
    if (sha(bytes) !== want.sha256)
      refuse(`${rel} does not match the hash the pack lists. The pack is damaged or was changed after it was built.`);
    if (rel.endsWith('.woff2') && !isWoff2(bytes)) refuse(`${rel} is not a WOFF2 font.`);
    if (rel.endsWith('.webp') && !isWebp(bytes)) refuse(`${rel} is not a WebP image.`);
    files.set(rel, { abs, size: want.size, sha256: want.sha256 });
  }
  const { format: _f, schemaVersion: _s, files: _files, ...data } = m;
  void _f;
  void _s;
  void _files;
  perf.count('files.hashed');
  perf.count('files.hashedBytes', raw.length);
  return { pack: { ...data, digest: sha(raw), source: root.source, ...(signed ? { signed: true } : {}) }, files };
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
}

/**
 * Read and check every release under these folders: the app's own first, since their code is what an installed pack may
 * reuse unchanged, then the development folders', then the installed ones. `bundledIds` orders a bundled folder (loadPacks).
 */
export async function scanPacks(roots: PackRoot[], bundledIds: readonly string[] = BUNDLED_PACK_IDS): Promise<FoundPack[]> {
  const found: FoundPack[] = [];
  const reviewed = new Set<string>();
  const order: PackRoot['source'][] = ['bundled', 'dev', 'user'];
  for (const root of order.flatMap((source) => roots.filter((r) => r.source === source))) {
    const names = await fs.readdir(root.dir).catch(() => [] as string[]);
    for (const name of root.source === 'bundled' ? bundledOrder(names, bundledIds) : names.sort()) {
      if (name.startsWith('.')) continue;
      const dir = join(root.dir, name);
      try {
        const loaded = await loadPackDir(dir, root, reviewed);
        if (root.source === 'bundled') for (const c of loaded.pack.components) if (c.kind === 'code' && c.source) reviewed.add(c.source);
        found.push({ dir, root, loaded });
      } catch (e) {
        found.push({ dir, root, refusal: e instanceof Refused ? e.message : `It could not be read: ${(e as Error).message}` });
      }
    }
  }
  return found;
}

/**
 * Load every pack under these folders, in order. IDs are unique: a pack the person installed cannot replace one
 * shipped with the app, and when two installed packs claim one ID, neither loads. A development release (a `dev` root,
 * dev-packs.ts) is used in place of the shipped release with its ID, in its place, so Foundation built from a theme
 * author's checkout is still the default theme; one with an ID of its own follows the app's packs. An installed pack
 * keeps its ID from a development release, which says how to load it instead. `shipped` is the code the app's own
 * releases bring, whether or not a development release stands in for them: what an installed pack may reuse.
 * `bundledIds` are the packs the app ships (BUNDLED_PACKS), in their order; a build or a test passes the list it declares.
 */
export async function loadPacks(roots: PackRoot[], bundledIds: readonly string[] = BUNDLED_PACK_IDS): Promise<ResolvedPacks> {
  return resolvePacks(await scanPacks(roots, bundledIds), bundledIds);
}

/** What loads (loadPacks), with the app's own releases a development release stands in for (`shadowed`). */
export interface ResolvedPacks {
  packs: LoadedPack[];
  refused: PackRefusal[];
  shipped: ReadonlySet<string>;
  shadowed: ThemePack[];
}

/** Which of the scanned releases load, in what order, and why the others do not (loadPacks). */
export function resolvePacks(found: readonly FoundPack[], bundledIds: readonly string[] = BUNDLED_PACK_IDS): ResolvedPacks {
  const refused: PackRefusal[] = [];
  const packs: LoadedPack[] = [];
  // A bundled pack's folder is named for it, so its ID stays the app's even when that release fails to load.
  const bundled = new Set([
    ...bundledIds,
    ...found.filter((f) => f.root.source === 'bundled').map((f) => f.loaded?.pack.id ?? basename(f.dir))
  ]);
  const userCount = new Map<string, number>();
  for (const f of found)
    if (f.loaded && f.root.source === 'user') userCount.set(f.loaded.pack.id, (userCount.get(f.loaded.pack.id) ?? 0) + 1);
  // A release is in a folder named for its ID, so a development folder claims the ID it is named for, loaded or not: a
  // twin that failed its checks part way through a rebuild never lets the other one load in its place.
  const devClaims = new Map<string, number>();
  for (const f of found) if (f.root.source === 'dev') devClaims.set(basename(f.dir), (devClaims.get(basename(f.dir)) ?? 0) + 1);
  // The app's own packs and the installed ones first, as a launch without development folders loads them.
  for (const f of found) {
    if (f.root.source === 'dev') continue;
    if (f.refusal) {
      refused.push({ dir: f.dir, reason: f.refusal });
      continue;
    }
    const id = f.loaded!.pack.id;
    if (f.root.source === 'user' && bundled.has(id))
      refused.push({
        dir: f.dir,
        packId: id,
        reason: `A theme with the ID "${id}" ships with SiteOrigin Builder, so an installed pack cannot replace it.`
      });
    else if (f.root.source === 'user' && userCount.get(id)! > 1)
      refused.push({ dir: f.dir, packId: id, reason: `More than one installed pack has the ID "${id}". Remove all but one.` });
    else if (f.root.source === 'bundled' && packs.some((p) => p.pack.id === id))
      refused.push({ dir: f.dir, packId: id, reason: `Another bundled pack already has the ID "${id}".` });
    // Each component's generated file is named for its whole ID (generator defKey), so packs whose IDs differ only in
    // punctuation sit side by side (#3799).
    else packs.push(f.loaded!);
  }
  // The code of the app's own releases that loaded, before any development release stands in for one.
  const shipped = new Set(
    packs.flatMap((p) =>
      p.pack.source === 'bundled' ? p.pack.components.flatMap((c) => (c.kind === 'code' && c.source ? [c.source] : [])) : []
    )
  );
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
  return { packs, refused, shipped, shadowed };
}
