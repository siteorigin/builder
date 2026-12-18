/**
 * The design gallery (#4988): every site kit a project can be made from, the installed themes' and those the theme
 * catalogue offers, filtered by the kind of site and searched by name and tags; and the preview a card opens, a stage
 * with the kit's pages on a desktop, a phone or both (#4990, #5147), the other starting points of its theme and its
 * style variations.
 *
 * Nothing here belongs to a dialog (#5142): the gallery and its preview sit in New project's first step and can sit in
 * any other container, a full window included, sized by the room they are given. What the gallery lists is worked out
 * in lib/design-gallery.ts, and the state of its controls is held by useDesignGallery (lib/design-gallery-state.ts);
 * the dialog that makes a project from a design is NewProjectForm (ProjectDialogs.tsx).
 *
 * Every kit is pictured by the covers the catalogue lists, installed or not (a release carries none of its own): an
 * installed one as New project always framed it (StarterPicture), from what the catalogue lists of its release.
 */
import {
  Fragment,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
  type RefObject
} from 'react';
import {
  ArrowRight,
  Bookmark,
  Check,
  ChevronLeft,
  ChevronRight,
  CloudOff,
  Columns2,
  FileArchive,
  Info,
  LayoutTemplate,
  Monitor,
  RefreshCw,
  SearchX,
  Smartphone,
  Sparkles,
  X
} from 'lucide-react';
import type { SiteType } from '@catalogue/content';
import { coverVariation, stageDeviceFor, type KitCoverPage, type StageDevice } from '@catalogue/kit-covers';
import type { StarterId } from '@catalogue/starter-options';
import type { ProjectThemeNotice } from '@catalogue/theme-choices';
import { useOffline } from '../lib/connection';
import { useThemePictures } from '../lib/catalogue-previews';
import { downloadBlockedText } from '../lib/catalogue-project';
import {
  designInstalled,
  filterGallery,
  galleryFacetCounts,
  gallerySiteTypes,
  galleryTagSuggestions,
  themeContentFacts,
  type Design,
  type DesignKit,
  type DesignTheme,
  type GalleryControls,
  type GalleryMatches,
  type ShorterSearch
} from '../lib/design-gallery';
import { GalleryFacet, GallerySearch } from './GalleryFinder';
import type { GalleryRecovery } from '../lib/design-gallery-state';
import type { DesignSort } from '../lib/design-order';
import type { StyleFont } from '@catalogue/site-look';
import { formatBytes } from '../lib/storage';
import { useNearView } from '../lib/near-view';
import { rowStep } from '../lib/row-keys';
import { useI18n } from '../lib/i18n';
import { DesignGrid, useDesignGrid } from './DesignGrid';
import { DisclosureMark } from './Disclosure';
import {
  catalogueVariation,
  hasCovers,
  installedVariation,
  KitCoverCard,
  KitStage,
  PreviewsNote,
  VariationNote,
  type ShownVariation
} from './KitCoverPreview';
import { StarterPicture } from './StarterPicture';
import { Tooltip } from './Tooltip';
import { findTheme } from '@catalogue/index';
import { openingSections } from '@catalogue/opening-sections';
import { Tooltip } from './Tooltip';
import { Facts, Segmented, Spinner, type SegmentedOption } from './ui';
import './DesignGallery.css';

/**
 * What scrolls an element into view: the nearest container that scrolls its overflow (a dialog's body, a view's pane),
 * else the page. Chosen by its overflow style, not by whether it overflows now, so a step shorter than the one before
 * is still put back at the top of the same pane.
 */
export function scrollingAncestor(el: Element | null | undefined): HTMLElement | null {
  if (!el) return null;
  const doc = el.ownerDocument;
  const root = doc.documentElement;
  // The root's overflow is the page's, and so is the body's while the root's is visible on both axes (it is handed on
  // to the page): the page scrolls by the document's scrolling element. Otherwise a body with overflow scrolls itself.
  const rootStyle = getComputedStyle(root);
  const bodyIsPage = rootStyle.overflowX === 'visible' && rootStyle.overflowY === 'visible';
  for (let box = el.parentElement; box && box !== root; box = box.parentElement) {
    if (box === doc.body && bodyIsPage) continue;
    if (/auto|scroll/.test(getComputedStyle(box).overflowY)) return box;
  }
  return (doc.scrollingElement as HTMLElement | null) ?? null;
}

/** The variation a kit's preview names: the one chosen, else the kit's own, in the theme's own words and colours. */
export function shownVariation(theme: DesignTheme, kit: DesignKit | null, chosen: string): ShownVariation | undefined {
  const shown = chosen || kit?.variation;
  const choice = theme.choice;
  return choice.kind === 'installed'
    ? installedVariation(choice.theme, shown)
    : catalogueVariation(theme.name, choice.release.offers, shown);
}

/**
 * The covers a catalogue kit is pictured by in style `variation` (none: its own), and, when it has none in that style,
 * those in another, with that style: its own first, then each of its theme's others. `fell` says the picture is not in
 * the style asked for, which its tag and its card's description both say, from this one decision.
 */
export function coversToShow(
  theme: DesignTheme,
  kit: DesignKit,
  variation: string | undefined
): { covers: KitCoverPage[]; named?: ShownVariation; fell: boolean } {
  const covers = kit.coversIn(variation);
  if (hasCovers(covers)) return { covers, fell: false };
  const own = variation !== undefined && variation !== kit.variation ? kit.coversIn(undefined) : [];
  if (hasCovers(own)) return { covers: own, named: shownVariation(theme, kit, ''), fell: true };
  const other = theme.variations.find((v) => v.id !== (variation ?? kit.variation) && hasCovers(kit.coversIn(v.id)));
  return other ? { covers: kit.coversIn(other.id), named: shownVariation(theme, kit, other.id), fell: true } : { covers, fell: false };
}

/**
 * A starting point's picture in style `variation` (none: the kit's own): an installed theme's drawn as New project
 * draws it, a catalogue kit's by its covers in that style, fetched ahead of the gallery's when it is the design chosen
 * (`open`) rather than one card of the gallery.
 * `siteName`: the name being typed, which a drawn page's header shows (setup has one; browsing doesn't).
 */
export function DesignPicture({
  theme: listed,
  starter,
  variation,
  siteName = '',
  open,
  anyStyle,
  nameStyle = !anyStyle,
  stylePreview,
  flick,
  lead
}: {
  theme: DesignTheme;
  starter: StarterId;
  variation?: string;
  siteName?: string;
  /** The key of the page to picture a kit by rather than its Home, where it has a cover of it (Welcome's, #5807). */
  lead?: string;
  open?: boolean;
  /**
   * An installed kit's picture names its style on it: not on a gallery's card, where every picture is in the style it
   * is offered in, nor where the style is named beside the picture (the naming step's summary).
   */
  nameStyle?: boolean;
  /**
   * A gallery card's picture (#5146): a catalogue kit with no cover in style `variation` is pictured by its covers in
   * another of its theme's styles, named on the picture, rather than by no picture at all.
   */
  anyStyle?: boolean;
  /**
   * The design pictured alone, in the style it would be made in (a recommendation, the naming summary): a kit with no
   * cover in that style is shown by a sheet of the style, said to be a style preview, rather than by another style's
   * covers, a page sketched from the theme's small section thumbnails enlarged past what they were drawn for, or a
   * blank mark.
   */
  stylePreview?: boolean;
  /** A design card previews the rest of the pictured page while hovered. */
  flick?: boolean;
}) {
  // The index lists a kit's opening covers, in its own style (#5877): its whole pages, which a card dwelt on swipes
  // through, and its covers in another style are read once they are to be shown.
  const own = listed.kits.find((k) => k.id === starter);
  const dwelt = useDwell(!!flick);
  const restyled = !!own && coverVariation(own.variation, variation) !== undefined && !hasCovers(own.coversIn(variation));
  const { theme } = useThemePictures(listed, dwelt || restyled);
  const kit = theme.kits.find((k) => k.id === starter);
  if (stylePreview && kit && !hasCovers(kit.coversIn(variation))) {
    const styleId = variation || kit.variation;
    const drawnIn = styleId ? theme.variations.find((v) => v.id === styleId) : undefined;
    const style = shownVariation(theme, kit, variation ?? '') ?? { name: `${theme.name} default`, swatches: theme.swatches };
    const type = drawnIn ? drawnIn.type : theme.type;
    // A style with nothing to show (a catalogue default that lists no colours) keeps the picture there was.
    if (style.swatches.length > 0 || type?.length) return <StylePreview name={style.name} swatches={style.swatches} type={type} />;
  }
  if (!theme.download)
    return (
      <StarterPicture
        starter={starter}
        siteName={siteName}
        themeId={theme.id}
        variation={variation}
        covers={kit?.coversIn(variation) ?? []}
        flick={flick}
        lead={lead}
        nameStyle={nameStyle}
        // A card's picture is the card (tokens.css): a kit with no cover is drawn as its Home alone, edge to edge.
        homeOnly={anyStyle}
      />
    );
  const none = (
    <span className="starter-art design-none" aria-hidden="true">
      <LayoutTemplate />
    </span>
  );
  const { covers, named } = anyStyle ? galleryCovers(theme, kit, variation) : { covers: kit?.coversIn(variation) ?? [], named: undefined };
  if (!hasCovers(covers)) return none;
  return (
    <KitCoverCard className="starter-art cover" pages={covers} lead={lead} variation={named} fallback={none} open={open} flick={flick} />
  );
}

/** "Centered hero, Split hero or Screenshot hero". */
const anyOf = new Intl.ListFormat('en-GB', { type: 'disjunction' });

/**
 * What New project's picture of the blank site shows, in words: its one empty page, and the theme's opening sections
 * the canvas offers on it in the style chosen (catalogue/opening-sections).
 */
function blankDescription(themeId: string, variation?: string): string {
  const pack = findTheme(themeId);
  const names = pack ? openingSections(pack, { variation }).map((s) => s.name) : [];
  return names.length
    ? `One empty Home page with your header and footer. On the canvas, start it from a ${anyOf.format(names)}, or leave it empty.`
    : 'One empty Home page with your header and footer. Its first section is added on the canvas.';
}

/** How long a pointer rests on a card before the list of its design's pictures is asked for: not one it just crosses. */
const DWELL_MS = 120;

/** Whether `on` has held for DWELL_MS. */
function useDwell(on: boolean): boolean {
  const [held, setHeld] = useState(false);
  useEffect(() => {
    if (!on) return;
    const timer = setTimeout(() => setHeld(true), DWELL_MS);
    return () => {
      clearTimeout(timer);
      setHeld(false);
    };
  }, [on]);
  return on && held;
}

/**
 * The covers a gallery card pictures `kit` by in style `variation` (DesignPicture's `anyStyle`, #5146): its own in that
 * style, else, for a catalogue theme, in the kit's own style when another was asked for, else in the first of its
 * theme's other styles that has any, `named` for the style they are in. Welcome's cards open their preview on the page
 * these picture (#5807).
 */
export function galleryCovers(
  theme: DesignTheme,
  kit: DesignKit | undefined,
  variation?: string
): { covers: KitCoverPage[]; named?: ShownVariation } {
  if (!kit) return { covers: [] };
  const { covers, named } = coversToShow(theme, kit, variation);
  return { covers, named };
}

