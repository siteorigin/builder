/**
 * Looking at a design's cover in the startup chat (#5338): a model that can see pictures may look at the cover of a
 * design it is weighing, to judge its tone, type, density and layout from the page itself rather than from its words
 * alone. The startup chat (#5337, startup-chat.ts) offers view_design_cover only to such a model (`vision`), so one that
 * can't see pays nothing for it, in instructions or tools.
 *
 * The cover is the one New project's gallery shows the author for that design, page and style (designCovers): a file
 * of the installed release, read exactly as it was loaded, or a picture the theme catalogue offers, fetched and checked
 * by its SHA-256 (catalogue-images.ts). Nothing else is ever read or fetched. It reaches the model as a small JPEG made
 * in the media worker (renderCoverCopy), beside the result's words. When the cover can't be had (none was drawn, the
 * catalogue can't be reached and no copy of it is kept), the call fails with a short reason, and the model carries on
 * with what read_design says.
 */
import { z } from 'zod';
import { designCovers, designInventory, designPreviews } from '@catalogue/design-inventory';
import { pickWidth, pictureWidths, withFirstScreens, type KitCoverPage, type KitCoverShot, type KitViewport } from '@catalogue/kit-covers';
import type { CataloguePictures } from '@catalogue/catalogue-index';
import type { ThemePack } from '@catalogue/pack';
import { fold, type CatalogueImage, type CataloguePreviewsAnswer, type ThemeCatalogueView } from '@catalogue/theme-catalogue';
import { toolError, type ToolOutcome } from '@agent/result';
import { findStartupDesign } from '@agent/startup-design-tools';
import { cutAtWord } from '@agent/turn-name';
import type { ToolImage } from '@agent/types';
import { COVER_COPY_EDGE, type CoverCopyResult } from './project/media-client';
import type { StartupChatTool } from './startup-chat';

export const VIEW_DESIGN_COVER = 'view_design_cover';

const VIEWPORTS = ['desktop', 'phone'] as const satisfies readonly KitViewport[];

export const VIEW_DESIGN_COVER_ARGS = z.object({
  themeId: z.string().trim().min(1).max(80).describe('The theme’s ID, from search_designs.'),
  kitId: z.string().trim().min(1).max(80).describe('The kit’s ID, from search_designs.'),
  variation: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .optional()
    .describe('One of the theme’s styles, to see the design in it. Default: the kit’s own style.'),
  page: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .optional()
    .describe('A page of the kit, by its key from read_design. Default: Home, or the first page with a cover.'),
  viewport: z.enum(VIEWPORTS).optional().describe('The screen it is shown on. Default: desktop.')
});

const DESCRIPTION =
  'Look at a design’s cover: the first screen of one of its pages, as the author sees it in the gallery, given to you as a picture beside this result. Use it on the designs you are weighing to judge their tone, typography, density and layout before recommending them. Shows Home on a desktop unless you name another page (its key from read_design), a phone screen, or another of the theme’s styles. The result lists the kit’s other pages that have covers. Nothing is changed or downloaded.';
const BRIEF = 'Look at a design’s cover (themeId, kitId, optional variation, page key, viewport) to judge its look.';

/** The most of the kit's other pictured pages a result lists. */
const OTHER_PAGES = 8;

const FALLBACK = 'Judge the design from read_design instead.';
const OFFLINE = `This cover isn’t saved on this computer, and the theme catalog can’t be reached now. ${FALLBACK}`;
const UNREADABLE = `This cover could not be read. ${FALLBACK}`;
const UNCONVERTED = `This cover could not be made ready to look at. ${FALLBACK}`;
const CHANGED =
  'The design changed while its cover was read: its theme was installed, updated or withdrawn. Read it again with read_design before looking at its cover.';

