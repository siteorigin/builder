/**
 * The shape a theme release's manifest (`pack.json`) must have (loader.ts): checked in a task thread before anything
 * else reads it (verify.ts), so it imports nothing but Zod and the constants its rules name.
 */
import { z } from 'zod';
import type { AppearPreset, MotionSpeed } from '@shared/types';
import { APPEAR_PRESETS, COMPONENT_CATEGORIES, MOTION_SPEEDS, SLOT_PRIMITIVES } from '@shared/types';
import { PACK_FILE_RE, PACK_FORMAT, PACK_ID_RE, PACK_VERSION_RE, STATIC_HTML_CHECK_KINDS } from '@catalogue/pack';
import { COVER_VIEWPORTS, PAGE_LAYOUT_CATEGORIES, SITE_TYPES, type CoverViewport } from '@catalogue/content';
import { FONT_FAMILY_RE } from '@shared/fonts';
import { TEXT_LIMITS } from '@shared/text-limits';
import { SHOP_SAMPLES_SCHEMA } from '@shared/shop-samples';

const ID = z
  .string()
  .regex(/^[a-z][a-z0-9-]*(\.[a-z0-9][a-z0-9-]*)*$/)
  .max(80);
const text = (max: number) => z.string().max(max);
const SHA256 = z.string().regex(/^[0-9a-f]{64}$/);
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
  // "element-" names the pairs the site's own element defaults make (shared/element-defaults.ts ELEMENT_PAIR_PREFIX).
  id: z
    .string()
    .max(80)
    .refine((id) => !id.startsWith('element-'), 'A contrast pair ID can’t start with "element-", which the site’s own element styles use.'),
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
    // Its shape is the loader's to check (engine/rebuild-review.ts rebuildReviewProblems), with what a person can act on.
    rebuildReview: z.unknown().optional(),
    // Each one's shape is the loader's to check (shared/part-variables.ts handlesProblems), with the parts it names.
    handles: z.array(z.unknown()).max(8).optional(),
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
/** The most style variations a theme may have. */
const MAX_STYLE_VARIATIONS = 60;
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
const kitCover = z.strictObject({
  page: CONTENT_ID,
  viewport: z.enum(Object.keys(COVER_VIEWPORTS) as [CoverViewport, ...CoverViewport[]]),
  variation: CONTENT_ID.optional(),
  file,
  width: z.number().int().positive().max(10000),
  height: z.number().int().positive().max(10000),
  alt: text(400).min(1)
});
const siteKit = z.strictObject({
  ...card,
  siteTypes: z
    .array(z.enum(SITE_TYPES))
    .min(1)
    .refine((ids) => new Set(ids).size === ids.length, 'names a site type twice')
    .optional(),
  variation: CONTENT_ID.optional(),
  siteDescription: text(400).optional(),
  sampleSiteName: text(TEXT_LIMITS.siteName).min(1).optional(),
  header: packTree,
  footer: packTree,
  pages: z.array(kitPage).min(1).max(60),
  collections: z.array(kitCollection).max(20).optional(),
  // Each of its pages on every screen, in its own style and each of the theme's other style variations; the pack's own
  // file limit holds them to fewer.
  covers: z
    .array(kitCover)
    .max(60 * Object.keys(COVER_VIEWPORTS).length * (1 + MAX_STYLE_VARIATIONS))
    .optional(),
  shopSamples: SHOP_SAMPLES_SCHEMA.optional()
});

export const manifestSchema = z.strictObject({
  format: z.literal(PACK_FORMAT),
  schemaVersion: z.number().int(),
  id: z.string().regex(PACK_ID_RE),
  name: text(80).min(1),
  version: z.string().regex(PACK_VERSION_RE),
  license: z.string(),
  description: text(400),
  tags: z.array(text(60)).max(40).optional(),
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
  styleVariations: z.array(styleVariation).max(MAX_STYLE_VARIATIONS).optional(),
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
  // Its components checked to render the same without JavaScript (ThemePack.staticHtml): the loader holds each to the
  // component it names, and the generator honours them only from a release whose word it takes (attestsStaticHtml).
  staticHtml: z
    .record(ID, z.strictObject({ check: z.enum(STATIC_HTML_CHECK_KINDS), shipped: SHA256, unmarked: SHA256 }))
    .refine((rows) => Object.keys(rows).length <= 400, 'At most 400 components can be checked for plain HTML.')
    .optional(),
  files: z.record(file, z.strictObject({ size: z.number().int().nonnegative(), sha256: SHA256 }))
});
