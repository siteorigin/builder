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
  Check,
  CloudOff,
  Columns2,
  FileArchive,
  Info,
  LayoutTemplate,
  Monitor,
  RefreshCw,
  Search,
  SearchX,
  Smartphone,
  X
} from 'lucide-react';
import type { SiteType } from '@catalogue/content';
import { stageDeviceFor, type KitCoverPage, type StageDevice } from '@catalogue/kit-covers';
import type { StarterId } from '@catalogue/starter-options';
import type { ProjectThemeNotice } from '@catalogue/theme-choices';
import { downloadBlockedText } from '../lib/catalogue-project';
import {
  designInstalled,
  themeContentFacts,
  type Design,
  type DesignKit,
  type DesignTheme,
  type GalleryControls
} from '../lib/design-gallery';
import type { DesignSort } from '../lib/design-order';
import type { StyleFont } from '@catalogue/site-look';
import { formatBytes } from '../lib/storage';
import { useI18n } from '../lib/i18n';
import { DisclosureMark } from './Disclosure';
import {
  catalogueVariation,
  hasCovers,
  installedVariation,
  KitCoverCard,
  KitStage,
  VariationNote,
  type ShownVariation
} from './KitCoverPreview';
import { StarterPicture } from './StarterPicture';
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
 * A starting point's picture in style `variation` (none: the kit's own): an installed theme's drawn as New project
 * draws it, a catalogue kit's by its covers in that style, fetched ahead of the gallery's when it is the design chosen
 * (`open`) rather than one card of the gallery.
 * `siteName`: the name being typed, which a drawn page's header shows (setup has one; browsing doesn't).
 */
