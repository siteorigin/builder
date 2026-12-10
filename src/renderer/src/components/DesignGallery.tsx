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
import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react';
import {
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
  Search,
  SearchX,
  Smartphone,
  X
} from 'lucide-react';
import type { SiteType } from '@catalogue/content';
import { stageDeviceFor, type StageDevice } from '@catalogue/kit-covers';
import type { StarterId } from '@catalogue/starter-options';
import { downloadBlockedText, type ProjectThemeNotice } from '../lib/catalogue-project';
import { themeContentFacts, type Design, type DesignKit, type DesignTheme, type GalleryControls } from '../lib/design-gallery';
import type { DesignSort } from '../lib/design-order';
import type { StyleFont } from '../lib/site-look';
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
  nameStyle = !anyStyle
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
}) {
  const kit = theme.kits.find((k) => k.id === starter);
  if (!theme.download)
    return (
      <StarterPicture
        starter={starter}
        siteName={siteName}
        themeId={theme.id}
        variation={variation}
        covers={kit?.coversIn(variation) ?? []}
        nameStyle={nameStyle}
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
  return <KitCoverCard className="starter-art cover" pages={covers} variation={named} fallback={none} open={open} />;
}

/**
 * The theme a design comes from, said under its name in muted type, and, when it is on this computer already, a plain
 * Installed status (#5146). Only the few that are installed are marked: a mark on every design the catalogue offers
 * would turn each card into a status report, and what a download involves is said where it happens, in the preview's
 * details and as the site is named.
 */
export function ThemeLine({ theme, id }: { theme: DesignTheme; id?: string }) {
  return (
    <span className="design-theme" id={id}>
      <span className="design-theme-name">{theme.name} theme</span>
      {!theme.download && (
        <span className="badge design-installed">
          <Check aria-hidden="true" />
          Installed
        </span>
      )}
    </span>
  );
}

/**
 * A design's name on its card, with New beside it when it appeared since the Themes view was last opened, or recently
 * (#5149): the one mark meant to catch the eye, so it takes the accent, as the rail's New on Themes does.
 */
export function DesignName({ name, id, newId, isNew }: { name: string; id: string; newId: string; isNew?: boolean }) {
  return (
    <span className="design-name">
      <strong id={id}>{name}</strong>
      {isNew && (
        <span className="badge accent design-new" id={newId}>
          New
        </span>
      )}
    </span>
  );
}

/**
 * Where keyboard focus starts in a gallery inside `within`: its search when it offers one, else its first design, else
 * (its designs still loading, or none) the gallery itself, which hands focus on as soon as it has somewhere to start.
 */
export function galleryStart(within: ParentNode | null | undefined): HTMLElement | null {
  return (
    within?.querySelector<HTMLElement>('.np-gallery .np-search input') ??
    within?.querySelector<HTMLElement>('.np-gallery .design-card') ??
    within?.querySelector<HTMLElement>('.np-gallery') ??
    null
  );
}

/**
 * A design's styles on a showcase card: the kit's own first, then its theme's other style variations, each by its
 * colours, named for a screen reader.
 */
function DesignStyles({ design, id }: { design: Design; id: string }) {
  const { theme, kit } = design;
  const own = shownVariation(theme, kit, '');
  const styles = [
    ...(own && own.swatches.length ? [{ key: '', name: own.name, swatches: own.swatches }] : []),
    ...theme.variations
      .filter((v) => v.id !== kit.variation && v.swatches.length)
      .map((v) => ({ key: v.id, name: v.name, swatches: v.swatches }))
  ];
  if (!styles.length) return null;
  return (
    <span className="design-styles" id={id}>
      <span className="sr-only">
        {styles.length === 1 ? `Style: ${styles[0].name}.` : `${styles.length} styles: ${styles.map((v) => v.name).join(', ')}.`}
      </span>
      {/* What the palettes are, in words: a row of colours alone doesn't say it is a choice of styles. */}
      {styles.length > 1 && (
        <span className="design-styles-count" aria-hidden="true">
          {styles.length} styles
        </span>
      )}
      {styles.map((v) => (
        <span key={v.key} className="kit-swatches" aria-hidden="true">
          {v.swatches.map((c, i) => (
            <i key={i} style={{ background: c }} />
          ))}
        </span>
      ))}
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
    <div className="scope-note info np-offline" role="status" data-notice={notice.kind} data-empty={empty ? '' : undefined}>
      {notice.kind === 'no-theme' && empty ? <LayoutTemplate aria-hidden="true" /> : <CloudOff aria-hidden="true" />}
      <span className="np-offline-body">
        <span className="np-offline-text">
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

/** Where a kind of site stands clear of the row's faded ends (ThemesView.css). */
const KINDS_FADE = 40;

/**
 * The kinds of site on one row that scrolls sideways (the Themes view). While some are out of sight, a pair of steps
 * after the row (the row keeps the tools' start edge) brings the next whole kind into view either way, for a pointer
 * that can't scroll sideways; each is spent at its end.
 * The kinds are reached by Tab whatever the row shows, so the steps are pointer aids, never Tab stops, and a click on
 * one leaves focus where it was.
 */
function KindsRow({ count, children }: { count: number; children: ReactNode }) {
  const rowRef = useRef<HTMLDivElement>(null);
  const [ends, setEnds] = useState<{ start: boolean; end: boolean } | null>(null);
  useLayoutEffect(() => {
    const row = rowRef.current?.querySelector<HTMLElement>('.np-types');
    if (!row) return;
    const measure = () => {
      const over = row.scrollWidth - row.clientWidth;
      const next = over > 1 ? { start: row.scrollLeft <= 1, end: row.scrollLeft >= over - 1 } : null;
      setEnds((was) => (was?.start === next?.start && was?.end === next?.end ? was : next));
    };
    measure();
    const seen = new ResizeObserver(measure);
    seen.observe(row);
    row.addEventListener('scroll', measure, { passive: true });
    return () => {
      seen.disconnect();
      row.removeEventListener('scroll', measure);
    };
  }, [count]);
  const step = (way: 1 | -1) => {
    const row = rowRef.current?.querySelector<HTMLElement>('.np-types');
    if (!row) return;
    const box = row.getBoundingClientRect();
    const kinds = [...row.children] as HTMLElement[];
    let left: number | undefined;
    if (way > 0) {
      // The first kind running into the far fade starts the row, clear of the near one.
      const next = kinds.find((k) => k.getBoundingClientRect().right > box.right - KINDS_FADE);
      if (next) left = row.scrollLeft + next.getBoundingClientRect().left - box.left - KINDS_FADE;
    } else {
      const last = kinds.findLast((k) => k.getBoundingClientRect().left < box.left + KINDS_FADE);
      if (last) left = row.scrollLeft + last.getBoundingClientRect().right - box.right + KINDS_FADE;
    }
    if (left === undefined) return;
    const still = row.ownerDocument.defaultView?.matchMedia('(prefers-reduced-motion: reduce)').matches;
    row.scrollTo({ left: Math.max(0, left), behavior: still ? 'auto' : 'smooth' });
  };
  const stepButton = (way: 1 | -1) => {
    const label = way > 0 ? 'More kinds of site' : 'Earlier kinds of site';
    return (
      <Tooltip label={label}>
        <button
          type="button"
          className="icon-btn np-types-step"
          aria-label={label}
          tabIndex={-1}
          disabled={way > 0 ? ends?.end : ends?.start}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => step(way)}
        >
          {way > 0 ? <ChevronRight aria-hidden="true" /> : <ChevronLeft aria-hidden="true" />}
        </button>
      </Tooltip>
    );
  };
  return (
    <div className="np-types-row" ref={rowRef} data-overflow={ends ? '' : undefined}>
      {children}
      {ends && (
        <span className="np-types-steps">
          {stepButton(-1)}
          {stepButton(1)}
        </span>
      )}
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
  // A sort is offered only where there is a grid to order and more than one way to order it.
  const sorting = !!sort && sort.options.length > 1;
  const clear = () => {
    onQuery('');
    onType(null);
    onTheme(null);
  };
  // Focus left with what held it (a search or a card taken away as the designs changed), or held by the gallery itself
  // while it had nothing to start on: it goes where the gallery starts. Focus anywhere else stays put, the dialog
  // around the gallery included (a click on its other content).
  const empty = found.length === 0 && !controls.search;
  useEffect(() => {
    const root = rootRef.current;
    const active = root?.ownerDocument.activeElement;
    if (!root || (active && active !== root.ownerDocument.body && active !== root)) return;
    galleryStart(root.parentElement)?.focus({ preventScroll: true });
  }, [controls.search, found]);
  // The kinds of site to narrow the designs by, each a toggle.
  const kinds =
    controls.types && types.length > 0 ? (
      <div className="np-types" role="group" aria-label="Kind of site">
        <button type="button" className="np-type" data-label="All designs" aria-pressed={type === null} onClick={() => onType(null)}>
          All designs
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
    <div className="np-gallery" ref={rootRef} data-layout={controls.layout} tabIndex={empty ? -1 : undefined}>
      {/* The tools over the designs, together, so a host can keep them in sight while the designs scroll under them. */}
      <div className="np-gallery-tools">
        {(controls.search || controls.themes || sorting || others) && (
          <div className="np-gallery-head">
            {controls.search && (
              <div className="search np-search">
                <Search aria-hidden="true" />
                <input
                  ref={searchRef}
                  type="search"
                  className="input"
                  placeholder="Search designs"
                  aria-label="Search designs"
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
            )}
            {others && (
              <div className="np-other-starts">
                {onBlank && (
                  <button type="button" className="btn" onClick={onBlank}>
                    Start from a blank site
                  </button>
                )}
                {onShowcase && (
                  <button type="button" className="btn" onClick={onShowcase}>
                    Component showcase
                  </button>
                )}
              </div>
            )}
          </div>
        )}
        {kinds && (kindsRow ? <KindsRow count={types.length}>{kinds}</KindsRow> : kinds)}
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
      {found.length > 0 ? (
        <ul
          className="design-grid"
          id={`${uid}-designs`}
          aria-label="Designs"
          data-layout={controls.layout}
          style={showcase ? ({ '--designs': found.length } as CSSProperties) : undefined}
        >
          {found.map((d, i) => (
            <li key={d.key}>
              <button
                type="button"
                className="design-card"
                data-design={d.key}
                aria-labelledby={`${uid}-${i}-name`}
                aria-describedby={[
                  fresh?.has(d.key) ? `${uid}-${i}-new` : '',
                  `${uid}-${i}-theme`,
                  showcase ? `${uid}-${i}-about ${uid}-${i}-styles` : ''
                ]
                  .filter(Boolean)
                  .join(' ')}
                onClick={() => onOpen(d)}
                // A key held down on what focus came from (Show all designs) doesn't open the card focus moved to.
                onKeyDown={(e) => {
                  if (e.repeat && e.key === 'Enter') e.preventDefault();
                }}
              >
                <DesignPicture theme={d.theme} starter={d.kit.id} variation={d.kit.variation} anyStyle />
                <span className="design-copy">
                  <DesignName name={d.kit.name} id={`${uid}-${i}-name`} newId={`${uid}-${i}-new`} isNew={fresh?.has(d.key)} />
                  <ThemeLine theme={d.theme} id={`${uid}-${i}-theme`} />
                  {showcase && d.kit.description && (
                    <span className="design-about" id={`${uid}-${i}-about`}>
                      {d.kit.description}
                    </span>
                  )}
                  {showcase && <DesignStyles design={d} id={`${uid}-${i}-styles`} />}
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : designs.length > 0 ? (
        // The search and filters control what is here, so it carries the id they name while no design is.
        <div className="np-empty" id={`${uid}-designs`}>
          <SearchX className="np-empty-mark" aria-hidden="true" />
          <p>No designs match{query.trim() ? <> “{query.trim()}”</> : null}.</p>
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
          No site kits are available yet.{onBlank && ' Start from a blank site instead.'}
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
function specimenNote(colors: boolean, fonts: boolean): string {
  const what = colors && fonts ? 'these colors and fonts' : colors ? 'these colors' : 'these fonts';
  return `No page previews in this style. Your site’s pages are made in ${what}.`;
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
 * A design opened from the gallery, on a full stage (#5147): a bar with its name, the page shown and the device it is
 * shown on, then the page as large as the room allows, and under it, folded away, what the design includes, the other
 * starting points of its theme and its theme's style variations. A blank site is opened the same way, with the themes
 * that can make one to choose from.
 *
 * The stage takes the room its host gives `.np-preview`: the whole window under its bar in the Themes view, a set
 * height in New project. A host adds its own actions to the bar (`actions`), as the Themes view does with Back to
 * designs and Start with this design; New project keeps its own in its footer.
 */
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
  revealDetails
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
   * The bar keeps to one row (the Themes view's): narrower than COMPACT_BAR, the device choice is drawn by its icons,
   * each named in its tooltip, rather than wrapping the actions under the rest.
   */
  oneRow?: boolean;
  /**
   * Opened, the details are scrolled into the host's view (New project's, whose stage keeps its height and leaves them
   * under the dialog's foot, #5216). The Themes view gives up the stage's room to them instead.
   */
  revealDetails?: boolean;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const [compact, setCompact] = useState(false);
  useEffect(() => {
    const el = rootRef.current;
    if (!oneRow || !el || typeof ResizeObserver === 'undefined') return;
    const watch = new ResizeObserver(() => setCompact(el.clientWidth < COMPACT_BAR));
    watch.observe(el);
    return () => watch.disconnect();
  }, [oneRow]);
  const kit = theme.kits.find((k) => k.id === starter) ?? null;
  const blank = starter === 'blank';
  const showcase = starter === 'showcase';
  const name = kit?.name ?? (blank ? 'Blank site' : 'Component showcase');
  const about =
    kit?.description ??
    (blank ? 'One empty Home page with your header and footer.' : 'Every component the theme ships, on a page for each kind.');
  const shown = showcase ? undefined : shownVariation(theme, kit, variation);
  const drawnIn = variation || kit?.variation || undefined;
  // The kit's pages in the style chosen, as its release drew them in it (#5133), with the catalogue's full-length
  // renders of them (#5139).
  const covers = kit?.coversIn(drawnIn) ?? [];
  // The kit's page looked at, kept here so it is still chosen after a style drawn in no pictures is passed through, and
  // let go of once another starter is shown, so a kit chosen again opens on its Home as it did.
  const [looked, setLooked] = useState<{ kit: string; page: string } | null>(null);
  if (looked && looked.kit !== kit?.id) setLooked(null);
  const coverPage = looked && looked.kit === kit?.id ? looked.page : null;
  const page = covers.find((p) => p.key === coverPage) ?? covers[0];
  // The device chosen, kept while other pages, styles and kits of the theme are looked at, as long as the kit shown has
  // a picture on it; until one is chosen, the page's own.
  const [device, setDevice] = useState<StageDevice | null>(null);
  const shownOn: StageDevice = stageDeviceFor(covers, page, device);
  const styleGroup = useRef<HTMLDivElement>(null);
  // Its own IDs, so two previews in one document never take each other's labels.
  const uid = useId();
  const others: Array<{ id: StarterId; name: string }> = [
    ...theme.kits.map((k) => ({ id: k.id, name: k.name })),
    ...(theme.blank ? [{ id: 'blank', name: 'Blank site' }] : [])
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
  const unpictured = !showcase && covers.length === 0;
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
    stageSpecimen && specimenNote(stageSpecimen.swatches.length > 0, !!specimenType?.length || theme.fonts.length > 0);
  const contents = themeContentFacts(theme);
  // A design's styles are chosen in sight of its pages, with the details folded: the one shown is checked.
  const stylePicker = styles.length > 1 && (
    <div className="np-details-styles">
      <span id={`${uid}-style-pick`} className="np-details-label">
        Style
      </span>
      <div
        ref={styleGroup}
        className="np-variation"
        role="radiogroup"
        aria-labelledby={`${uid}-style-pick`}
        onKeyDown={(e) => {
          const step = e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : e.key === 'ArrowUp' || e.key === 'ArrowLeft' ? -1 : 0;
          if (!step) return;
          e.preventDefault();
          const ids = styles.map((s) => s.id);
          const at = Math.max(0, ids.indexOf(variation));
          const next = ids[(at + step + ids.length) % ids.length];
          onVariation(next);
          styleGroup.current?.querySelectorAll<HTMLElement>('[role="radio"]')[ids.indexOf(next)]?.focus();
        }}
      >
        {styles.map((v) => {
          const on = v.id === variation;
          const swatches = v.id ? v.swatches : (shownVariation(theme, kit, '')?.swatches ?? theme.swatches);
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
              <span className="np-swatches" aria-hidden="true">
                {swatches.map((c, k) => (
                  <i key={k} style={{ background: c }} />
                ))}
              </span>
              {v.name}
            </button>
          );
        })}
      </div>
    </div>
  );
  // A theme to download says when, beside the choice to start: before the name step, not only in it.
  const downloadNote = theme.download && !blocked && (
    <p className="np-details-note">The {theme.name} theme downloads when you create your site.</p>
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
  return (
    <div className="np-preview" ref={rootRef}>
      <div ref={barRef} className={`np-stage-bar${barClassName ? ` ${barClassName}` : ''}`} data-compact={compact ? '' : undefined}>
        <div className="np-stage-start">
          {actions?.leading && <span className="np-stage-actions no-drag">{actions.leading}</span>}
          <div className="np-stage-name">
            <h3 ref={headingRef} tabIndex={-1} className="np-preview-title">
              {name}
            </h3>
            <ThemeLine theme={theme} />
          </div>
        </div>
        {staged && (
          <div className="np-stage-controls">
            {covers.length > 1 ? (
              <label className="np-stage-page no-drag">
                <span className="field-label">Page</span>
                <select
                  className="select sm"
                  value={staged.page.key}
                  onChange={(e) => setLooked({ kit: staged.kit.id, page: e.target.value })}
                >
                  {covers.map((p) => (
                    <option key={p.key} value={p.key}>
                      {p.title}
                    </option>
                  ))}
                </select>
              </label>
            ) : (
              <span className="np-stage-page">
                <span className="field-label">Page</span>
                <span className="np-stage-page-only">{staged.page.title}</span>
              </span>
            )}
            <span className="no-drag">
              <Segmented label="Preview device" value={shownOn} options={compact ? DEVICE_ICONS : DEVICES} onChange={setDevice} ringed />
            </span>
          </div>
        )}
        {actions?.trailing && <span className="np-stage-actions np-stage-end no-drag">{actions.trailing}</span>}
      </div>
      {theme.download && blocked}
      <div className="np-stage">
        {staged ? (
          // Keyed by the design and its style, so another's pages are shown at once, never held under its name.
          <KitStage key={`${theme.id}\n${staged.kit.id}\n${drawnIn ?? ''}`} pages={covers} page={staged.page} device={shownOn} />
        ) : stageSpecimen ? (
          // A catalogue design has nothing to draw before its theme is downloaded but its style, and an installed one
          // nothing sharp at this size.
          <div className="np-stage-specimen">
            <StyleSpecimen name={stageSpecimen.name} swatches={stageSpecimen.swatches} type={specimenType} fonts={theme.fonts} large />
            <p className="np-stage-specimen-note">{stageSpecimenNote}</p>
          </div>
        ) : (
          <DesignPicture theme={theme} starter={starter} variation={drawnIn} open />
        )}
      </div>
      {/* A fold (WAI-ARIA APG disclosure) whose bar also holds the style choice and when the theme downloads, so those
          stay in reach and in reading order while what the design includes is folded away. */}
      <div ref={detailsRef} className="np-details" data-open={detailsOpen ? '' : undefined}>
        <div className="np-details-bar">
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
          {stylePicker || (shown && <VariationNote variation={shown} />)}
          {downloadNote}
        </div>
        <div id={`${uid}-details`} className="np-details-body" hidden={!detailsOpen}>
          {/* What the design is and makes, a specimen of a style its pictures don't show, then what comes with its theme. */}
          <div className="np-details-groups">
            <section className="np-preview-section np-preview-head" aria-labelledby={`${uid}-design`}>
              <h4 id={`${uid}-design`} className="field-label">
                This design
              </h4>
              <p className="np-preview-about">{about}</p>
              {kit && kit.pages.length > 0 && (
                <>
                  <h5 id={`${uid}-pages`} className="np-preview-sub">
                    {kit.pages.length === 1 ? 'Includes 1 page' : `Includes ${kit.pages.length} pages`}
                  </h5>
                  <ul className="np-pages" aria-labelledby={`${uid}-pages`}>
                    {kit.pages.map((p, i) => (
                      <li key={`${i}:${p}`}>{p}</li>
                    ))}
                  </ul>
                </>
              )}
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
                {contents.length > 0 && <Facts className="np-preview-facts np-theme-facts">{contents}</Facts>}
                {theme.fonts.length > 0 && (
                  <>
                    <h5 id={`${uid}-fonts`} className="np-preview-sub">
                      Fonts
                    </h5>
                    <Facts className="np-preview-facts">{theme.fonts}</Facts>
                  </>
                )}
                {theme.download && !blocked && (
                  <p className="np-preview-download">
                    {theme.downloadSize !== undefined ? `A ${formatBytes(theme.downloadSize)} download. ` : ''}
                    {/* When it downloads is said in the bar above; this says what it is and what else it is for. */}
                    {installable
                      ? 'Install it now to use its patterns and layouts in any project.'
                      : 'Once downloaded, it stays on this computer for later projects.'}
                  </p>
                )}
              </section>
            )}
            {(blank || showcase) && starterThemes.length > 1 && (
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
            )}
          </div>
          {!showcase && others.length > 1 && (
            <section className="np-preview-section np-more-section" aria-labelledby={`${uid}-more`}>
              <h4 id={`${uid}-more`} className="field-label">
                More from {theme.name}
              </h4>
              <div className="np-more" role="group" aria-labelledby={`${uid}-more`}>
                {others.map((o, i) => (
                  <button
                    key={o.id}
                    type="button"
                    className="np-more-card"
                    aria-pressed={o.id === starter}
                    // Named by the design alone: a picture in another style names that style too.
                    aria-labelledby={`${uid}-more-${i}`}
                    onClick={() => onStarter(o.id)}
                  >
                    <DesignPicture
                      theme={theme}
                      starter={o.id}
                      // In the style chosen for this design, else each in its own.
                      variation={variation || theme.kits.find((k) => k.id === o.id)?.variation}
                      anyStyle
                    />
                    <span className="np-more-name" id={`${uid}-more-${i}`}>
                      {o.name}
                    </span>
                  </button>
                ))}
              </div>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}

/** The design chosen, carried to the second step: its picture and names, and the way back to change it. */
export function DesignSummary({
  theme,
  starter,
  variation,
  onChange
}: {
  theme: DesignTheme;
  starter: StarterId;
  variation: string;
  onChange: () => void;
}) {
  const kit = theme.kits.find((k) => k.id === starter) ?? null;
  const name = kit?.name ?? (starter === 'blank' ? 'Blank site' : 'Component showcase');
  const style = starter === 'showcase' ? undefined : shownVariation(theme, kit, variation);
  return (
    <div className="np-summary">
      <DesignPicture theme={theme} starter={starter} variation={variation || kit?.variation || undefined} open nameStyle={false} />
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
        <button type="button" className="link-btn np-change" onClick={onChange}>
          Change design
        </button>
      </div>
    </div>
  );
}