export interface DesignCoverDeps {
  /** The catalogue's view and the themes installed now: what the startup chat's designs are read from (designInventory). */
  designs(): Promise<{ view: ThemeCatalogueView; installed: readonly ThemePack[] }>;
  /** File `file` of release `digest` of installed theme `pack` (none: the one loaded), exactly as it was loaded. */
  packFile(pack: string, file: string, digest: string | undefined): Promise<Buffer>;
  /** The picture the theme catalogue offers with this SHA-256, fetched or kept, checked against the index. */
  cataloguePicture(sha256: string): Promise<CatalogueImage>;
  /** Every picture of the release whose previews file has this SHA-256 (#5877), fetched or kept, checked against the index. */
  cataloguePreviews(sha256: string): Promise<CataloguePreviewsAnswer>;
  /** The cover's small JPEG for the model (renderCoverCopy), made in the media worker. */
  coverCopy(bytes: Buffer, mime: string, signal: AbortSignal): Promise<CoverCopyResult>;
}

const unavailable = (message: string) => toolError('VALIDATION_FAILED', message, { recoverable: false });

/** Arguments as a model may send them: a blank or null optional field is a field left out (startup-design-tools.ts). */
function withoutBlanks(args: unknown): unknown {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return args;
  return Object.fromEntries(
    Object.entries(args).filter(
      ([k, v]) => !(['variation', 'page', 'viewport'].includes(k) && (v === null || (typeof v === 'string' && !v.trim())))
    )
  );
}

/**
 * A kit's page as a model named it: by its key, else by its key or its title ignoring case and accents. `ambiguous`
 * lists the keys of the pages that share the title asked for.
 */
function findPage<P extends { key: string; title: string }>(pages: readonly P[], wanted: string): { found?: P; ambiguous?: string[] } {
  const exact = pages.find((p) => p.key === wanted);
  if (exact) return { found: exact };
  const key = fold(wanted);
  const byKey = pages.find((p) => fold(p.key) === key);
  if (byKey) return { found: byKey };
  const byTitle = pages.filter((p) => fold(p.title) === key);
  if (byTitle.length === 1) return { found: byTitle[0] };
  return byTitle.length ? { ambiguous: byTitle.map((p) => p.key) } : {};
}

const viewportsOf = (page: KitCoverPage) => VIEWPORTS.filter((v) => page[v]);

/** Where a cover's picture comes from, as one string: two covers with the same are the same picture. */
const sourceOf = (shot: KitCoverShot) => ('sha256' in shot.source ? shot.source.sha256 : `${shot.source.pack}\n${shot.source.file}`);

type Located =
  /** `uncovered`: the design is on offer, and no cover of what was asked for is listed. */
  | { ok: false; refusal: ToolOutcome; uncovered?: true }
  | {
      ok: true;
      design: { themeId: string; kitId: string; version: string; digest?: string; variation?: string };
      /** The catalogue's release the cover is of, when it is not the one installed (designCovers). */
      catalogueRelease?: string;
      page: KitCoverPage;
      viewport: KitViewport;
      shot: KitCoverShot;
      others: KitCoverPage[];
    };

/**
 * The cover `args` ask for, in the designs on offer now, or why there is none. `pictures` are every picture of its
 * theme's release, where the catalogue's index lists only the opening ones (designPreviews).
 */