export function DesignPicture({
  theme,
  starter,
  variation,
  siteName = '',
  open,
  anyStyle,
  nameStyle = !anyStyle,
  stylePreview,
  flick
}: {
  theme: DesignTheme;
  starter: StarterId;
  variation?: string;
  siteName?: string;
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
  const kit = theme.kits.find((k) => k.id === starter);
  if (stylePreview && kit && !hasCovers(kit.coversIn(variation))) {
    const styleId = variation || kit.variation;
    const own = styleId ? theme.variations.find((v) => v.id === styleId) : undefined;
    const style = shownVariation(theme, kit, variation ?? '') ?? { name: `${theme.name} default`, swatches: theme.swatches };
    const type = own ? own.type : theme.type;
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
  let covers = kit?.coversIn(variation) ?? [];
  let named: ShownVariation | undefined;
  if (!hasCovers(covers) && anyStyle && kit) {
    // The kit's own style first, when another was asked for (a theme's other designs in the style chosen for one),
    // then each of its theme's other styles.
    const own = variation !== undefined && variation !== kit.variation ? kit.coversIn(undefined) : [];
    if (hasCovers(own)) {
      covers = own;
      named = shownVariation(theme, kit, '');
    } else {
      const other = theme.variations.find((v) => v.id !== (variation ?? kit.variation) && hasCovers(kit.coversIn(v.id)));
      if (other) {
        covers = kit.coversIn(other.id);
        named = shownVariation(theme, kit, other.id);
      }
    }
  }
  if (!hasCovers(covers)) return none;
  return <KitCoverCard className="starter-art cover" pages={covers} variation={named} fallback={none} open={open} flick={flick} />;
}

/** Every button that previews a design is one hover target, including its caption. A tap opens the preview directly. */
export function DesignCard({
  theme,
  starter,
  variation,
  children,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { theme: DesignTheme; starter: StarterId; variation?: string }) {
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
      <DesignPicture theme={theme} starter={starter} variation={variation} anyStyle flick={hovered && !props.disabled} />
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
  // The status first, so a theme name cut short never hides it (docs/ui-copy.md).
  return (
    <span className="design-theme" id={id}>
      {mark && designInstalled(theme) && (
        <span className="badge design-installed">
          <Check aria-hidden="true" />
          Installed
          <span className="sr-only">, </span>
        </span>
      )}
      <span className="design-theme-name">
        {theme.name} theme
        {pages ? `, ${pages === 1 ? '1 page' : `${pages} pages`}` : ''}
      </span>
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
 * Where keyboard focus starts in a gallery inside `within`: its search when it offers one, else its first design, else
 * (no design to show, the catalogue out of reach) the first way on its notice offers, Try again or a theme file, else
 * (its designs still loading) the gallery itself, which hands focus on as soon as it has somewhere to start, else
 * (loaded with no design, only themes without one) the host's way to start a blank site, marked `data-gallery-blank`
 * wherever the host puts it, so focus never rests on a gallery that draws no ring for it.
 */
export function galleryStart(within: ParentNode | null | undefined): HTMLElement | null {
  return (
    within?.querySelector<HTMLElement>('.np-gallery .np-search input') ??
    within?.querySelector<HTMLElement>('.np-gallery .design-card') ??
    within?.querySelector<HTMLElement>('.np-gallery .np-offline-actions button:not(:disabled)') ??
    within?.querySelector<HTMLElement>('.np-gallery[data-loading]') ??
    within?.querySelector<HTMLElement>('[data-gallery-blank]:not(:disabled)') ??
    within?.querySelector<HTMLElement>('.np-gallery') ??
    null
  );
}

/**
 * A design's styles on a showcase card: the kit's own first, then its theme's other style variations, each by its
 * colours, named for a screen reader.
 */
/** The most styles a card pictures. */
const STYLE_PICS_MAX = 6;

function DesignStyles({ design, id }: { design: Design; id: string }) {
  const { theme, kit } = design;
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
    <span className="design-styles" id={id}>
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
  empty
}: {
  notice: ProjectThemeNotice | null;
  onRetry: () => void;
  onInstallFile: () => void;
  installing: boolean;
  noneInstalled: boolean;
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
  // theme file is a click away too. A check under way says nothing: its answer updates the designs in place (#5137).
  if (noneInstalled && notice.kind === 'online')
    return (
      <div className="scope-note info np-offline" data-notice="none-installed">
        <Info aria-hidden="true" />
        <span className="np-offline-body">
          <span className="np-offline-text" role="status">
            <span>Choose any design: its theme is downloaded when you create your site. Or install a theme from a file.</span>
          </span>
          <span className="np-offline-actions">{fromFile}</span>
        </span>
      </div>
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
function RetryButton({ notice, onRetry, large }: { notice: ProjectThemeNotice; onRetry: () => void; large?: boolean }) {
  if (notice.kind === 'online' || !notice.canRetry) return null;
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
  const canRetry = notice.kind !== 'online' && notice.canRetry;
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
const SORT_NAMES: Record<DesignSort, string> = { featured: 'Featured', newest: 'Newest', name: 'Name' };

/**
 * The kinds of site on one row (the Themes view), each a toggle, while the row has room for all of them; a window too
 * narrow for that shows them as one labelled select instead, which always shows the kind chosen and keeps the tools to
 * one row. The toggles stay laid out out of sight meanwhile, so the row knows when they fit again.
 */
function KindsRow({ count, children, select }: { count: number; children: ReactNode; select: ReactNode }) {
  const rowRef = useRef<HTMLDivElement>(null);
  const [over, setOver] = useState(false);
  // Whether the kind filter held focus, so a window resized under it moves focus to the form that stands in for it
  // (the select, or the kind chosen among the toggles) rather than losing it.
  const held = useRef(false);
  const wasOver = useRef(over);
  useLayoutEffect(() => {
    if (wasOver.current === over) return;
    wasOver.current = over;
    const row = rowRef.current;
    const at = row?.ownerDocument.activeElement;
    // Only focus the swap took away: focus somewhere else (or out of the window) stays where it is.
    if (!held.current || !row || (at && at !== row.ownerDocument.body)) return;
    const to = over
      ? row.querySelector<HTMLElement>('.np-kind-field select')
      : (row.querySelector<HTMLElement>(".np-type[aria-pressed='true']") ?? row.querySelector<HTMLElement>('.np-type'));
    to?.focus({ preventScroll: true });
  }, [over]);
  useLayoutEffect(() => {
    const row = rowRef.current?.querySelector<HTMLElement>('.np-types');
    if (!row) return;
    const measure = () => setOver(row.scrollWidth - row.clientWidth > 1);
    measure();
    const seen = new ResizeObserver(measure);
    seen.observe(row);
    return () => seen.disconnect();
  }, [count]);
  return (
    <div
      className="np-types-row"
      ref={rowRef}
      data-overflow={over ? '' : undefined}
      onFocus={() => (held.current = true)}
      onBlur={(e) => {
        // Focus going out of the row lets go; focus lost as its control went (to nothing) does not.
        if (e.relatedTarget && !rowRef.current?.contains(e.relatedTarget as Node)) held.current = false;
      }}
    >
      {/* Out of sight while the select stands in, and out of reach: never a second set of controls. */}
      <div className="np-types-measure" aria-hidden={over || undefined} inert={over}>
        {children}
      </div>
      {over && select}
    </div>
  );
}

/**
 * The gallery: a search, the kinds of site to filter by, the designs found as cards, and the starting points that are
 * no design, a blank site and, in development, the showcase. A card opens its design's preview. A container that sorts
 * the designs (the Themes view, #5149) passes `sort` and the designs `found` in its order; `fresh` marks the New ones.
 */
export function DesignGallery({
  designs,
  found,
  types,
  type,
  onType,
  themes,
  theme,
  onTheme,
  controls,
  query,
  onQuery,
  notice,
  onRetry,
  onInstallFile,
  installing,
  noneInstalled = false,
  onOpen,
  onBlank,
  onShowcase,
  searchRef,
  sort,
  fresh,
  kindsRow = false
}: {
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
  /** Start from a blank site; absent when no theme can make one. */
  onBlank?: () => void;
  /** The development showcase; only in development runs, with an installed theme. */
  onShowcase?: () => void;
  searchRef: RefObject<HTMLInputElement | null>;
  /** The order `found` is in and the orders it can be put in, with a way to choose: absent, the designs aren't sorted here. */
  sort?: { value: DesignSort; options: readonly DesignSort[]; onChange: (sort: DesignSort) => void };
  /** The designs to mark New, by key. */
  fresh?: ReadonlySet<string>;
  /** The kinds of site on one row that scrolls sideways rather than wrapping (the Themes view). */
  kindsRow?: boolean;
}) {
  const { t } = useI18n('welcome');
  const uid = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const filtered = !!type || !!theme || !!query.trim();
  // Once the designs have been narrowed, how many are found is said every time it changes, Show all designs included,
  // so taking a filter away is heard as well as putting one on.
  const [narrowed, setNarrowed] = useState(false);
  if (filtered && !narrowed) setNarrowed(true);
  const showcase = controls.layout === 'showcase';
  const others = !!onBlank || !!onShowcase;
  // A sort is offered only where there is a grid to order and more than one way to order it: a showcase of a few is
  // read at a glance, in the order it is offered.
  const sorting = !showcase && !!sort && sort.options.length > 1;
  const marks = designMarks(found, fresh);
  const themeName = theme ? themes.find((th) => th.id === theme)?.name : undefined;
  const clear = () => {
    onQuery('');
    onType(null);
    onTheme(null);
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
  const countShown = !!notice && designs.length > 0 && (filtered || !showcase);
  const countEl = (
    <span className="np-gallery-count" aria-hidden="true">
      {filtered ? `${found.length} of ${designs.length} designs` : designs.length === 1 ? '1 design' : `${designs.length} designs`}
    </span>
  );
  // The second line: the theme, the order, the count and the starting points that are no design. Without a theme or an
  // order to choose, there is no second line: the count and the other ways to start end the first line instead, so a
  // small catalogue never has a line holding only a button.
  const filterRow = controls.themes || sorting;
  const otherStarts = others && (
    <div className="np-other-starts">
      {onBlank && (
        // Outlined, as the Themes view's is: a way to start, not a filter, and plainly a button.
        <button type="button" className="btn btn-sm" data-gallery-blank onClick={onBlank}>
          Start from a blank site
        </button>
      )}
      {onShowcase && (
        <button type="button" className="btn btn-sm btn-ghost" onClick={onShowcase}>
          Component showcase
        </button>
      )}
    </div>
  );
  // The kinds of site to narrow the designs by, each a toggle.
  const kinds =
    controls.types && types.length > 0 ? (
      <div className="np-types" role="group" aria-label="Kind of site">
        <button type="button" className="np-type" data-label="Any kind" aria-pressed={type === null} onClick={() => onType(null)}>
          Any kind
        </button>
        {types.map((id) => (
          <button
            key={id}
            type="button"
            className="np-type"
            data-label={t(`siteType.${id}`)}
            aria-pressed={type === id}
            onClick={() => onType(type === id ? null : id)}
          >
            {t(`siteType.${id}`)}
          </button>
        ))}
      </div>
    ) : null;
  return (
    <div
      className="np-gallery"
      ref={rootRef}
      data-layout={controls.layout}
      data-loading={notice ? undefined : ''}
      tabIndex={empty ? -1 : undefined}
      // A showcase is as wide as all its designs make it, whatever a search leaves of them, so its tools and its cards
      // share their edges and a narrowed showcase never moves.
      style={showcase ? ({ '--designs': Math.max(1, designs.length) } as CSSProperties) : undefined}
    >
      {/* The tools over the designs, together, so a host can keep them in sight while the designs scroll under them. The
          first line is what a newcomer knows: the words they have in mind and the kind of site they need. Which theme, and
          the order, follow under it, with how many designs are in sight at its end. */}
      <div className="np-gallery-tools">
        {(controls.search || (kinds && kindsRow) || (!filterRow && (countShown || others))) && (
          <div className="np-gallery-head">
            {controls.search && (
              <div className="search np-search">
                <Search aria-hidden="true" />
                <input
                  ref={searchRef}
                  type="search"
                  className="input"
                  placeholder="Search theme designs"
                  aria-label="Search theme designs"
                  aria-controls={`${uid}-designs`}
                  value={query}
                  spellCheck={false}
                  onChange={(e) => onQuery(e.target.value)}
                  onKeyDown={(e) => {
                    // Escape empties the search before it closes the dialog.
                    if (e.key === 'Escape' && query) {
                      e.preventDefault();
                      e.stopPropagation();
                      onQuery('');
                    }
                  }}
                />
                {query && (
                  <button
                    type="button"
                    className="icon-btn sm search-clear"
                    aria-label="Clear search"
                    onClick={() => {
                      // The button goes with the words: focus stays in the search, to type again.
                      onQuery('');
                      searchRef.current?.focus();
                    }}
                  >
                    <X />
                  </button>
                )}
              </div>
            )}
            {kinds && kindsRow && (
              <KindsRow
                count={types.length}
                select={
                  <label className="np-kind-field">
                    <span className="field-label">Kind of site</span>
                    <select
                      className="select"
                      aria-controls={`${uid}-designs`}
                      value={type ?? ''}
                      onChange={(e) => onType((e.target.value || null) as SiteType | null)}
                    >
                      <option value="">Any kind</option>
                      {types.map((id) => (
                        <option key={id} value={id}>
                          {t(`siteType.${id}`)}
                        </option>
                      ))}
                    </select>
                  </label>
                }
              >
                {kinds}
              </KindsRow>
            )}
            {!filterRow && countShown && countEl}
            {!filterRow && otherStarts}
          </div>
        )}
        {kinds && !kindsRow && kinds}
        {filterRow && (
          <div className="np-gallery-filters">
            {controls.themes && (
              <select
                className="select np-theme-filter"
                aria-label="Theme"
                aria-controls={`${uid}-designs`}
                value={theme ?? ''}
                onChange={(e) => onTheme(e.target.value || null)}
              >
                <option value="">All themes</option>
                {themes.map((th) => (
                  <option key={th.id} value={th.id}>
                    {th.name}
                  </option>
                ))}
              </select>
            )}
            {sorting && sort && (
              <label className="np-sort-field">
                <span className="field-label">Sort</span>
                <select
                  className="select np-sort"
                  aria-label="Sort designs"
                  aria-controls={`${uid}-designs`}
                  value={sort.value}
                  onChange={(e) => sort.onChange(e.target.value as DesignSort)}
                >
                  {sort.options.map((o) => (
                    <option key={o} value={o}>
                      {SORT_NAMES[o]}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {countShown && countEl}
            {otherStarts}
          </div>
        )}
      </div>
      <GalleryNotice
        notice={notice}
        onRetry={onRetry}
        onInstallFile={onInstallFile}
        installing={installing}
        noneInstalled={noneInstalled}
        empty={designs.length === 0}
      />
      <div className="sr-only" role="status">
        {notice && narrowed ? (found.length === 1 ? '1 design found.' : `${found.length} designs found.`) : ''}
      </div>
      <span className="sr-only" id={`${uid}-opens-preview`}>
        {t('designs.opensPreview')}
      </span>
      {found.length > 0 ? (
        <ul className="design-grid" id={`${uid}-designs`} aria-label="Designs" data-layout={controls.layout}>
          {found.map((d, i) => (
            <li key={d.key}>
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
            </li>
          ))}
        </ul>
      ) : designs.length > 0 ? (
        // The search and filters control what is here, so it carries the id they name while no design is.
        <div className="np-empty" id={`${uid}-designs`}>
          <SearchX className="np-empty-mark" aria-hidden="true" />
          <p>
            No {themeName ? `${themeName} ` : ''}designs{type ? ` for ${t(`siteType.${type}`).toLowerCase()}` : ''}
            {query.trim() ? <> match “{query.trim()}”</> : null}.
          </p>
          <button
            type="button"
            className="btn"
            // The button goes as every design comes back, and focus with it to where the gallery starts (above).
            onClick={clear}
          >
            Show all designs
          </button>
        </div>
      ) : notice && notice.kind !== 'no-theme' ? (
        <p className="np-empty" id={`${uid}-designs`}>
          No ready-made designs are available yet.{onBlank && ' Start from a blank site instead.'}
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
  theme,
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
  onPlace
}: {
  theme: DesignTheme;
  starter: StarterId;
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
}) {
  const rootRef = useRef<HTMLDivElement>(null);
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
  const kit = theme.kits.find((k) => k.id === starter) ?? null;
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
  const [ownLooked, setOwnLooked] = useState<{ kit: string; page: string } | null>(null);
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
    return [...seen.values()];
  }, [kit, theme.variations]);
  const pageKey = coverPage && pageChoices.some((p) => p.key === coverPage) ? coverPage : pageChoices[0]?.key;
  const page = pageKey ? covers.find((p) => p.key === pageKey) : undefined;
  const missingPage = pageKey && !page ? pageChoices.find((p) => p.key === pageKey) : undefined;
  // The device chosen, kept while other pages, styles and kits of the theme are looked at, and shown wherever the page
  // on show has a picture on it; elsewhere the page's own, until a page that has one is shown again.
  const [ownDevice, setOwnDevice] = useState<StageDevice | null>(null);
  const device = place ? place.device : ownDevice;
  const setDevice = (d: StageDevice | null) => (place && onPlace ? onPlace({ ...place, device: d }) : setOwnDevice(d));
  const has = (p: KitCoverPage, v: 'desktop' | 'phone') => !!(p[v] || p.full?.[v]);
  const shows = (p: KitCoverPage | undefined, d: StageDevice) => !!p && (d === 'both' ? has(p, 'desktop') && has(p, 'phone') : has(p, d));
  // With no picture of the page at all, the device chosen is kept as it was (the desktop until one is), none chosen anew.
  const shownOn: StageDevice = !page ? (device ?? 'desktop') : device && shows(page, device) ? device : stageDeviceFor([page], page, null);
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
  const staged = kit && page ? { kit, page } : null;
  // A design shown in a style its pictures don't come in (or with none at all) is shown by a specimen of the style.
  const unpictured = !showcase && (covers.length === 0 || !!missingPage);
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
  // catalogue drew of each style (#5133): a style with none is shown by its colours and type in small.
  const styleList = aside && styles.length > 1 && (
    <div ref={styleGroup} className="np-style-list" role="radiogroup" aria-labelledby={`${uid}-style-pick`} onKeyDown={onStyleKey}>
      {styles.map((v) => {
        const on = v.id === activeStyle;
        const swatches = swatchesOf(v);
        const inStyle = kit?.coversIn(v.id || kit.variation) ?? [];
        // The page on show, in that style: a style with no picture of it is shown by its colours, never by another page.
        const pic = pageKey ? inStyle.find((p) => p.key === pageKey) : inStyle[0];
        const mini = <StyleMini swatches={swatches} />;
        return (
          <button
            key={v.id}
            type="button"
            role="radio"
            aria-checked={on}
            tabIndex={on ? 0 : -1}
            className="np-style-option"
            data-on={on ? '' : undefined}
            onClick={() => onVariation(v.id)}
          >
            <span className="np-style-pic-wrap" aria-hidden="true">
              {pic ? <KitCoverCard className="np-style-pic" pages={[pic]} fallback={mini} /> : mini}
            </span>
            <span className="np-style-text">
              <span className="np-style-name">{v.name}</span>
              {/* A style pictured by its page is told by the picture; one with none, by its colours too. */}
              {!pic && swatchRow(swatches)}
            </span>
            {on && <Check className="np-style-check" aria-hidden="true" />}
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
  const pagesLine =
    kit && kit.pages.length > 0
      ? kit.pages.length === 1
        ? `1 page: ${kit.pages[0]}`
        : `${kit.pages.length} pages: ${kit.pages.join(', ')}`
      : null;
  // The theme's other designs to move to, the one on show left out (it is the bar's title); beside the stage a blank
  // site is the gallery's to offer, not a design of the theme.
  const moreFrom = others.filter((o) => o.id !== starter && !(aside && o.id === 'blank'));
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
    if (shows(page, d)) return undefined;
    if (!page) return `No pictures of this page${inStyle} yet`;
    const missing = d === 'both' ? (has(page, 'desktop') ? 'phone' : 'desktop') : d;
    return `No ${missing} picture of this page${inStyle} yet`;
  };
  const devices = (compact ? DEVICE_ICONS : DEVICES).map((d) => {
    const gap = deviceGap(d.value);
    return gap ? { ...d, disabled: true, title: gap, tip: gap } : d;
  });
  // Said for assistive tech with the device control, as its tooltips say it by pointer.
  const devicesNote = page
    ? (['phone', 'desktop'] as const)
        .filter((v) => !has(page, v))
        .map((v) => `No ${v} picture of this page${inStyle} yet.`)
        .join(' ')
    : `No pictures of this page${inStyle} yet.`;
  const themeChooser = (blank || showcase) && starterThemes.length > 1 && (
    <section className="np-preview-section" aria-labelledby={`${uid}-themes`}>
      <h4 id={`${uid}-themes`} className="field-label">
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
  const moreSection = !showcase && moreFrom.length > 0 && (
    <section className="np-preview-section np-more-section">
      <h4 id={`${uid}-more`} className={aside ? 'np-aside-title' : 'field-label'}>
        More designs from {theme.name}
      </h4>
      <div className="np-more" role="group" aria-labelledby={`${uid}-more`}>
        {moreFrom.map((o, i) => {
          const other = theme.kits.find((k) => k.id === o.id);
          // A picture that falls back to the design's own style, the one chosen having none of it, says so in its tag
          // and, for assistive tech, in the card's description.
          const fallback =
            !!variation && !!other && other.coversIn(variation).length === 0 && other.coversIn(other.variation || undefined).length > 0
              ? (shownVariation(theme, other, '')?.name ?? `${theme.name} default`)
              : null;
          return (
            <DesignCard
              key={o.id}
              theme={theme}
              starter={o.id}
              // In the style chosen for this design, else each in its own.
              variation={variation || other?.variation}
              className="np-more-card"
              aria-labelledby={`${uid}-more-${i}`}
              aria-describedby={fallback ? `${uid}-more-${i}-style` : undefined}
              onClick={() => onStarter(o.id)}
            >
              <span className="np-more-name" id={`${uid}-more-${i}`}>
                {o.name}
              </span>
              {fallback && (
                <span className="sr-only" id={`${uid}-more-${i}-style`}>
                  Pictured in {fallback}
                </span>
              )}
            </DesignCard>
          );
        })}
      </div>
    </section>
  );
  const fontsLine = theme.fonts.length > 0 && <p className="np-preview-facts">Fonts: {theme.fonts.join(', ')}</p>;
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
  const stage = (
    <div className="np-stage">
      {staged ? (
        // Keyed by the design and its style, so another's pages are shown at once, never held under its name.
        <KitStage
          key={`${theme.id}\n${staged.kit.id}\n${drawnIn ?? ''}`}
          pages={covers}
          page={staged.page}
          device={shownOn}
          caption={topCaption}
        />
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
        {pagesLine && <p className="np-preview-facts">{pagesLine}</p>}
        {kit && <p className="np-preview-facts">{kit.samples ? 'Sample pictures included' : 'No sample pictures'}</p>}
      </section>
      {themeChooser}
      {(contents.length > 0 || theme.fonts.length > 0 || theme.download) && (
        <section className="np-aside-section np-aside-theme">
          <h4 className="np-aside-title">{theme.name} theme</h4>
          {!theme.download && <p className="np-preview-facts">Installed on this computer</p>}
          {heldNote}
          {updateTo && !blocked && (
            <p className="np-preview-about">
              Version {theme.update} is installed on this computer. Creating your site updates it to {updateTo}
              {theme.downloadSize !== undefined ? ` (${formatBytes(theme.downloadSize)})` : ''}.
            </p>
          )}
          {theme.download && !updateTo && !blocked && (
            <p className="np-preview-about">
              Not installed yet: it downloads
              {theme.downloadSize !== undefined ? ` (${formatBytes(theme.downloadSize)})` : ''} when you create your site.
            </p>
          )}
          {/* A theme still installs on its own while no site can start from it (a saved catalogue's, #5148). */}
          {theme.download && asideActions}
          {contents.length > 0 && <p className="np-preview-facts">{contents.join(', ')}</p>}
          {fontsLine}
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
  return (
    <div
      className="np-preview"
      ref={rootRef}
      data-aside={aside ? '' : undefined}
      onFocus={(e) => {
        held.current = { el: e.target, style: !!styleGroup.current?.contains(e.target) };
      }}
    >
      <div
        ref={barRef}
        className={`np-stage-bar${barClassName ? ` ${barClassName}` : ''}`}
        data-compact={compact ? '' : undefined}
        data-stacked={stacked ? '' : undefined}
      >
        <div className="np-stage-start">
          {actions?.leading && <span className="np-stage-actions no-drag">{actions.leading}</span>}
          <div className="np-stage-name">
            <h3 ref={headingRef} tabIndex={-1} className="np-preview-title">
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
                ringed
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