/** Every button that previews a design is one hover target, including its caption. A tap opens the preview directly. */
export function DesignCard({
  theme,
  starter,
  variation,
  lead,
  stylePreview,
  swipe = true,
  children,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  theme: DesignTheme;
  starter: StarterId;
  variation?: string;
  /** The page its picture shows rather than Home (DesignPicture). */
  lead?: string;
  /** The design pictured in the style it would be made in, a style preview where it has no cover in it (DesignPicture). */
  stylePreview?: boolean;
  /** Its page swipes under the pointer: not where a press does something other than preview it (a carousel's next). */
  swipe?: boolean;
}) {
  const [hovered, setHovered] = useState(false);
  useEffect(() => {
    if (!hovered) return;
    const motion = matchMedia('(prefers-reduced-motion: reduce)');
    const stop = () => setHovered(false);
    motion.addEventListener('change', stop);
    return () => motion.removeEventListener('change', stop);
  }, [hovered]);
  return (
    <button
      {...props}
      type="button"
      onPointerEnter={(e) => {
        if (props.disabled || e.pointerType === 'touch' || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
        setHovered(true);
      }}
      onPointerLeave={() => setHovered(false)}
      onPointerCancel={() => setHovered(false)}
    >
      <DesignPicture
        theme={theme}
        starter={starter}
        variation={variation}
        lead={lead}
        anyStyle
        stylePreview={stylePreview}
        flick={hovered && swipe && !props.disabled}
      />
      {children}
    </button>
  );
}

/**
 * The theme a design comes from, said under its name in muted type, and, when it is on this computer already, a plain
 * Installed status (#5146), unless `mark` says the status tells this design from no other (every design in sight is
 * installed): a mark on every card is a status report, not a difference. What a download involves is said where it
 * happens, in the preview and as the site is named.
 */
export function ThemeLine({
  theme,
  id,
  mark = true,
  pages
}: {
  theme: DesignTheme;
  id?: string;
  mark?: boolean;
  /** How many pages the design makes, said after its theme where its card has no description to say what it is. */
  pages?: number;
}) {
  // The theme first, so every theme in a row starts on one edge; the status after it, at the line's end, where a theme
  // name cut short gives way to it rather than hiding it (DesignGallery.css, docs/ui-copy.md).
  return (
    <span className="design-theme" id={id}>
      <span className="design-theme-name">
        {theme.name} theme
        {pages ? `, ${pages === 1 ? '1 page' : `${pages} pages`}` : ''}
      </span>
      {mark && designInstalled(theme) && (
        <>
          <span className="sr-only">, </span>
          <span className="badge design-installed">
            <Check aria-hidden="true" />
            Installed
          </span>
        </>
      )}
      {/* A pause before a description read after it. */}
      <span className="sr-only">.</span>
    </span>
  );
}

/**
 * Which marks tell the designs in sight apart (#5146, #5149): Installed when some of their themes are on this computer
 * and some are not, New when some are new and some are not. A first run, where every design is new and every one
 * installed, marks none: the rail's New on Themes says it once.
 */
export function designMarks(designs: readonly Design[], fresh?: ReadonlySet<string>): { installed: boolean; fresh: boolean } {
  const installed = designs.filter((d) => designInstalled(d.theme)).length;
  const isNew = fresh ? designs.filter((d) => fresh.has(d.key)).length : 0;
  return {
    installed: installed > 0 && installed < designs.length,
    fresh: isNew > 0 && isNew < designs.length
  };
}

/**
 * A design's name on its card, with New before it when it appeared since the Themes view was last opened, or recently
 * (#5149): a plain status, the neutral badge, as the rail's New on Themes is, first so a name cut short never hides it.
 * The accent stays for selection and the primary action.
 */
export function DesignName({ name, id, newId, isNew }: { name: string; id: string; newId: string; isNew?: boolean }) {
  return (
    <span className="design-name">
      {isNew && (
        <span className="badge design-new" id={newId}>
          New
          <span className="sr-only">, </span>
        </span>
      )}
      <strong id={id}>{name}</strong>
    </span>
  );
}

/**
 * A card's New mark, on its cover's corner rather than beside its name: the name line then holds the name and what a
 * click does on every card alike, and the mark still reads first. Named by `id` for the card's description.
 */
export function CoverNew({ id }: { id: string }) {
  return (
    <span className="badge design-new design-cover-new" id={id}>
      New
      <span className="sr-only">, </span>
    </span>
  );
}

/**
 * Saves a design from its card, or takes it off the saved ones (#6987): a button beside the card's own, on the corner of
 * its picture that New leaves free. Shown on the card under the pointer or keyboard, and always on one saved.
 */
function SaveToggle({ design, saved, onToggle }: { design: Design; saved: boolean; onToggle: () => void }) {
  return (
    <Tooltip label={saved ? 'Remove from saved designs' : 'Save design'}>
      <button
        type="button"
        className="design-save"
        aria-pressed={saved}
        aria-label={`Save ${design.kit.name} from ${design.theme.name}`}
        onClick={onToggle}
        // A key held down presses once, rather than saving and removing in turn.
        onKeyDown={(e) => {
          if (e.repeat && e.key === 'Enter') e.preventDefault();
        }}
      >
        <Bookmark aria-hidden="true" />
      </button>
    </Tooltip>
  );
}

/**
 * Where keyboard focus starts in a gallery inside `within`: its search when it offers one, else its first design, else
 * (no design to show, the catalogue out of reach) the first way on its notice offers, Try again or a theme file, else
 * (its designs still loading) the gallery itself, which hands focus on as soon as it has somewhere to start, else
 * (loaded with no design, only themes without one) the host's way to start a blank site, marked `data-gallery-blank`
 * wherever the host puts it (its dialog's footer, or beside the Themes title), so focus never rests on a gallery that
 * draws no ring for it.
 */
export function galleryStart(within: ParentNode | null | undefined): HTMLElement | null {
  return (
    within?.querySelector<HTMLElement>('.np-gallery .np-search input') ??
    within?.querySelector<HTMLElement>('.np-gallery .design-card') ??
    within?.querySelector<HTMLElement>('.np-gallery .np-offline-actions button:not(:disabled)') ??
    within?.querySelector<HTMLElement>('.np-gallery[data-loading]') ??
    // The host's button may sit outside the gallery's container: in New project's footer, or beside the Themes title.
    blankStart(within) ??
    within?.querySelector<HTMLElement>('.np-gallery') ??
    null
  );
}

/** The host's way to start a blank site: inside `within`, else in the dialog or view around it. */
function blankStart(within: ParentNode | null | undefined): HTMLElement | null {
  const selector = '[data-gallery-blank]:not(:disabled)';
  const host = within instanceof Element ? within.closest('.modal, .themes-view') : null;
  return within?.querySelector<HTMLElement>(selector) ?? host?.querySelector<HTMLElement>(selector) ?? null;
}

/** Restore a gallery's focus, including a card outside the first rows drawn on the way back from its preview. */
export function focusGallery(
  root: HTMLElement | null,
  body: HTMLElement | null,
  grid: ReturnType<typeof useDesignGrid>,
  back: { key: string; scroll: number | null } | null,
  block: ScrollLogicalPosition = 'nearest'
) {
  const start = galleryStart(root);
  if (!back || !root) {
    start?.focus();
    return;
  }
  const selector = `.design-card[data-design="${CSS.escape(back.key)}"]`;
  const focus = () => {
    const card = root.querySelector<HTMLElement>(selector);
    (card ?? start)?.focus({ preventScroll: !!card && (back.scroll !== null || block === 'center') });
    // A changed list or a different design chosen in the preview may put the card outside the restored view.
    card?.scrollIntoView({ block });
  };
  // Home continues at a card near the start. Focus it as soon as it is drawn, before a check can refresh the list.
  const busy = () => root.querySelector('.np-gallery[aria-busy="true"]');
  if (!busy() && (!grid.reveal.current || (back.scroll === null && root.querySelector(selector)))) {
    if (body && back.scroll !== null) body.scrollTop = back.scroll;
    focus();
    return;
  }
  // Keep focus inside the dialog until the requested row is available.
  start?.focus({ preventScroll: true });
  // A catalogue check may be repeating the search under the preview. Its old cards are inert. Wait for the
  // results and their first layout before revealing a row, unless the person moved on in the meantime.
  let frame: number;
  const cancel = () => {
    cancelAnimationFrame(frame);
    if (grid.afterSearch.current === restore) grid.afterSearch.current = null;
    start?.removeEventListener('input', cancel);
  };
  const restore = () => {
    grid.afterSearch.current = null;
    frame = requestAnimationFrame(() => {
      if (busy()) {
        grid.afterSearch.current = restore;
        return;
      }
      start?.removeEventListener('input', cancel);
      const at = root.ownerDocument.activeElement;
      if (at && at !== root.ownerDocument.body && at !== start && !at.matches('.np-gallery')) return;
      if (grid.reveal.current) grid.reveal.current(back.key, back.scroll);
      else if (body && back.scroll !== null) body.scrollTop = back.scroll;
      focus();
    });
  };
  start?.addEventListener('input', cancel);
  restore();
  return cancel;
}

/**
 * A design's styles on a showcase card: the kit's own first, then its theme's other style variations, each by its
 * colours, named for a screen reader.
 */
/** The most styles a card pictures. */
const STYLE_PICS_MAX = 6;

function DesignStyles({ design, id }: { design: Design; id: string }) {
  // Its covers in each style are read as its card nears the screen (#5877): only a gallery of a few designs shows them.
  const styled = useRef<HTMLSpanElement>(null);
  const near = useNearView(styled, design.theme.previews !== undefined);
  const { theme } = useThemePictures(design.theme, near === true);
  const kit = theme.kits.find((k) => k.id === design.kit.id) ?? design.kit;
  const own = shownVariation(theme, kit, '');
  const styles = [
    { key: '', name: own?.name ?? `${theme.name} default`, swatches: own?.swatches ?? theme.swatches },
    ...theme.variations.filter((v) => v.id !== kit.variation).map((v) => ({ key: v.id, name: v.name, swatches: v.swatches }))
  ];
  if (styles.length < 2) return null;
  // Each style by the design's Home drawn in it (#5133), light or dark and its colours at a glance, named in words for a
  // screen reader. A theme with many styles shows its first few, and the count says how many there are. Where any of
  // them has no picture, or the card is too narrow for a picture to be read (DesignGallery.css), each is its colours
  // instead, as separate squared chips: a page drawn smaller than that is only a smudge.
  const shown = styles.slice(0, STYLE_PICS_MAX).map((v) => ({ ...v, home: kit.coversIn(v.key || kit.variation)[0] }));
  const pictured = shown.every((v) => v.home);
  // As chips, the groups that don't fit the card wrap onto a line that is cut away (DesignGallery.css): how many are on
  // the first line is measured, so those cut away are counted beside the rest (+2) rather than missed.
  const lineRef = useRef<HTMLSpanElement>(null);
  const [fit, setFit] = useState(shown.length);
  useLayoutEffect(() => {
    const line = lineRef.current;
    if (!line) return;
    const measure = () => {
      const groups = [...line.children] as HTMLElement[];
      const onFirstLine = () => {
        const top = groups[0]?.offsetTop ?? 0;
        return groups.filter((g) => g.offsetTop === top).length;
      };
      // Whether every group fits is asked of the whole width, with the count of those cut away (+1) set aside: the room
      // it takes would otherwise keep the last group wrapped once the card is wide enough again, and so keep itself.
      const rest = line.parentElement?.querySelector<HTMLElement>('.design-styles-rest') ?? null;
      if (rest) rest.style.display = 'none';
      let n = onFirstLine();
      if (rest) rest.style.display = '';
      if (rest && n < groups.length) n = onFirstLine();
      setFit(n);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const watch = new ResizeObserver(measure);
    watch.observe(line);
    return () => watch.disconnect();
  }, [shown.length]);
  const rest = fit < shown.length ? styles.length - fit : 0;
  return (
    <span ref={styled} className="design-styles" id={id}>
      <span className="design-styles-pics" aria-hidden="true" data-mode={pictured ? 'pics' : 'chips'} data-count={shown.length}>
        <span ref={lineRef} className="design-styles-line">
          {shown.map((v) => (
            <span key={v.key} className="design-style">
              {pictured && v.home && <KitCoverCard className="design-style-pic" pages={[v.home]} fallback={null} />}
              <span className="np-swatches design-style-chips">
                {v.swatches.slice(0, 3).map((c, k) => (
                  <i key={k} style={{ background: c }} />
                ))}
              </span>
            </span>
          ))}
        </span>
        {rest > 0 && <span className="design-styles-rest">+{rest}</span>}
      </span>
      <span className="design-styles-count">
        {styles.length} styles<span className="sr-only">: {styles.map((v) => v.name).join(', ')}</span>
      </span>
    </span>
  );
}

/**
 * What the gallery says about the themes it offers: a saved copy of the catalogue, none in reach, or no theme at all.
 * Each says so beside its mark, with what can be done right under the words. With no design to show at all (`empty`),
 * it is the whole of the gallery, set in the middle of the room.
 */
function GalleryNotice({
  notice,
  onRetry,
  onInstallFile,
  installing,
  noneInstalled,
  fileElsewhere,
  empty
}: {
  notice: ProjectThemeNotice | null;
  onRetry: () => void;
  onInstallFile: () => void;
  installing: boolean;
  noneInstalled: boolean;
  fileElsewhere: boolean;
  empty: boolean;
}) {
  if (!notice)
    return (
      <p className="np-notice" role="status">
        <Spinner decorative /> Loading designs…
      </p>
    );
  // With nothing else in the room, the way to a theme is the one action, at full size.
  const lead = empty && notice.kind !== 'online' && !notice.canRetry;
  const fromFile = (
    <button type="button" className={lead ? 'btn btn-primary' : empty ? 'btn' : 'btn btn-sm'} disabled={installing} onClick={onInstallFile}>
      <FileArchive aria-hidden="true" />
      Install theme from file…
    </button>
  );
  // No theme installed yet (#5060), with the catalogue fresh: a design's theme downloads when the site is made, and a
  // theme file is a click away too. Said in one quiet line under the tools, a hint rather than a step to take, since
  // nothing is wrong. A host that says it itself (the Themes view's lede and its Manage themes menu) has the gallery say
  // nothing. A check under way says nothing either: its answer updates the designs in place (#5137).
  if (noneInstalled && notice.kind === 'online')
    return fileElsewhere ? null : (
      <p className="np-notice np-none-installed" data-notice="none-installed">
        <Info aria-hidden="true" />
        <span role="status">Choose any design: its theme is downloaded when you create your site.</span>
        <button type="button" className="btn btn-sm" disabled={installing} onClick={onInstallFile}>
          <FileArchive aria-hidden="true" />
          Install theme from file…
        </button>
      </p>
    );
  if (notice.kind === 'online') return null;
  return (
    <div className="scope-note info np-offline" data-notice={notice.kind} data-empty={empty ? '' : undefined}>
      {notice.kind === 'no-theme' && empty ? <LayoutTemplate aria-hidden="true" /> : <CloudOff aria-hidden="true" />}
      <span className="np-offline-body">
        {/* The words alone are announced, never its buttons' labels with them. */}
        <span className="np-offline-text" role="status">
          {notice.kind === 'no-theme' && empty && <strong className="np-offline-title">No themes yet</strong>}
          <span>{notice.message}</span>
          <span className="np-offline-reason">{notice.reason}</span>
        </span>
        <span className="np-offline-actions">
          <RetryButton notice={notice} onRetry={onRetry} large={empty} />
          {notice.kind === 'no-theme' && fromFile}
        </span>
      </span>
    </div>
  );
}

/**
 * Try again, while the catalogue can be checked: Checking… while a check is under way, still focusable then, so the key
 * pressed on it keeps its place while the answer comes.
 */
/** Try again, for a catalogue out of reach; `large` where it is the gallery's one way on (no design to show). */
export function RetryButton({ notice, onRetry, large }: { notice: ProjectThemeNotice; onRetry: () => void; large?: boolean }) {
  const offline = useOffline();
  if (offline || notice.kind === 'online' || !notice.canRetry) return null;
  const checking = notice.checking;
  return (
    <button
      type="button"
      className={large ? 'btn btn-primary' : 'btn btn-sm'}
      aria-disabled={checking || undefined}
      onClick={() => !checking && onRetry()}
    >
      {notice.checking ? <Spinner decorative /> : <RefreshCw aria-hidden="true" />}
      {notice.checking ? 'Checking…' : 'Try again'}
    </button>
  );
}

/**
 * A design whose theme has to be downloaded, and can't be now (#5137): a saved copy of the catalogue, or one found out
 * of reach since the design was chosen. The design stays on show; this says it needs a connection, with Try again. The
 * dialog's own status line reads it out as it appears (it may appear under the cursor, as a check answers).
 */
export function DownloadBlocked({ theme, notice, onRetry }: { theme: string; notice: ProjectThemeNotice; onRetry: () => void }) {
  const canRetry = useOffline() || (notice.kind !== 'online' && notice.canRetry);
  return (
    <div className="scope-note info np-offline np-download-blocked" data-blocked="">
      <span className="np-offline-text">
        <span>{downloadBlockedText(theme, canRetry)}</span>
        {notice.kind !== 'online' && notice.reason && <span className="np-offline-reason">{notice.reason}</span>}
      </span>
      <span className="np-offline-actions">
        <RetryButton notice={notice} onRetry={onRetry} />
      </span>
    </div>
  );
}

/** The names of the orders a gallery sorts its designs in (#5149). */
// The catalogue's rating is its editorial pick, so its order is named for that, never as a review score (#5675).
const SORT_NAMES: Record<DesignSort, string> = { hot: 'Hot', newest: 'Newest', top: 'Top picks', name: 'Name' };
/**
 * What each order puts first, said under its name in the list. A search in the Hot or Top picks order puts the closest
 * matches first (useGallerySort), so while one is under way Hot is named for what it then is: Best match.
 */
const SORT_ABOUT: Record<DesignSort, string> = {
  hot: 'Featured and rising themes first',
  newest: 'The latest designs first',
  top: 'Our editors’ picks first',
  name: 'A to Z by design name'
};
function sortOption(sort: DesignSort, searching: boolean) {
  if (searching && sort === 'hot') return { value: sort, label: 'Best match', detail: 'Closest matches, then the hottest themes' };
  if (searching && sort === 'top') return { value: sort, label: SORT_NAMES.top, detail: 'Closest matches, then our editors’ picks' };
  return { value: sort, label: SORT_NAMES[sort], detail: SORT_ABOUT[sort] };
}

/**
 * The Sort a gallery of designs is ordered by, the same control wherever designs are listed (the Themes view, New
 * project, Home): labelled, as wide as its widest order, its list lined up with its end. `searching`: a search is under
 * way, so Hot is Best match.
 */
export function DesignSortFacet({
  value,
  options,
  onChange,
  searching = false
}: {
  value: DesignSort;
  options: readonly DesignSort[];
  onChange: (sort: DesignSort) => void;
  searching?: boolean;
}) {
  return (
    <GalleryFacet
      className="np-sort-facet"
      label="Sort"
      shownLabel
      steady={options.map((o) => sortOption(o, true).label)}
      // At the line's end: its list opens back over the designs it orders, not past them.
      align="end"
      value={value}
      options={options.map((o) => sortOption(o, searching))}
      onChange={onChange}
    />
  );
}

const designCount = (n: number) => (n === 1 ? '1 design' : `${n} designs`);

/** Words named in a sentence, each in quotes: “a”, “b” and “c”. */
function quoted(words: readonly string[]): string {
  const each = words.map((w) => `“${w}”`);
  return each.length > 1 ? `${each.slice(0, -1).join(', ')} and ${each[each.length - 1]}` : (each[0] ?? '');
}

/**
 * The gallery: a search, the kinds of site to filter by, the designs found as cards, and the starting points that are
 * no design, a blank site and, in development, the showcase. A card opens its design's preview. A container that sorts
 * the designs (the Themes view, #5149) passes `sort` and the designs `found` in its order; `fresh` marks the New ones.
 */
export function DesignGallery({
  grid,
  searching,
  designs,
  found,
  types,
  type,
  onType,
  themes,
  theme,
  onTheme,
  localFilter,
  controls,
  query,
  onQuery,
  notice,
  onRetry,
  onInstallFile,
  installing,
  noneInstalled = false,
  onOpen,
  total,
  blankOffered = false,
  searchRef,
  sort,
  fresh,
  matches = null,
  shorter = [],
  recovery,
  onAskForDesigns,
  fileElsewhere = false,
  shortlist
}: {
  grid: ReturnType<typeof useDesignGrid>;
  searching: boolean;
  designs: readonly Design[];
  found: readonly Design[];
  /** The kinds of site that narrow the designs. */
  types: readonly SiteType[];
  type: SiteType | null;
  onType: (type: SiteType | null) => void;
  /** The themes the designs come from, and the one they are narrowed to. */
  themes: readonly DesignTheme[];
  theme: string | null;
  onTheme: (theme: string | null) => void;
  localFilter?: { active: boolean; change: (active: boolean) => void };
  /** How the designs are laid out, and which controls have something to narrow (galleryControls). */
  controls: GalleryControls;
  query: string;
  onQuery: (query: string) => void;
  notice: ProjectThemeNotice | null;
  onRetry: () => void;
  onInstallFile: () => void;
  installing: boolean;
  /** No theme is installed yet: a theme file is offered whatever the catalogue says. */
  noneInstalled?: boolean;
  onOpen: (design: Design) => void;
  /** How many designs are on offer before On this computer narrows `designs`: the whole its count is a part of. */
  total?: number;
  /** The host offers a blank site beside the gallery (marked `data-gallery-blank`): a gallery with no design says so. */
  blankOffered?: boolean;
  searchRef: RefObject<HTMLInputElement | null>;
  /** The order `found` is in and the orders it can be put in, with a way to choose: absent, the designs aren't sorted here. */
  sort?: { value: DesignSort; options: readonly DesignSort[]; onChange: (sort: DesignSort) => void };
  /** The designs to mark New, by key. */
  fresh?: ReadonlySet<string>;
  /** What the search found, by design: what each choice of the filters is counted against. */
  matches?: GalleryMatches | null;
  /** Searches with fewer of the words typed that find designs, when all of them together find none (#6818). */
  shorter?: readonly ShorterSearch[];
  /** The ways on from a search that finds nothing and has no shorter one (#6927). */
  recovery?: GalleryRecovery;
  /** Where the AI design finder can be reached: asks it for designs for the words searched (#6927). */
  onAskForDesigns?: (query: string) => void;
  /** The host offers a theme file itself (the Themes view's Manage themes menu): the gallery doesn't. */
  fileElsewhere?: boolean;
  /** Where designs can be saved to come back to (New project, #6987): those saved, by key, and a card's Save pressed. */
  shortlist?: { saved: ReadonlySet<string>; toggle: (design: Design) => void };
}) {
  const { t } = useI18n('welcome');
  const localLabel = useI18n('settings').t('downloads.localOnly');
  const uid = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    scroller.current = scrollingAncestor(rootRef.current);
  }, []);
  useLayoutEffect(() => {
    if (!searching) grid.afterSearch.current?.();
  }, [grid, searching]);
  const local = !!localFilter?.active;
  const filtered = !!type || !!theme || !!query.trim() || local;
  // Once the designs have been narrowed, how many are found is said every time it changes, Show all designs included,
  // so taking a filter away is heard as well as putting one on.
  const [narrowed, setNarrowed] = useState(false);
  if (filtered && !narrowed) setNarrowed(true);
  // So is a change to how many there are at all (a check of the catalogue answering), once the first count has settled.
  const [firstTotal, setFirstTotal] = useState<number | null>(null);
  if (notice && firstTotal === null && designs.length > 0) setFirstTotal(designs.length);
  if (!narrowed && firstTotal !== null && designs.length !== firstTotal) setNarrowed(true);
  const showcase = controls.layout === 'showcase';
  // A sort is offered only where there is a grid to order and more than one way to order it: a showcase of a few is
  // read at a glance, in the order it is offered.
  const sorting = !showcase && !!sort && sort.options.length > 1;
  const marks = useMemo(() => designMarks(found, fresh), [found, fresh]);
  const themeName = theme ? themes.find((th) => th.id === theme)?.name : undefined;
  // Every filter off, the search and On this computer included; the order stays as chosen.
  const clear = () => {
    onQuery('');
    onType(null);
    onTheme(null);
    if (local) localFilter?.change(false);
  };
  // Focus left with what held it (a search or a card taken away as the designs changed), or held by the gallery itself
  // while it had nothing to start on: it goes where the gallery starts, as the designs change and as loading settles
  // into a notice whose actions are the way on. Focus anywhere else stays put, the dialog around the gallery included
  // (a click on its other content).
  const empty = found.length === 0 && !controls.search;
  useEffect(() => {
    const root = rootRef.current;
    const active = root?.ownerDocument.activeElement;
    if (!root || (active && active !== root.ownerDocument.body && active !== root)) return;
    galleryStart(root.parentElement)?.focus({ preventScroll: true });
  }, [controls.search, found, notice, installing]);
  // How many designs are in sight, in words a sighted person can read too (the status below says it aloud).
  // The whole is every design on offer, so On this computer reads as the other filters do (3 of 40), and a computer
  // with none of them on it says 0 of 40 rather than that there are no designs.
  const whole = Math.max(total ?? 0, designs.length);
  const countShown = !!notice && whole > 0 && (filtered || !showcase);
  // What the status says aloud as it changes: the whole as well as the part, so a catalogue that grows while the same
  // designs are found is heard too. Seen, a part is said as "4 of 69", beside the whole's "69 designs", so it never takes
  // more room than the whole and moves the line; the count keeps the room of the longer of the two for this many.
  const part = filtered && found.length !== whole;
  const countText = part ? `${found.length} of ${designCount(whole)}` : designCount(found.length);
  const countEl = (
    <span className="np-gallery-count" aria-hidden="true" data-most={designCount(whole)} data-part={`${whole} of ${whole}`}>
      <span>{part ? `${found.length} of ${whole}` : designCount(whole)}</span>
    </span>
  );
  // What the shorter searches offered for a search that found nothing find (#6818): shown over them, and said aloud with
  // the count, so arriving once the words have been searched alone they are heard as well as seen.
  const shorterText = !found.length
    ? shorter.length === 1
      ? `Without ${quoted(shorter[0].dropped)}, ${designCount(shorter[0].count)} ${shorter[0].count === 1 ? 'matches' : 'match'} “${shorter[0].query}”.`
      : shorter.length
        ? 'Fewer of the words find designs.'
        : ''
    : '';
  // How many designs each choice of a filter leaves, the other filters and the search applied (galleryFacetCounts).
  const counts = useMemo(() => galleryFacetCounts(designs, { type, theme, matches }), [designs, type, theme, matches]);
  // The catalogue's tags that finish the words typed, among the designs the filters leave.
  const suggestions = useMemo(
    () => (controls.search ? galleryTagSuggestions(filterGallery(designs, { type, theme }), query) : []),
    [controls.search, designs, type, theme, query]
  );
  const kinds = controls.types && types.length > 0;
  // A search that finds nothing, with no shorter one to offer (#6927): the kinds of site holding designs, counted with
  // the theme and On this computer kept and the search left out, since that is what browsing one shows.
  const elsewhere = !!query.trim() && !!recovery && !recovery.checking && shorter.length === 0;
  const browsable = useMemo(() => galleryFacetCounts(designs, { type: null, theme, matches: null }).kinds, [designs, theme]);
  const browseKinds = gallerySiteTypes(designs).filter((id) => browsable.get(id));
  // A choice that would leave no design is listed, and says so, but isn't chosen (the one chosen always can be).
  const kindOptions = [
    { value: '', label: 'Any kind of site', status: designCount(counts.kinds.get(null) ?? 0) },
    // With the kind browsed from an empty search (#6927), which may be one the filter leaves out.
    ...(type && !types.includes(type) ? [...types, type] : types).map((id) => {
      const n = counts.kinds.get(id) ?? 0;
      return !n && type !== id
        ? { value: id as string, label: t(`siteType.${id}`), detail: 'No matches', disabled: true }
        : { value: id as string, label: t(`siteType.${id}`), status: designCount(n) };
    })
  ];
  // The themes by name, so one of dozens is found where it is expected, each with how many designs it has here.
  const themeOptions = [
    { value: '', label: 'All themes', status: designCount(counts.themes.get(null) ?? 0) },
    ...[...themes]
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((th) => {
        const n = counts.themes.get(th.id) ?? 0;
        if (!n && theme !== th.id) return { value: th.id, label: th.name, detail: 'No matches', disabled: true };
        return { value: th.id, label: th.name, status: designInstalled(th) ? `Installed, ${designCount(n)}` : designCount(n) };
      })
  ];
  // What narrows the designs besides the search and On this computer, each taken away on its own: the search has its
  // own clear button, and the toggle is its own way back.
  const applied: Array<{ key: string; label: string; what: string; remove: () => void }> = [];
  if (type) applied.push({ key: 'type', label: t(`siteType.${type}`), what: 'kind of site', remove: () => onType(null) });
  if (theme && themeName) applied.push({ key: 'theme', label: themeName, what: 'theme', remove: () => onTheme(null) });
  // Clear all, whenever more than one thing narrows the designs or a select does: the search alone has its own clear
  // button, and On this computer alone is its own way back.
  const resettable = applied.length > 0 || (!!query.trim() && local);
  return (
    <div
      className="np-gallery"
      aria-busy={searching || undefined}
      ref={rootRef}
      data-layout={controls.layout}
      data-loading={notice ? undefined : ''}
      tabIndex={empty ? -1 : undefined}
      // A showcase is as wide as all its designs make it, whatever a search leaves of them, so its tools and its cards
      // share their edges and a narrowed showcase never moves.
      style={showcase ? ({ '--designs': Math.max(1, designs.length) } as CSSProperties) : undefined}
    >
      {/* The tools over the designs, together, so a host can keep them in sight while the designs scroll under them. The
          ways to start that are no design are the host's, outside them: they start something, they narrow nothing. First
          the line that finds: the words a person has in mind, the kind of site, the theme and On this computer. Under it,
          once a kind or a theme narrows the designs, what does, each taken away on its own, and Clear all. Last, right
          over the designs, how many are in sight at its start and their order at its end. */}
      <div className="np-gallery-tools">
        {(controls.search || kinds || controls.themes || !!localFilter) && (
          <div className="np-finder">
            {controls.search && (
              <GallerySearch
                query={query}
                onQuery={onQuery}
                suggestions={suggestions}
                placeholder="Search designs"
                controls={`${uid}-designs`}
                searchRef={searchRef}
              />
            )}
            {/* The filters beside the search, a group that goes under it together in the narrowest tools, never one
                alone. */}
            {(kinds || controls.themes || localFilter) && (
              <div className="np-finder-facets">
                {kinds && (
                  <GalleryFacet
                    className="np-kind-facet"
                    label="Kind of site"
                    value={type ?? ''}
                    options={kindOptions}
                    onChange={(v) => onType((v || null) as SiteType | null)}
                    active={!!type}
                    counted
                    steady
                  />
                )}
                {controls.themes && (
                  <GalleryFacet
                    className="np-theme-facet"
                    label="Theme"
                    value={theme ?? ''}
                    options={themeOptions}
                    onChange={(v) => onTheme(v || null)}
                    active={!!theme}
                    counted
                    steady
                    search={{ label: 'Find a theme', placeholder: 'Find a theme', empty: 'No theme by that name.' }}
                  />
                )}
                {localFilter && (
                  // A filter that is on or off: its box, always there, is empty or checked, so it reads as a filter
                  // beside the selects rather than as an action, and turning it on never changes its width.
                  <button
                    type="button"
                    className="np-type np-local"
                    aria-pressed={localFilter.active}
                    aria-controls={`${uid}-designs`}
                    onClick={() => localFilter.change(!localFilter.active)}
                  >
                    <span className="np-local-box" aria-hidden="true" />
                    <span className="np-local-name" data-label={localLabel}>
                      {localLabel}
                    </span>
                  </button>
                )}
              </div>
            )}
          </div>
        )}
        {/* Right over the designs, one line: how many are in sight at its start, on the cards' start edge, their order at its
            end, on their end edge, and between them, once more than the search narrows the designs, what does, each
            taken away on its own, and Clear all. Narrowing never adds a line, so the order and the designs stay put. */}
        {(countShown || sorting || resettable) && (
          <div className="np-finder-order">
            {countShown && countEl}
            {resettable && (
              <div className="np-finder-more">
                {applied.length > 0 && (
                  <div className="np-applied" role="group" aria-label="Filters on">
                    {applied.map((a) => (
                      <button
                        key={a.key}
                        type="button"
                        className="np-applied-chip"
                        aria-label={`Remove the ${a.what} filter, ${a.label}`}
                        onClick={() => {
                          a.remove();
                          searchRef.current?.focus({ preventScroll: true });
                        }}
                      >
                        <span>{a.label}</span>
                        <X aria-hidden="true" />
                      </button>
                    ))}
                  </div>
                )}
                <button
                  type="button"
                  className="btn btn-sm np-clear-all"
                  onClick={() => {
                    clear();
                    searchRef.current?.focus({ preventScroll: true });
                  }}
                >
                  Clear all
                </button>
              </div>
            )}
            {sorting && sort && (
              <DesignSortFacet value={sort.value} options={sort.options} onChange={sort.onChange} searching={!!matches} />
            )}
          </div>
        )}
      </div>
      <GalleryNotice
        notice={notice}
        onRetry={onRetry}
        onInstallFile={onInstallFile}
        installing={installing}
        noneInstalled={noneInstalled}
        fileElsewhere={fileElsewhere}
        // Empty only when nothing is on offer at all: On this computer leaving none is the no-match state's to say.
        empty={whole === 0}
      />
      <div className="sr-only" role="status">
        {notice && narrowed && !searching ? `${countText} found.${shorterText ? ` ${shorterText}` : ''}` : ''}
      </div>
      <span className="sr-only" id={`${uid}-opens-preview`}>
        {t('designs.opensPreview')}
      </span>
      {/* The search set aside to browse a kind of site (#6927) is kept, one press from coming back. */}
      {recovery?.aside && !query && (
        <div className="np-set-aside">
          <span>Browsing without your search for “{recovery.aside}”.</span>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => {
              recovery.restore();
              searchRef.current?.focus();
            }}
          >
            Restore search
          </button>
        </div>
      )}
      {found.length > 0 ? (
        <DesignGrid
          grid={grid}
          searching={searching}
          scroller={scroller}
          designs={found}
          layoutKey={JSON.stringify([query, type, theme, sort?.value, localFilter?.active])}
          layout={controls.layout}
          id={`${uid}-designs`}
        >
          {(d, i) => (
            <>
              <DesignCard
                theme={d.theme}
                starter={d.kit.id}
                variation={d.kit.variation}
                className="design-card"
                data-design={d.key}
                aria-labelledby={`${uid}-${i}-name`}
                aria-describedby={[
                  marks.fresh && fresh?.has(d.key) ? `${uid}-${i}-new` : '',
                  `${uid}-${i}-theme`,
                  showcase ? `${uid}-${i}-about ${uid}-${i}-styles` : '',
                  // The visible Preview cue is hidden from a screen reader, so what a card does is said as Home's cards say it.
                  `${uid}-opens-preview`
                ]
                  .filter(Boolean)
                  .join(' ')}
                onClick={() => onOpen(d)}
                // A key held down on what focus came from (Show all designs) doesn't open the card focus moved to.
                onKeyDown={(e) => {
                  if (e.repeat && e.key === 'Enter') e.preventDefault();
                }}
              >
                {marks.fresh && fresh?.has(d.key) && <CoverNew id={`${uid}-${i}-new`} />}
                <span className="design-copy">
                  {/* What a click does, beside the name, as Home's cards say it: a card opens a preview, it makes nothing. */}
                  <span className="design-name-row">
                    <DesignName name={d.kit.name} id={`${uid}-${i}-name`} newId={`${uid}-${i}-new`} />
                    <span className="design-go" aria-hidden="true">
                      <span className="design-go-label">{t('designs.preview')}</span>
                      <ArrowRight />
                    </span>
                  </span>
                  <ThemeLine theme={d.theme} id={`${uid}-${i}-theme`} mark={marks.installed} pages={d.kit.pages.length} />
                  {showcase && d.kit.description && (
                    <span className="design-about" id={`${uid}-${i}-about`}>
                      {d.kit.description}
                    </span>
                  )}
                  {showcase && <DesignStyles design={d} id={`${uid}-${i}-styles`} />}
                </span>
              </DesignCard>
              {shortlist && <SaveToggle design={d} saved={shortlist.saved.has(d.key)} onToggle={() => shortlist.toggle(d)} />}
            </>
          )}
        </DesignGrid>
      ) : searching ? (
        <p className="np-empty" id={`${uid}-designs`}>
          Searching designs…
        </p>
      ) : whole > 0 ? (
        // The search and filters control what is here, so it carries the id they name while no design is.
        <div className="np-empty" id={`${uid}-designs`}>
          <SearchX className="np-empty-mark" aria-hidden="true" />
          <p>
            No {themeName ? `${themeName} ` : ''}designs{type ? ` for ${t(`siteType.${type}`).toLowerCase()}` : ''}
            {query.trim() ? <> match “{query.trim()}”</> : null}
            {local ? ' on this computer' : ''}.
          </p>
          {/* Some of the words find designs (#6818): each search offered names the words it keeps and leaves out, and
              keeps the filters, so what it finds is said for what it is, never as a match for the words left out. */}
          {shorter.length > 0 && (
            <div className="np-empty-shorter">
              <p className="np-empty-hint" id={`${uid}-shorter`}>
                {shorterText}
              </p>
              <div className="np-empty-actions">
                {shorter.map((s) => (
                  <button
                    key={s.query}
                    type="button"
                    className="btn"
                    aria-describedby={shorter.length === 1 ? `${uid}-shorter` : undefined}
                    onClick={() => {
                      // Focus goes back to the search, which now holds the words chosen, as the designs it finds come.
                      onQuery(s.query);
                      searchRef.current?.focus();
                    }}
                  >
                    Search for “{s.query}”{shorter.length > 1 && ' '}
                    {shorter.length > 1 && (
                      <span className="np-empty-count">{`${designCount(s.count)}, without ${quoted(s.dropped)}`}</span>
                    )}
                  </button>
                ))}
              </div>
            </div>
          )}
          {elsewhere && (
            <div className="np-empty-elsewhere">
              <p className="np-empty-hint">
                A design’s words and photos are replaced with your own, so one made for a different business is a fair starting point.
              </p>
              {browseKinds.length > 0 && (
                <div className="np-empty-kinds" role="group" aria-labelledby={`${uid}-browse`}>
                  <p className="np-empty-hint" id={`${uid}-browse`}>
                    Browse by kind of site
                  </p>
                  <div className="np-empty-actions">
                    {browseKinds.map((id) => (
                      <button
                        key={id}
                        type="button"
                        className="btn"
                        onClick={() => {
                          recovery.browse(id);
                          searchRef.current?.focus();
                        }}
                      >
                        {t(`siteType.${id}`)} <span className="np-empty-count">{designCount(browsable.get(id)!)}</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
              {onAskForDesigns && (
                <button type="button" className="btn" onClick={() => onAskForDesigns(query.trim())}>
                  <Sparkles aria-hidden="true" /> Ask AI for designs
                </button>
              )}
            </div>
          )}
          <div className="np-empty-actions">
            {/* Only On this computer taken off: the kind, theme and search chosen stay, now over every design. */}
            {local && (type || theme || query.trim()) && (
              <button type="button" className="btn" onClick={() => localFilter?.change(false)}>
                Include designs not on this computer
              </button>
            )}
            <button
              type="button"
              className="btn"
              // The button goes as every design comes back, and focus with it to where the gallery starts (above).
              onClick={clear}
            >
              Show all designs
            </button>
          </div>
        </div>
      ) : notice && notice.kind !== 'no-theme' ? (
        <p className="np-empty" id={`${uid}-designs`}>
          No ready-made designs are available yet.{blankOffered && ' Start from a blank site instead.'}
        </p>
      ) : null}
    </div>
  );
}

/** What each font of a style is set for, said in words before its name. */
const FONT_ROLE: Record<StyleFont['role'], string> = { display: 'Headings in', body: 'Text in', both: 'Headings and text in' };

/** Whether a style has anything to show in a specimen: colours, or fonts it names. */
const hasSpecimen = (swatches: readonly string[], type: readonly StyleFont[] | undefined, fonts: readonly string[]) =>
  swatches.length > 0 || !!type?.length || fonts.length > 0;

/**
 * A style that isn't pictured, shown by what it is made of (#5150): its colours, and its fonts, each named in its own
 * stack (the editor loads no pack's font files, so a face falls back to one of its own kind). A catalogue release names
 * its theme's fonts, not each style's, so a style the catalogue offers says those.
 */
function StyleSpecimen({
  name,
  swatches,
  type,
  fonts,
  large
}: {
  name: string;
  swatches: readonly string[];
  type?: readonly StyleFont[];
  fonts: readonly string[];
  large?: boolean;
}) {
  return (
    <div className="np-specimen" role="group" aria-label={`${name} style`} data-large={large ? '' : undefined}>
      {swatches.length > 0 && (
        <span className="np-specimen-colors" aria-hidden="true">
          {swatches.map((c, i) => (
            <i key={i} style={{ background: c }} />
          ))}
        </span>
      )}
      {type?.length ? (
        <span className="np-specimen-type">
          {type.map((f) => (
            <span key={f.role} className="np-specimen-font" data-role={f.role} style={{ fontFamily: f.stack }}>
              {FONT_ROLE[f.role]} {f.name}
            </span>
          ))}
        </span>
      ) : fonts.length > 0 ? (
        <span className="np-specimen-type">
          <span className="np-specimen-label">Theme fonts</span>
          <Facts className="np-specimen-names">{fonts}</Facts>
        </span>
      ) : null}
    </div>
  );
}

/**
 * What a style's specimen on the stage stands for (#5216): there are no pictures of the design's pages in that style,
 * and the site's pages are made in what the specimen shows.
 */
function specimenNote(colors: boolean, fonts: boolean, styleFonts = fonts, pageTitle?: string): string {
  // A style pictured in other pages but not this one says which page it has no picture of.
  const none = pageTitle ? `No picture of the ${pageTitle} page in this style yet.` : 'No page pictures in this style yet.';
  if (colors && fonts && !styleFonts) return `${none} Your site’s pages use these colors, with the theme’s fonts.`;
  const what = colors && fonts ? 'these colors and fonts' : colors ? 'these colors' : 'these fonts';
  return `${none} Your site’s pages are made in ${what}.`;
}

/**
 * Scrolls what scrolls `el` just far enough to show all of it (#5216), and never so far that its start goes under the
 * bar that stays at the top of that view (`bar`, when it is sticky): a section taller than the room shows its start.
 */
function revealBelow(el: HTMLElement, bar: HTMLElement | null) {
  const box = scrollingAncestor(el);
  if (!box) return;
  const doc = el.ownerDocument;
  const page = box === doc.scrollingElement;
  const frame = page ? { top: 0 } : box.getBoundingClientRect();
  const top = frame.top + (page ? 0 : box.clientTop);
  const bottom = top + (page ? (doc.defaultView?.innerHeight ?? box.clientHeight) : box.clientHeight);
  // A sticky bar is held its own inset inside the scroller's padding, and covers its height under that.
  const sticky = bar ? getComputedStyle(bar) : null;
  const held =
    bar && sticky?.position === 'sticky'
      ? (parseFloat(getComputedStyle(box).paddingTop) || 0) + (parseFloat(sticky.top) || 0) + bar.getBoundingClientRect().height
      : 0;
  const shown = el.getBoundingClientRect();
  const start = top + held;
  const under = shown.bottom - bottom;
  const hidden = start - shown.top;
  if (hidden > 0) box.scrollTop -= hidden;
  else if (under > 0) box.scrollTop += Math.min(under, -hidden);
}

/** The devices the stage shows a page on, as its toggle offers them. */
const DEVICES: Array<SegmentedOption<StageDevice>> = [
  { value: 'desktop', label: 'Desktop', icon: <Monitor aria-hidden="true" /> },
  { value: 'phone', label: 'Phone', icon: <Smartphone aria-hidden="true" /> },
  { value: 'both', label: 'Side by side', icon: <Columns2 aria-hidden="true" /> }
];
/** The devices by their icons alone, each named for assistive tech and in its tooltip. */
const DEVICE_ICONS: Array<SegmentedOption<StageDevice>> = DEVICES.map(({ value, label, icon }) => ({
  value,
  icon,
  name: String(label)
}));
/** How wide a one-row preview bar must be to say its devices in words beside their icons. */
const COMPACT_BAR = 1240;
/**
 * Narrower than this a one-row preview bar has no room for the way back, the name, the page, the devices and the host's
 * action side by side: it takes two rows, the way back and the name over the page, the devices and the action.
 */
const STACKED_BAR = 800;

/**
 * A design opened from the gallery, on a full stage (#5147): a bar with its name, the page shown and the device it is
 * shown on, then the page as large as the room allows, and under it, folded away, what the design includes, the other
 * starting points of its theme and its theme's style variations. A blank site is opened the same way, with the themes
 * that can make one to choose from.
 *
 * The stage takes the room its host gives `.np-preview`: the whole window under its bar in the Themes view, a set
 * height in New project. A host adds its own actions to the bar (`actions`), as the Themes view does with Back to
 * designs and Start with this design; New project keeps its own in its footer.
 */
/** Where a preview was left: the kit's page looked at and the device chosen (null for its own). */
export interface PreviewPlace {
  page: { kit: string; page: string } | null;
  device: StageDevice | null;
}

export function DesignPreview({
  theme: listed,
  starter,
  variation,
  onVariation,
  onStarter,
  starterThemes,
  onTheme,
  headingRef,
  blocked,
  installable,
  actions,
  barClassName,
  oneRow,
  revealDetails,
  aside,
  asideActions,
  blankAs,
  place,
  onPlace,
  openOn,
  steps
}: {
  theme: DesignTheme;
  starter: StarterId;
  /**
   * The page of the kit to open on, by key, rather than Home (the page a Welcome card pictured, #5807): looked at again
   * each time a new one is given.
   */
  openOn?: { kit: string; page: string } | null;
  /** The style chosen: '' for the kit's own (or the theme's default). */
  variation: string;
  onVariation: (id: string) => void;
  onStarter: (starter: StarterId) => void;
  /** For a blank site: the themes it can be made from. */
  starterThemes: readonly DesignTheme[];
  onTheme: (themeId: string) => void;
  headingRef: RefObject<HTMLHeadingElement | null>;
  /** Said in place of when its theme is downloaded, while it can't be (DownloadBlocked, #5137). */
  blocked?: ReactNode;
  /** Its theme, when one the catalogue offers, can be installed on its own as well (the Themes view, #5148). */
  installable?: boolean;
  /** The host's own controls in the bar: before the design's name (`leading`) and at its end (`trailing`). */
  actions?: { leading?: ReactNode; trailing?: ReactNode };
  /** The bar's own look in its host (the Themes view's, which is the window's drag strip). */
  barClassName?: string;
  /**
   * The bar keeps to set rows (the Themes view's): narrower than COMPACT_BAR, the device choice is drawn by its icons,
   * each named in its tooltip, rather than wrapping the actions under the rest; narrower than STACKED_BAR, the page,
   * the devices and the host's action take a second row of their own.
   */
  oneRow?: boolean;
  /**
   * Opened, the details are scrolled into the host's view (New project's, whose stage keeps its height and leaves them
   * under the dialog's foot, #5216). The Themes view gives up the stage's room to them instead.
   */
  revealDetails?: boolean;
  /**
   * The design's styles, what it includes and its theme's other designs in a panel beside the stage, open, rather than
   * folded under it (the Themes view, whose window has the width): each style pictured by the page on show in it.
   */
  aside?: boolean;
  /** The host's controls for the theme a design downloads, said with it beside the stage or in the folded details (the
   * Themes view's Install). */
  asideActions?: ReactNode;
  /** What the blank site is called, and what it is said to be, where it has another name (THEME_SHELL, #5311). */
  blankAs?: BlankName;
  /** Kept by the host, for a preview it shows again after a step away (New project's Back from naming the site): the
   *  page and device it was left on. Without them the preview keeps its own. */
  place?: PreviewPlace;
  onPlace?: (place: PreviewPlace) => void;
  /** Where the design stands among the results it was opened from, and the way to the ones either side (#6988): absent,
   *  there are no others to go to. */
  steps?: { position: number; count: number; onPrevious?: () => void; onNext?: () => void };
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const { t } = useI18n('welcome');
  const [compact, setCompact] = useState(false);
  const [stacked, setStacked] = useState(false);
  useEffect(() => {
    const el = rootRef.current;
    if (!oneRow || !el || typeof ResizeObserver === 'undefined') return;
    const watch = new ResizeObserver(() => {
      setCompact(el.clientWidth < COMPACT_BAR);
      setStacked(el.clientWidth < STACKED_BAR);
    });
    watch.observe(el);
    return () => watch.disconnect();
  }, [oneRow]);
  // Every picture of the design's release, read as it is opened (#5877). Until it has been, or when it can't be, the
  // kit has the covers the index lists: what they lack isn't known to be missing, so nothing is said to be.
  const { theme, previews } = useThemePictures(
    listed,
    listed.kits.some((k) => k.id === starter)
  );
  const kit = theme.kits.find((k) => k.id === starter) ?? null;
  const partial = !!kit && previews.state !== 'none' && previews.state !== 'ready';
  const unread = previews.state === 'offline' || previews.state === 'failed';
  const blank = starter === 'blank';
  const showcase = starter === 'showcase';
  const name = kit?.name ?? (blank ? (blankAs?.name ?? 'Blank site') : 'Component showcase');
  const about =
    kit?.description ??
    (blank
      ? (blankAs?.about ?? 'One empty Home page with your header and footer.')
      : 'Every component the theme ships, on a page for each kind.');
  const shown = showcase ? undefined : shownVariation(theme, kit, variation);
  const drawnIn = variation || kit?.variation || undefined;
  // The kit's pages in the style chosen, as its release drew them in it (#5133), with the catalogue's full-length
  // renders of them (#5139).
  const covers = kit?.coversIn(drawnIn) ?? [];
  // The kit's page looked at, kept here so it is still chosen after a style drawn in no pictures is passed through, and
  // let go of once another starter is shown, so a kit chosen again opens on its Home as it did.
  const [ownLooked, setOwnLooked] = useState<{ kit: string; page: string } | null>(openOn ?? null);
  const opened = useRef(openOn);
  if (opened.current !== openOn) {
    opened.current = openOn;
    if (openOn) setOwnLooked(openOn);
  }
  const looked = place ? place.page : ownLooked;
  const setLooked = (page: { kit: string; page: string } | null) => (place && onPlace ? onPlace({ ...place, page }) : setOwnLooked(page));
  if (!place && ownLooked && ownLooked.kit !== kit?.id) setOwnLooked(null);
  // A host's page is let go of the same way, once the preview has drawn: the host's state is not set while this draws.
  const lookedKit = looked?.kit;
  useEffect(() => {
    if (place && onPlace && lookedKit && lookedKit !== kit?.id) onPlace({ ...place, page: null });
  }, [lookedKit, kit?.id]); // eslint-disable-line react-hooks/exhaustive-deps -- only a change of kit lets the page go
  const coverPage = looked && looked.kit === kit?.id ? looked.page : null;
  // The pages the Page control offers: every page pictured in any of the design's styles, its own style's first, so the
  // control is the same whichever style is shown. The page looked at is chosen by its key (the first, Home, until
  // another is), and stays chosen in a style with no picture of it, which then shows the style instead of another page.
  const pageChoices = useMemo(() => {
    if (!kit) return [];
    const seen = new Map<string, KitCoverPage>();
    for (const v of [kit.variation || undefined, ...theme.variations.map((x) => x.id)]) {
      for (const p of kit.coversIn(v)) if (!seen.has(p.key)) seen.set(p.key, p);
    }
    // Every page the kit makes, until it is known which of them are pictured.
    if (partial && kit.pageKeys) return kit.pageKeys.map((key, i) => seen.get(key) ?? { key, title: kit.pages[i] });
    return [...seen.values()];
  }, [kit, theme.variations, partial]);
  // Until the rest are read, a design opens on the page its card shows: Home, or the first with a cover when Home has none.
  const firstKey = (partial && covers[0]?.key) || pageChoices[0]?.key;
  const pageKey = coverPage && pageChoices.some((p) => p.key === coverPage) ? coverPage : firstKey;
  const page = pageKey ? covers.find((p) => p.key === pageKey) : undefined;
  const missingPage = pageKey && !page ? pageChoices.find((p) => p.key === pageKey) : undefined;
  // The device chosen, kept while other pages, styles and kits of the theme are looked at, and shown wherever the page
  // on show has a picture on it; elsewhere the page's own, until a page that has one is shown again.
  const [ownDevice, setOwnDevice] = useState<StageDevice | null>(null);
  const device = place ? place.device : ownDevice;
  const setDevice = (d: StageDevice | null) => (place && onPlace ? onPlace({ ...place, device: d }) : setOwnDevice(d));
  const has = (p: KitCoverPage, v: 'desktop' | 'phone') => !!(p[v] || p.full?.[v]);
  const shows = (p: KitCoverPage | undefined, d: StageDevice) => !!p && (d === 'both' ? has(p, 'desktop') && has(p, 'phone') : has(p, d));
  // The page or the screen chosen is among the pictures not read yet: the stage waits for them, or says why they can't be had.
  const awaited = partial && !(page && (device === null || shows(page, device)));
  // With no picture of the page at all, the device chosen is kept as it was (the desktop until one is), none chosen anew.
  const shownOn: StageDevice =
    !page || awaited ? (device ?? 'desktop') : device && shows(page, device) ? device : stageDeviceFor([page], page, null);
  const styleGroup = useRef<HTMLDivElement>(null);
  // Its own IDs, so two previews in one document never take each other's labels.
  const uid = useId();
  const others: Array<{ id: StarterId; name: string }> = [
    ...theme.kits.map((k) => ({ id: k.id, name: k.name })),
    ...(theme.blank ? [{ id: 'blank', name: blankAs?.name ?? 'Blank site' }] : [])
  ];
  // The design's own style first, by its name (the theme's default when it names none), then the theme's others: a kit
  // drawn in one of the theme's styles is not offered it twice.
  const styles = showcase
    ? []
    : [
        { id: '', name: shownVariation(theme, kit, '')?.name ?? `${theme.name} default`, swatches: [] as string[] },
        ...theme.variations.filter((v) => v.id !== kit?.variation)
      ];
  const staged = kit && page && !awaited ? { kit, page } : null;
  // A design shown in a style its pictures don't come in (or with none at all) is shown by a specimen of the style.
  const unpictured = !showcase && !partial && (covers.length === 0 || !!missingPage);
  const shownStyle = drawnIn ? theme.variations.find((v) => v.id === drawnIn) : undefined;
  const specimenType = shownStyle ? shownStyle.type : theme.type;
  // The style a specimen is of: the one shown, else (an installed theme with no style variations) its default's own.
  const specimenStyle = shown ?? (kit ? { name: styles[0]?.name ?? `${theme.name} default`, swatches: theme.swatches } : undefined);
  // Nothing to show (a catalogue default with no colours listed and no fonts) leaves the picture that was there.
  const specimenShown = !!specimenStyle && unpictured && hasSpecimen(specimenStyle.swatches, specimenType, theme.fonts);
  const specimen = specimenStyle && specimenShown && (
    <StyleSpecimen name={specimenStyle.name} swatches={specimenStyle.swatches} type={specimenType} fonts={theme.fonts} />
  );
  // On the stage, a kit its release drew no pictures of in the style shown is shown by that style's specimen (#5209),
  // installed or not: the page sketched from the theme's small thumbnails is a card's picture and would be stretched
  // far past the pixels they were drawn with. A blank site has no pictures to come in, so it keeps its drawn page.
  const stageSpecimen = specimenShown && specimenStyle && (theme.download || kit) ? specimenStyle : undefined;
  // Why the stage shows no pages, and that the site's pages still come in what it does show (#5216).
  const stageSpecimenNote =
    stageSpecimen &&
    specimenNote(
      stageSpecimen.swatches.length > 0,
      !!specimenType?.length || theme.fonts.length > 0,
      !!specimenType?.length,
      covers.length > 0 ? missingPage?.title : undefined
    );
  const contents = themeContentFacts(theme);
  // The style checked: the one chosen, when it is one offered here, else the design's own, so the group always has one
  // checked and one Tab stop (a kit opened from More from in the style it is drawn in has that style as its own).
  const activeStyle = styles.some((s) => s.id === variation) ? variation : '';
  const swatchesOf = (v: { id: string; swatches: readonly string[] }) =>
    v.id ? v.swatches : (shownVariation(theme, kit, '')?.swatches ?? theme.swatches);
  const onStyleKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : e.key === 'ArrowUp' || e.key === 'ArrowLeft' ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const ids = styles.map((s) => s.id);
    const at = Math.max(0, ids.indexOf(activeStyle));
    const next = ids[(at + step + ids.length) % ids.length];
    onVariation(next);
    styleGroup.current?.querySelectorAll<HTMLElement>('[role="radio"]')[ids.indexOf(next)]?.focus();
  };
  const swatchRow = (swatches: readonly string[]) => <StyleSwatches swatches={swatches} />;
  // A design's styles are chosen in sight of its pages, with the details folded: the one shown is checked.
  const stylePicker = !aside && styles.length > 1 && (
    <div className="np-details-styles">
      <span id={`${uid}-style-pick`} className="np-details-label">
        Style
      </span>
      <div ref={styleGroup} className="np-variation" role="radiogroup" aria-labelledby={`${uid}-style-pick`} onKeyDown={onStyleKey}>
        {styles.map((v) => {
          const on = v.id === activeStyle;
          return (
            <button
              key={v.id}
              type="button"
              role="radio"
              aria-checked={on}
              tabIndex={on ? 0 : -1}
              className="np-style"
              data-on={on ? '' : undefined}
              onClick={() => onVariation(v.id)}
            >
              {swatchRow(swatchesOf(v))}
              {/* Its width held at the chosen weight, so choosing a style never moves the ones after it. */}
              <span className="np-style-label" data-label={v.name}>
                {v.name}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
  // Beside the stage (the Themes view), each style is pictured by the page on show in it, from the pictures the
  // catalogue drew of each style (#5133): a style with none is shown by its colours and type in small. Two to a row,
  // each a picture with its name under it on the ground, as the gallery's designs and the theme's others below are:
  // the one chosen is marked on its picture (the accent's edge and a check) and by its name's weight, never by a ring
  // round the whole choice, which is focus's.
  const styleList = aside && styles.length > 1 && (
    <div ref={styleGroup} className="np-style-grid" role="radiogroup" aria-labelledby={`${uid}-style-pick`} onKeyDown={onStyleKey}>
      {styles.map((v) => {
        const on = v.id === activeStyle;
        const swatches = swatchesOf(v);
        const inStyle = kit?.coversIn(v.id || kit.variation) ?? [];
        // The page on show, in that style: a style with no picture of it is shown by its colours, never by another page.
        const found = pageKey ? inStyle.find((p) => p.key === pageKey) : inStyle[0];
        // Only a page with a desktop picture stands for the style; one drawn for phones alone is shown by its colours.
        const pic = found && hasCovers([found]) ? found : undefined;
        const mini = <StyleMini swatches={swatches} />;
        return (
          <button
            key={v.id}
            type="button"
            role="radio"
            aria-checked={on}
            tabIndex={on ? 0 : -1}
            className="np-style-tile"
            data-on={on ? '' : undefined}
            onClick={() => onVariation(v.id)}
          >
            <span className="np-style-face" aria-hidden="true">
              {pic ? <KitCoverCard className="np-style-pic" pages={[pic]} fallback={mini} /> : mini}
              {on && (
                <span className="np-style-check">
                  <Check />
                </span>
              )}
            </span>
            <span className="np-style-name">{v.name}</span>
            {/* A style pictured by its page is told by the picture; one with none, by its colours too. */}
            {!pic && swatchRow(swatches)}
          </button>
        );
      })}
    </div>
  );
  // A theme to download says when, beside the choice to start: before the name step, not only in it.
  // The newer release an installed theme is shown and made from: the one creating the site updates it to.
  const updateTo = theme.update !== undefined && theme.choice.kind === 'available' ? theme.choice.release.version : null;
  const downloadNote = theme.download && !blocked && (
    <p className="np-details-note">
      {updateTo
        ? `The ${theme.name} theme updates to ${updateTo} when you create your site.`
        : `The ${theme.name} theme downloads when you create your site.`}
    </p>
  );
  // An installed theme the project open now holds at an older release than the catalogue's: shown as installed, and why.
  const heldNote = theme.newer && theme.choice.kind === 'installed' && (
    <p className="np-details-note" data-theme-newer={theme.newer}>
      {`${theme.name} ${theme.newer} is available. The open project uses ${theme.choice.theme.version}, so a site made now uses it too: close the project to start from ${theme.newer}.`}
    </p>
  );
  const [detailsOpen, setDetailsOpen] = useState(false);
  const detailsRef = useRef<HTMLDivElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  // Set as the fold is opened by hand, so only that brings it into view, once, before it is painted.
  const revealing = useRef(false);
  useLayoutEffect(() => {
    if (!detailsOpen || !revealing.current) return;
    revealing.current = false;
    if (detailsRef.current) revealBelow(detailsRef.current, barRef.current);
  }, [detailsOpen]);
  // The pages a design makes, as one line: how many, then their names.
  // Each page's title kept whole, so the list wraps between titles, never inside one.
  const pagesLine =
    kit && kit.pages.length > 0 ? (
      <>
        {kit.pages.length === 1 ? '1 page: ' : `${kit.pages.length} pages: `}
        <WholeList items={kit.pages} />
      </>
    ) : null;
  // The theme's other designs to move to, the one on show left out (it is the bar's title); beside the stage a blank
  // site is the gallery's to offer, not a design of the theme.
  const moreFrom = others.filter((o) => o.id !== starter && !(aside && o.id === 'blank'));
  // The style the theme's other designs are pictured and opened in: the one on show, the design's own included, so its
  // first style compares the others as every other style does. A design in the theme's default shows each in its own.
  const lookIn = variation || kit?.variation || '';
  // The page on show in the style chosen has pictures of its top alone: said, so the page that scrolled in another
  // style and doesn't here isn't taken for a fault.
  // Said under the picture itself, on each screen that has the top alone.
  const topCaption = (viewport: 'desktop' | 'phone') =>
    shownOn === 'both'
      ? `The top of this page on ${viewport === 'phone' ? 'a phone' : 'a desktop'}.`
      : `Showing the top of this page${styles.length > 1 ? ' in this style' : ''}. Your site gets the whole page.`;
  // The devices the page on show has a picture on; one without is there, unavailable, and says why.
  const inStyle = styles.length > 1 ? ' in this style' : '';
  const deviceGap = (d: StageDevice) => {
    if (partial || shows(page, d)) return undefined;
    if (!page) return `No pictures of this page${inStyle} yet`;
    const missing = d === 'both' ? (has(page, 'desktop') ? 'phone' : 'desktop') : d;
    return `No ${missing} picture of this page${inStyle} yet`;
  };
  const devices = (compact ? DEVICE_ICONS : DEVICES).map((d) => {
    const gap = deviceGap(d.value);
    return gap ? { ...d, disabled: true, title: gap, tip: gap } : d;
  });
  // Said for assistive tech with the device control, as its tooltips say it by pointer.
  const devicesNote = partial
    ? ''
    : page
      ? (['phone', 'desktop'] as const)
          .filter((v) => !has(page, v))
          .map((v) => `No ${v} picture of this page${inStyle} yet.`)
          .join(' ')
      : `No pictures of this page${inStyle} yet.`;
  const themeChooser = (blank || showcase) && starterThemes.length > 1 && (
    <section className={aside ? 'np-aside-section' : 'np-preview-section'} aria-labelledby={`${uid}-themes`}>
      <h4 id={`${uid}-themes`} className={aside ? 'np-aside-title' : 'field-label'}>
        Theme
      </h4>
      <div className="np-chips" role="group" aria-labelledby={`${uid}-themes`}>
        {starterThemes.map((t) => (
          <button key={t.id} type="button" className="np-type" aria-pressed={t.id === theme.id} onClick={() => onTheme(t.id)}>
            {t.name}
          </button>
        ))}
      </div>
    </section>
  );
  // The theme's other designs as the gallery shows designs (tokens.css, Cards): the picture is the card's face, the name
  // and its pages under it on the ground, and what a click does (Preview →) said only where the pointer or focus is.
  const moreSection = !showcase && moreFrom.length > 0 && (
    <section className={aside ? 'np-aside-section np-more-section' : 'np-preview-section np-more-section'}>
      <h4 id={`${uid}-more`} className={aside ? 'np-aside-title' : 'field-label'}>
        More designs from {theme.name}
      </h4>
      <div className="np-more" role="group" aria-labelledby={`${uid}-more`}>
        {moreFrom.map((o, i) => {
          const other = theme.kits.find((k) => k.id === o.id);
          // A picture in another style than the one on show, that style having none of it, says so in its tag and, for
          // assistive tech, in the card's description: both from the one choice of covers the picture makes.
          const shown = other && theme.download ? coversToShow(theme, other, lookIn || other.variation) : null;
          const fallback = shown?.fell ? (shown.named?.name ?? `${theme.name} default`) : null;
          const pages = other?.pages.length ?? 0;
          return (
            <DesignCard
              key={o.id}
              theme={theme}
              starter={o.id}
              // In the style on show for this design, else each in its own.
              variation={lookIn || other?.variation}
              className="np-more-card"
              aria-labelledby={`${uid}-more-${i}`}
              aria-describedby={[pages > 0 ? `${uid}-more-${i}-pages` : '', fallback ? `${uid}-more-${i}-style` : '', `${uid}-more-opens`]
                .filter(Boolean)
                .join(' ')}
              onClick={() => {
                // A style someone chose stays chosen as they move between the theme's designs, pictured or not (#5150).
                // With none chosen, the design opens in the style it was pictured in: this design's own, named, when it
                // has pages in it, else its own.
                // Nor is a style its pictures haven't been read in one it lacks (#5877).
                if (!variation && lookIn && (partial || !fallback)) onVariation(lookIn);
                onStarter(o.id);
              }}
            >
              <span className="design-copy">
                <span className="design-name-row">
                  <span className="design-name">
                    <strong className="np-more-name" id={`${uid}-more-${i}`}>
                      {o.name}
                    </strong>
                  </span>
                  <span className="design-go" aria-hidden="true">
                    <span className="design-go-label">{t('designs.preview')}</span>
                    <ArrowRight />
                  </span>
                </span>
                {pages > 0 && (
                  <span className="design-theme" id={`${uid}-more-${i}-pages`}>
                    {pages === 1 ? '1 page' : `${pages} pages`}
                    <span className="sr-only">.</span>
                  </span>
                )}
              </span>
              {fallback && (
                <span className="sr-only" id={`${uid}-more-${i}-style`}>
                  Pictured in {fallback}.
                </span>
              )}
            </DesignCard>
          );
        })}
      </div>
      <span className="sr-only" id={`${uid}-more-opens`}>
        {t('designs.opensPreview')}
      </span>
    </section>
  );
  const fontsLine = theme.fonts.length > 0 && (
    <p className="np-preview-facts">
      Fonts: <WholeList items={theme.fonts} />
    </p>
  );
  const downloadFacts = theme.download && !blocked && (
    <p className="np-preview-download">
      {theme.downloadSize !== undefined ? `A ${formatBytes(theme.downloadSize)} download. ` : ''}
      {updateTo
        ? `It updates version ${theme.update} on this computer.${installable ? ' Update it now to use its newest patterns and layouts in any project.' : ''}`
        : installable
          ? 'Install it now to use its patterns and layouts in any project.'
          : 'Once downloaded, it stays on this computer for later projects.'}
    </p>
  );
  // The blank site's picture is hidden from a screen reader: what it shows is said to one in words.
  const blankSaid = blank ? blankDescription(theme.id, drawnIn) : null;
  const stage = (
    <div className="np-stage">
      {blankSaid && (
        <p id={`${uid}-blank-said`} className="sr-only">
          {blankSaid}
        </p>
      )}
      {staged ? (
        // Keyed by the design and its style, so another's pages are shown at once, never held under its name.
        <KitStage
          key={`${theme.id}\n${staged.kit.id}\n${drawnIn ?? ''}`}
          pages={covers}
          page={staged.page}
          device={shownOn}
          caption={topCaption}
          coming={partial && !unread}
        />
      ) : awaited ? (
        <div className="np-stage-awaited" aria-busy={!unread}>
          <PreviewsNote previews={previews} />
        </div>
      ) : stageSpecimen ? (
        // A catalogue design has nothing to draw before its theme is downloaded but its style, and an installed one
        // nothing sharp at this size.
        <StyleSheet
          name={stageSpecimen.name}
          swatches={stageSpecimen.swatches}
          type={specimenType}
          fonts={theme.fonts}
          note={stageSpecimenNote || ''}
        />
      ) : (
        <DesignPicture theme={theme} starter={starter} variation={drawnIn} open />
      )}
    </div>
  );
  const asideRef = useRef<HTMLElement>(null);
  const asidePanel = aside && (
    <aside ref={asideRef} className="np-aside" aria-label={`About ${name}`}>
      {styleList ? (
        <section className="np-aside-section">
          <h4 id={`${uid}-style-pick`} className="np-aside-title">
            Style
          </h4>
          {styleList}
        </section>
      ) : (
        shown && (
          <section className="np-aside-section">
            <h4 className="np-aside-title">Style</h4>
            <VariationNote variation={shown} />
          </section>
        )
      )}
      <section className="np-aside-section">
        <h4 className="np-aside-title">This design</h4>
        <p className="np-preview-about">{about}</p>
        {(pagesLine || kit) && (
          <div className="np-aside-facts">
            {pagesLine && <p className="np-preview-facts">{pagesLine}</p>}
            {kit && <p className="np-preview-facts">{kit.samples ? 'Sample pictures included' : 'No sample pictures'}</p>}
          </div>
        )}
      </section>
      {themeChooser}
      {(contents.length > 0 || theme.fonts.length > 0 || theme.download) && (
        // What the theme brings first, then whether it is here and when it comes, then the way to get it alone: the
        // section reads down to its one action, as the design's own does to Start.
        <section className="np-aside-section np-aside-theme">
          <h4 className="np-aside-title np-aside-title-row">
            {theme.name} theme
            {!theme.download && (
              <span className="badge design-installed">
                <span className="sr-only">, </span>
                <Check aria-hidden="true" />
                Installed
              </span>
            )}
          </h4>
          {(contents.length > 0 || fontsLine) && (
            <div className="np-aside-facts">
              {contents.length > 0 && <p className="np-preview-facts">{contents.join(', ')}</p>}
              {fontsLine}
            </div>
          )}
          {heldNote}
          {updateTo && !blocked && (
            <p className="np-aside-note">
              Version {theme.update} is installed on this computer. Creating your site updates it to {updateTo}
              {theme.downloadSize !== undefined ? ` (${formatBytes(theme.downloadSize)})` : ''}.
            </p>
          )}
          {theme.download && !updateTo && !blocked && (
            <p className="np-aside-note">
              {theme.downloadSize !== undefined
                ? `The ${formatBytes(theme.downloadSize)} theme downloads when you create your site.`
                : 'The theme downloads when you create your site.'}
            </p>
          )}
          {/* A theme still installs on its own while no site can start from it (a saved catalogue's, #5148). */}
          {theme.download && asideActions}
        </section>
      )}
      {moreSection}
    </aside>
  );
  // Another design opened from the panel's More from: its panel starts at its styles, and focus, left nowhere as the
  // card it was on went, goes to its name.
  const designKeyNow = `${theme.id}\n${starter}`;
  const lastDesign = useRef(designKeyNow);
  useEffect(() => {
    if (lastDesign.current === designKeyNow) return;
    lastDesign.current = designKeyNow;
    if (asideRef.current) asideRef.current.scrollTop = 0;
    const at = rootRef.current?.ownerDocument.activeElement;
    if (!at || at === rootRef.current?.ownerDocument.body) headingRef.current?.focus();
  }, [designKeyNow, headingRef]);
  // What last held focus in the preview, and whether it was one of its styles: the details moving beside the stage or
  // under it as the room changes draw them anew, and focus taken with them goes to the same style chosen in the other
  // layout, or from anything else that went (Design details, a section folded under the stage) to the design's name.
  // Focus anywhere else stays put.
  const held = useRef<{ el: HTMLElement; style: boolean } | null>(null);
  const wasAside = useRef(!!aside);
  useLayoutEffect(() => {
    if (wasAside.current === !!aside) return;
    wasAside.current = !!aside;
    const doc = rootRef.current?.ownerDocument;
    const was = held.current;
    if (!doc || !was || was.el.isConnected) return;
    const at = doc.activeElement;
    if (at && at !== doc.body) return;
    const style = was.style ? styleGroup.current?.querySelector<HTMLElement>('[role="radio"][aria-checked="true"]') : null;
    (style ?? headingRef.current)?.focus();
  }, [aside, headingRef]);
  // Said once a step has been taken, whichever control the focus is on: not as a preview opens, whose name is read then.
  const [stepped, setStepped] = useState(false);
  const step = (by: 1 | -1) => {
    const go = by > 0 ? steps?.onNext : steps?.onPrevious;
    if (!go) return;
    setStepped(true);
    go();
  };
  // Arrows step from the design's name, where a preview opens, and from the steps themselves. Everywhere else in the
  // preview they are another control's: the page, the device, the styles, a page that scrolls.
  const stepsRef = useRef<HTMLDivElement>(null);
  const onStepKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!steps || e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    if (e.target !== headingRef.current && !stepsRef.current?.contains(e.target as Node)) return;
    const by = rowStep(e.key, e.currentTarget);
    if (!by) return;
    e.preventDefault();
    if (!e.repeat) step(by);
  };
  // The steps gone (the other results no longer on offer) under the focus: it goes to the design's name.
  const stepping = !!steps;
  useLayoutEffect(() => {
    if (stepping) return;
    const was = held.current?.el;
    const doc = rootRef.current?.ownerDocument;
    if (was && !was.isConnected && doc && (!doc.activeElement || doc.activeElement === doc.body)) headingRef.current?.focus();
  }, [stepping, headingRef]);
  const stepButton = (label: string, by: 1 | -1, go: (() => void) | undefined) => (
    <Tooltip label={label}>
      {/* At either end it stays in place and focusable, unavailable (Tooltip.tsx), so the focus keeps its place. */}
      <button
        type="button"
        className="icon-btn"
        aria-label={label}
        disabled={!go}
        // A key held down takes one step.
        onKeyDown={(e) => {
          if (e.repeat && e.key === 'Enter') e.preventDefault();
        }}
        onClick={() => step(by)}
      >
        {by > 0 ? <ChevronRight aria-hidden="true" /> : <ChevronLeft aria-hidden="true" />}
      </button>
    </Tooltip>
  );
  return (
    <div
      className="np-preview"
      ref={rootRef}
      data-aside={aside ? '' : undefined}
      onFocus={(e) => {
        held.current = { el: e.target, style: !!styleGroup.current?.contains(e.target) };
      }}
      onKeyDown={onStepKey}
    >
      <div
        ref={barRef}
        className={`np-stage-bar${barClassName ? ` ${barClassName}` : ''}`}
        data-compact={compact ? '' : undefined}
        data-stacked={stacked ? '' : undefined}
      >
        <div className="np-stage-start">
          {actions?.leading && <span className="np-stage-actions no-drag">{actions.leading}</span>}
          {/* Before the name, so a longer name or another design's pages never move them from under the pointer. */}
          {steps && (
            <div
              ref={stepsRef}
              id={`${uid}-steps`}
              className="np-stage-steps no-drag"
              role="group"
              aria-label={t('designs.position', { position: steps.position, total: steps.count })}
            >
              {stepButton(t('designs.previous'), -1, steps.onPrevious)}
              <span
                className="np-stage-position"
                aria-hidden="true"
                data-most={t('designs.place', { position: steps.count, total: steps.count })}
              >
                <span>{t('designs.place', { position: steps.position, total: steps.count })}</span>
              </span>
              {stepButton(t('designs.next'), 1, steps.onNext)}
            </div>
          )}
          {steps && (
            <span className="sr-only" role="status">
              {stepped ? t('designs.stepped', { design: name, theme: theme.name, position: steps.position, total: steps.count }) : ''}
            </span>
          )}
          <div className="np-stage-name">
            <h3
              ref={headingRef}
              tabIndex={-1}
              className="np-preview-title"
              aria-describedby={blankSaid ? `${uid}-blank-said` : steps ? `${uid}-steps` : undefined}
            >
              {name}
            </h3>
            {/* Beside the panel, whether the theme is installed is said in its section there. */}
            <ThemeLine theme={theme} mark={!aside} />
          </div>
        </div>
        {kit && pageKey && (
          <div className="np-stage-controls">
            {pageChoices.length > 1 ? (
              <label className="np-stage-page no-drag">
                <span className="field-label">Page</span>
                <select className="select" value={pageKey} onChange={(e) => setLooked({ kit: kit.id, page: e.target.value })}>
                  {pageChoices.map((p) => (
                    <option key={p.key} value={p.key}>
                      {p.title}
                    </option>
                  ))}
                </select>
              </label>
            ) : (
              <span className="np-stage-page">
                <span className="field-label">Page</span>
                <span className="np-stage-page-only">{(page ?? missingPage)?.title}</span>
              </span>
            )}
            <span className="no-drag">
              <Segmented
                label="Preview device"
                value={shownOn}
                options={devices}
                onChange={setDevice}
                describedBy={devicesNote ? `${uid}-devices-note` : undefined}
              />
              {devicesNote && (
                <span id={`${uid}-devices-note`} className="sr-only">
                  {devicesNote}
                </span>
              )}
            </span>
          </div>
        )}
        {actions?.trailing && <span className="np-stage-actions np-stage-end no-drag">{actions.trailing}</span>}
      </div>
      {theme.download && blocked}
      {/* The covers on the stage stay, with a way to ask for the rest; a stage with nothing to show says it itself. */}
      {staged && partial && unread && <PreviewsNote previews={previews} />}
      {aside ? (
        <div className="np-body">
          {stage}
          {asidePanel}
        </div>
      ) : (
        <>
          {stage}
          {/* A fold (WAI-ARIA APG disclosure) whose bar also holds the style choice and when the theme downloads, so those
              stay in reach and in reading order while what the design includes is folded away. */}
          <div ref={detailsRef} className="np-details" data-open={detailsOpen ? '' : undefined}>
            <div className="np-details-bar">
              {stylePicker || (shown && <VariationNote variation={shown} />)}
              {downloadNote}
              {heldNote}
              <button
                type="button"
                className="disclosure-trigger"
                aria-expanded={detailsOpen}
                aria-controls={`${uid}-details`}
                onClick={() => {
                  revealing.current = !!revealDetails && !detailsOpen;
                  setDetailsOpen(!detailsOpen);
                }}
              >
                <DisclosureMark />
                Design details
              </button>
            </div>
            <div id={`${uid}-details`} className="np-details-body" hidden={!detailsOpen}>
              {/* What the design is and makes, a specimen of a style its pictures don't show, then what comes with its theme. */}
              <div className="np-details-groups">
                <section className="np-preview-section np-preview-head" aria-labelledby={`${uid}-design`}>
                  <h4 id={`${uid}-design`} className="field-label">
                    This design
                  </h4>
                  <p className="np-preview-about">{about}</p>
                  {pagesLine && <p className="np-preview-facts">{pagesLine}</p>}
                  {kit && <p className="np-preview-facts">{kit.samples ? 'Sample pictures included' : 'No sample pictures'}</p>}
                </section>
                {/* Not when the stage already shows it, at its size (#5216). */}
                {specimen && !stageSpecimen && (
                  <section className="np-preview-section" aria-labelledby={`${uid}-style`}>
                    <h4 id={`${uid}-style`} className="field-label">
                      Style
                    </h4>
                    {specimen}
                  </section>
                )}
                {(contents.length > 0 || theme.fonts.length > 0 || theme.download) && (
                  <section className="np-preview-section" aria-labelledby={`${uid}-contents`}>
                    <h4 id={`${uid}-contents`} className="field-label">
                      {theme.name} theme
                    </h4>
                    {contents.length > 0 && <p className="np-preview-facts">{contents.join(', ')}</p>}
                    {fontsLine}
                    {downloadFacts}
                    {/* A theme still installs on its own while no site can start from it (a saved catalogue's, #5148). */}
                    {theme.download && asideActions}
                  </section>
                )}
                {themeChooser}
              </div>
              {moreSection}
            </div>
          </div>
        </>
      )}
    </div>
  );
}

/** A comma list whose items each stay whole: it wraps between them, never inside a page title or a font's name. */
function WholeList({ items }: { items: readonly string[] }) {
  return (
    <>
      {items.map((item, i) => (
        // The comma travels with its item: a line never starts with one.
        <Fragment key={i}>
          <span className="np-whole">{i < items.length - 1 ? `${item},` : item}</span>
          {i < items.length - 1 ? ' ' : ''}
        </Fragment>
      ))}
    </>
  );
}

/**
 * A style by its colours, as separate squared chips in its picker's order (tokens.css): how the preview's style choices
 * and a recommendation's style show it. Nothing for a style that lists no colours.
 */
export function StyleSwatches({ swatches }: { swatches: readonly string[] }) {
  if (swatches.length === 0) return null;
  return (
    <span className="np-swatches" aria-hidden="true">
      {swatches.map((c, k) => (
        <i key={k} style={{ background: c }} />
      ))}
    </span>
  );
}

/** A style with no picture of the page, in small: its surface, a line of type in its ink, and its brand colour. */
export function StyleMini({ swatches, className = 'np-style-pic' }: { swatches: readonly string[]; className?: string }) {
  const [surface, ink, brand] = swatches;
  return (
    <span className={`${className} np-style-mini`} aria-hidden="true" style={{ background: surface, color: ink } as CSSProperties}>
      <span className="np-style-mini-type">Aa</span>
      {brand && <i style={{ background: brand }} />}
    </span>
  );
}

/**
 * A design's picture in a style it has no cover in, where it is pictured alone (a recommendation, the naming summary):
 * a compact sheet in the style's own background and ink, its name in its heading font, a line in its text font, and its
 * colours as squared chips, labelled a style preview so it never reads as a page that failed to draw. Decorative: the
 * style is named in words beside it.
 */
function StylePreview({ name, swatches, type }: { name: string; swatches: readonly string[]; type?: readonly StyleFont[] }) {
  const [surface, ink] = swatches;
  const display = type?.find((f) => f.role === 'display' || f.role === 'both');
  const body = type?.find((f) => f.role === 'body' || f.role === 'both');
  return (
    <span className="starter-art style-preview" aria-hidden="true" style={{ '--sheet-bg': surface, '--sheet-ink': ink } as CSSProperties}>
      <span className="style-preview-label">Style preview</span>
      <span className="style-preview-heading" style={{ fontFamily: display?.stack }}>
        {name}
      </span>
      <span className="style-preview-text" style={{ fontFamily: body?.stack }}>
        {type?.length ? 'Your pages in its colors and type.' : 'Your pages in its colors.'}
      </span>
      {swatches.length > 0 && (
        <span className="style-preview-swatches">
          {swatches.map((c, i) => (
            <i key={i} style={{ background: c }} />
          ))}
        </span>
      )}
    </span>
  );
}

/** What each colour a style shows stands for, in its picker's order (variationSwatches). */
const SWATCH_ROLES = ['Background', 'Text', 'Brand', 'Accent'];
/** What a style's font is set for, as a heading over its name. */
const FONT_FOR: Record<StyleFont['role'], string> = { display: 'Headings', body: 'Text', both: 'Headings and text' };

/**
 * A style that isn't pictured, on the stage (#5150, #5216): why there are no pages, then a sheet in the style itself
 * (its background, a heading and a paragraph in its fonts and ink, a button in its accent), and what it is made of in
 * words: each colour with what it is for, and its fonts.
 */
function StyleSheet({
  name,
  swatches,
  type,
  fonts,
  note
}: {
  name: string;
  swatches: readonly string[];
  type?: readonly StyleFont[];
  fonts: readonly string[];
  note: string;
}) {
  const [surface, ink, brand, accent = brand] = swatches;
  const display = type?.find((f) => f.role === 'display' || f.role === 'both');
  const body = type?.find((f) => f.role === 'body' || f.role === 'both');
  return (
    <div className="np-stage-specimen">
      <p className="np-stage-specimen-note">{note}</p>
      <div
        className="np-sheet"
        role="group"
        aria-label={`${name} style`}
        style={{ '--sheet-bg': surface, '--sheet-ink': ink, '--sheet-accent': accent } as CSSProperties}
      >
        <span className="np-sheet-kicker">{name}</span>
        {/* Type is shown in the style's own fonts only where it names them: a catalogue style names its colours, and its
            theme's fonts are listed under the sheet instead. */}
        <span className="np-sheet-heading" style={{ fontFamily: display?.stack }}>
          {display ? 'Headings look like this' : 'Your pages in these colors'}
        </span>
        <span className="np-sheet-text" style={{ fontFamily: body?.stack }}>
          {body
            ? 'And the text of your pages reads like this, in the style’s own colors and type.'
            : 'Text in the style’s ink on its background, with its accent color.'}
        </span>
        {/* Its accent as a sample of the colour alone: which parts of a page take it is the theme's to say. */}
        {accent && <span className="np-sheet-accent" aria-hidden="true" />}
      </div>
      <dl className="np-sheet-facts">
        {swatches.length > 0 && (
          <div>
            <dt>Colors</dt>
            <dd className="np-sheet-colors">
              {swatches.map((c, i) => (
                <span key={i} className="np-sheet-color">
                  <i style={{ background: c }} aria-hidden="true" />
                  {SWATCH_ROLES[i] ?? 'Color'} <code>{c}</code>
                </span>
              ))}
            </dd>
          </div>
        )}
        {type?.length
          ? type.map((f) => (
              <div key={f.role}>
                <dt>{FONT_FOR[f.role]}</dt>
                <dd>{f.name}</dd>
              </div>
            ))
          : fonts.length > 0 && (
              <div>
                <dt>Theme fonts</dt>
                <dd>{fonts.join(', ')}</dd>
              </div>
            )}
      </dl>
    </div>
  );
}

/** What a blank site is called where it has another name, and what it is said to be. */
export interface BlankName {
  name: string;
  about: string;
}

/**
 * The blank site as a website's folder starts from it (#5311): the theme's styles and its shared header and footer,
 * for the website's own pages, with no starter pages or sample pictures beside them.
 */
export const THEME_SHELL: BlankName = {
  name: 'Theme styles only',
  about: 'The theme’s styles and its shared header and footer, with no starter pages or sample pictures. Your website’s pages fill it.'
};

/**
 * The design chosen, carried to the second step: its picture and names, and the way back to change it. Without
 * `onChange` (the project being made from it) it only says which design it is, and `siteName` is drawn on a starter
 * the app pictures itself.
 */
export function DesignSummary({
  theme,
  starter,
  variation,
  onChange,
  blankAs,
  siteName
}: {
  theme: DesignTheme;
  starter: StarterId;
  variation: string;
  onChange?: () => void;
  blankAs?: BlankName;
  siteName?: string;
}) {
  const kit = theme.kits.find((k) => k.id === starter) ?? null;
  const name = kit?.name ?? (starter === 'blank' ? (blankAs?.name ?? 'Blank site') : 'Component showcase');
  const style = starter === 'showcase' ? undefined : shownVariation(theme, kit, variation);
  return (
    <div className="np-summary">
      <DesignPicture
        theme={theme}
        starter={starter}
        variation={variation || kit?.variation || undefined}
        siteName={siteName}
        open
        nameStyle={false}
        stylePreview
      />
      <div className="np-summary-copy">
        <span className="field-label">Design</span>
        <strong className="np-summary-name">{name}</strong>
        <ThemeLine theme={theme} />
        {style && (
          <span className="kit-variation">
            <span className="kit-swatches" aria-hidden="true">
              {style.swatches.map((c, i) => (
                <i key={i} style={{ background: c }} />
              ))}
            </span>
            <span className="kit-variation-name">{style.name}</span>
          </span>
        )}
        {onChange && (
          <button type="button" className="link-btn np-change" onClick={onChange}>
            Change design
          </button>
        )}
      </div>
    </div>
  );
}