function locate(
  args: z.infer<typeof VIEW_DESIGN_COVER_ARGS>,
  view: ThemeCatalogueView,
  installed: readonly ThemePack[],
  pictures?: CataloguePictures
): Located {
  const inventory = designInventory(view, installed);
  const found = findStartupDesign(inventory, args.themeId, args.kitId, args.variation);
  if (!found.ok) return found;
  const { theme, kit, style } = found;
  const covers = designCovers(view, installed, theme.id, kit.id, style?.id, pictures);
  // On offer as the inventory reads it, so the covers' reading of the same designs has it too.
  if (!covers) return { ok: false, refusal: unavailable(`${theme.name}’s ${kit.name} kit is no longer on offer.`) };
  const pages = withFirstScreens(covers.pages);
  const named = style ? ` in the ${style.name} style` : '';
  if (!pages.length)
    return {
      ok: false,
      uncovered: true,
      refusal: style
        ? toolError('VALIDATION_FAILED', `${theme.name}’s ${kit.name} kit has no cover${named}: leave variation out to see its own style.`)
        : unavailable(`${theme.name}’s ${kit.name} kit has no cover. ${FALLBACK}`)
    };
  const viewport = args.viewport ?? 'desktop';
  const list = (of: readonly KitCoverPage[]) =>
    of
      .slice(0, OTHER_PAGES)
      .map((p) => `${p.key} (${viewportsOf(p).join(' and ')})`)
      .join(', ');
  let page: KitCoverPage | undefined;
  if (args.page !== undefined) {
    const named = findPage(kit.pages, args.page);
    if (named.ambiguous)
      return {
        ok: false,
        refusal: toolError(
          'VALIDATION_FAILED',
          `More than one of ${kit.name}’s pages is called "${args.page}": name it by its key (${named.ambiguous.join(', ')}).`
        )
      };
    const asked = named.found;
    if (!asked)
      return {
        ok: false,
        refusal: toolError('VALIDATION_FAILED', `${kit.name} has no page "${args.page}". Pages with covers: ${list(pages)}.`)
      };
    page = pages.find((p) => p.key === asked.key);
    if (!page?.[viewport])
      return {
        ok: false,
        uncovered: true,
        refusal: toolError(
          'VALIDATION_FAILED',
          `${kit.name}’s ${asked.title} page has no ${viewport} cover${named}. Pages with covers: ${list(pages)}.`
        )
      };
  } else {
    page = pages.find((p) => p[viewport]);
    if (!page)
      return {
        ok: false,
        uncovered: true,
        refusal: toolError('VALIDATION_FAILED', `${kit.name} has no ${viewport} cover${named}. Pages with covers: ${list(pages)}.`)
      };
  }
  return {
    ok: true,
    design: {
      themeId: theme.id,
      kitId: kit.id,
      version: covers.version,
      ...(covers.digest !== undefined ? { digest: covers.digest } : {}),
      ...(style ? { variation: style.id } : {})
    },
    ...(covers.catalogueRelease !== undefined && 'sha256' in page[viewport]!.source ? { catalogueRelease: covers.catalogueRelease } : {}),
    page,
    viewport,
    shot: page[viewport]!,
    others: pages.filter((p) => p !== page)
  };
}

/**
 * view_design_cover, for the startup chat to offer a model that can see. Each call reads the designs on offer then, and
 * gives its picture only when its design, release and cover are still the same once the picture is ready.
 */
export function designCoverTool(deps: DesignCoverDeps): StartupChatTool {
  const schema = z.toJSONSchema(VIEW_DESIGN_COVER_ARGS, { unrepresentable: 'any', io: 'input' }) as Record<string, unknown>;
  delete schema.$schema;

  /** The picture's bytes and type, or why there are none. */
  async function picture(shot: KitCoverShot, digest: string | undefined): Promise<{ bytes: Buffer; mime: string } | ToolOutcome> {
    if ('pack' in shot.source) {
      try {
        // Covers travel beside a release as WebP (KitCover).
        return { bytes: await deps.packFile(shot.source.pack, shot.source.file, digest), mime: 'image/webp' };
      } catch {
        return unavailable(UNREADABLE);
      }
    }
    let got: CatalogueImage;
    try {
      // The width its copy for the model is made from, no more (#5652).
      const need = (COVER_COPY_EDGE * shot.width) / Math.max(shot.width, shot.height);
      got = await deps.cataloguePicture(pickWidth(pictureWidths(shot)!, need).sha256);
    } catch {
      return unavailable(UNREADABLE);
    }
    if (got.state === 'offline') return unavailable(OFFLINE);
    if (got.state !== 'ready') return unavailable(UNREADABLE);
    return { bytes: Buffer.from(got.bytes.buffer, got.bytes.byteOffset, got.bytes.byteLength), mime: got.type };
  }

  async function run(rawArgs: string, { signal }: { signal: AbortSignal }): Promise<ToolOutcome> {
    let parsed: unknown;
    try {
      parsed = rawArgs.trim() ? JSON.parse(rawArgs) : {};
    } catch {
      return toolError('INVALID_ARGUMENT', 'Arguments were not valid JSON.');
    }
    const r = VIEW_DESIGN_COVER_ARGS.safeParse(withoutBlanks(parsed));
    if (!r.success)
      return toolError(
        'INVALID_ARGUMENT',
        r.error.issues
          .slice(0, 6)
          .map((i) => `${i.path.join('.') || 'arguments'}: ${i.message}`)
          .join('; ')
      );
    const args = r.data;
    const before = await deps.designs();
    // Its other pages, styles and phone screens are listed apart from the index, with every picture of its release.
    const listed = designPreviews(before.view, before.installed, args.themeId);
    let pictures: CataloguePictures | undefined;
    let unread: ToolOutcome | undefined;
    if (listed) {
      const answer = await deps.cataloguePreviews(listed).catch(() => null);
      if (signal.aborted) return toolError('CANCELLED', 'Stopped.');
      if (answer?.state === 'ready') pictures = answer;
      // Without it, a cover its installed release carries, or the index lists, is still there to look at.
      else unread = unavailable(answer?.state === 'offline' ? OFFLINE : UNREADABLE);
    }
    const at = locate(args, before.view, before.installed, pictures);
    if (!at.ok) return (at.uncovered && unread) || at.refusal;
    if (signal.aborted) return toolError('CANCELLED', 'Stopped.');
    const read = await picture(at.shot, at.design.digest);
    if ('ok' in read) return read;
    if (signal.aborted) return toolError('CANCELLED', 'Stopped.');
    const copy = await deps.coverCopy(read.bytes, read.mime, signal).catch((): CoverCopyResult => ({ ok: false }));
    if (signal.aborted) return toolError('CANCELLED', 'Stopped.');
    if (!copy.ok) return unavailable(UNCONVERTED);
    // The picture is of the design as it was asked for: one installed, updated or withdrawn meanwhile is read again.
    const after = await deps.designs();
    const now = locate(args, after.view, after.installed, pictures);
    if (
      // Its release published again with other pictures names another list of them.
      designPreviews(after.view, after.installed, args.themeId) !== listed ||
      !now.ok ||
      now.design.themeId !== at.design.themeId ||
      now.design.kitId !== at.design.kitId ||
      now.design.version !== at.design.version ||
      now.design.digest !== at.design.digest ||
      now.design.variation !== at.design.variation ||
      now.catalogueRelease !== at.catalogueRelease ||
      now.page.key !== at.page.key ||
      sourceOf(now.shot) !== sourceOf(at.shot)
    )
      return toolError('VALIDATION_FAILED', CHANGED);
    if (signal.aborted) return toolError('CANCELLED', 'Stopped.');
    const { data, width, height } = copy.copy;
    const image: ToolImage = { mediaType: 'image/jpeg', data: data.toString('base64'), width, height, bytes: data.length };
    // Described as the designs are now: the same picture, its words read again.
    const others = now.others.slice(0, OTHER_PAGES);
    const alt = cutAtWord(now.shot.alt.replace(/\s+/g, ' ').trim(), 200);
    const { digest: _digest, ...design } = now.design;
    return {
      ok: true,
      content: {
        design,
        page: { key: now.page.key, title: now.page.title },
        viewport: now.viewport,
        ...(alt ? { shows: alt } : {}),
        ...(now.catalogueRelease !== undefined
          ? {
              coverRelease: now.catalogueRelease,
              note: `This cover is of the theme catalog’s ${now.catalogueRelease} release, not the ${now.design.version} installed, which may look different.`
            }
          : {}),
        picture: { attached: true, width, height },
        otherCovers: others.map((p) => ({ page: p.key, viewports: viewportsOf(p) })),
        ...(now.others.length > others.length ? { moreCovers: now.others.length - others.length } : {})
      },
      image
    };
  }

  return {
    definition: { name: VIEW_DESIGN_COVER, description: DESCRIPTION, brief: BRIEF, parameters: schema },
    vision: true,
    run
  };
}
