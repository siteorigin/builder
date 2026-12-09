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
 * An installed kit is pictured as New project always drew it (StarterPicture); a kit the catalogue offers by its
 * covers, before its theme is downloaded.
 */
import { useEffect, useId, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react';
import { Check, CloudDownload, Columns2, FileArchive, LayoutTemplate, Monitor, RefreshCw, Search, Smartphone, X } from 'lucide-react';
import type { SiteType } from '@catalogue/content';
import { stageDeviceFor, type StageDevice } from '@catalogue/kit-covers';
import type { StarterId } from '@catalogue/starter-options';
import { downloadBlockedText, type ProjectThemeNotice } from '../lib/catalogue-project';
import { themeContentFacts, type Design, type DesignKit, type DesignTheme, type GalleryControls } from '../lib/design-gallery';
import type { DesignSort } from '../lib/design-order';
import type { StyleFont } from '../lib/site-look';
import { formatBytes } from '../lib/storage';
import { useI18n } from '../lib/i18n';
import { Disclosure } from './Disclosure';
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
  anyStyle
}: {
  theme: DesignTheme;
  starter: StarterId;
  variation?: string;
  siteName?: string;
  open?: boolean;
  /**
   * A gallery card's picture (#5146): a catalogue kit with no cover in style `variation` is pictured by its covers in
   * another of its theme's styles, named on the picture, rather than by no picture at all.
   */
  anyStyle?: boolean;
}) {
  if (!theme.download) return <StarterPicture starter={starter} siteName={siteName} themeId={theme.id} variation={variation} />;
  const kit = theme.kits.find((k) => k.id === starter);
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
 * The theme a design comes from, said under its name, with a badge when it is downloaded first; on a gallery's card
 * (`installed`), one when it is installed already, so which designs are on this computer is plain at a glance (#5146);
 * and one when the design is New (#5149): it appeared since the Themes view was last opened, or recently.
 */
function ThemeLine({ theme, id, installed, isNew }: { theme: DesignTheme; id?: string; installed?: boolean; isNew?: boolean }) {
  return (
    <span className="design-theme" id={id}>
      {isNew && <span className="badge accent design-new">New</span>}
      <span>{theme.name} theme</span>
      {theme.download ? (
        <span className="badge">
          <CloudDownload aria-hidden="true" />
          Download
        </span>
      ) : (
        installed && (
          <span className="badge green design-installed">
            <Check aria-hidden="true" />
            Installed
          </span>
        )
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

/** What the gallery says about the themes it offers: a saved copy of the catalogue, none in reach, or no theme at all. */
function GalleryNotice({
  notice,
  onRetry,
  onInstallFile,
  installing,
  noneInstalled
}: {
  notice: ProjectThemeNotice | null;
  onRetry: () => void;
  onInstallFile: () => void;
  installing: boolean;
  noneInstalled: boolean;
}) {
  if (!notice)
    return (
      <p className="np-notice" role="status">
        <Spinner decorative /> Loading designs…
      </p>
    );
  // No theme installed yet (#5060), with the catalogue fresh: a design's theme downloads when the site is made, and a
  // theme file is a click away too. A check under way says nothing: its answer updates the designs in place (#5137).
  if (noneInstalled && notice.kind === 'online')
    return (
      <div className="scope-note info np-offline" data-notice="none-installed">
        <span className="np-offline-text" role="status">
          <span>
            No theme is installed yet. Choose a design to download its theme as your site is made, or install a theme from a file.
          </span>
        </span>
        <span className="np-offline-actions">
          <button type="button" className="btn btn-sm" disabled={installing} onClick={onInstallFile}>
            <FileArchive aria-hidden="true" />
            Install theme from file…
          </button>
        </span>
      </div>
    );
  if (notice.kind === 'online') return null;
  return (
    <div className="scope-note info np-offline" role="status" data-notice={notice.kind}>
      <span className="np-offline-text">
        <span>{notice.message}</span>
        <span className="np-offline-reason">{notice.reason}</span>
      </span>
      <span className="np-offline-actions">
        <RetryButton notice={notice} onRetry={onRetry} />
        {notice.kind === 'no-theme' && (
          <button type="button" className="btn btn-sm" disabled={installing} onClick={onInstallFile}>
            <FileArchive aria-hidden="true" />
            Install theme from file…
          </button>
        )}
      </span>
    </div>
  );
}

/**
 * Try again, while the catalogue can be checked: Checking… while a check is under way, still focusable then, so the key
 * pressed on it keeps its place while the answer comes.
 */
function RetryButton({ notice, onRetry }: { notice: ProjectThemeNotice; onRetry: () => void }) {
  if (notice.kind === 'online' || !notice.canRetry) return null;
  const checking = notice.checking;
  return (
    <button type="button" className="btn btn-sm" aria-disabled={checking || undefined} onClick={() => !checking && onRetry()}>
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
  fresh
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
}) {
  const { t } = useI18n('welcome');
  const uid = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const filtered = !!type || !!theme || !!query.trim();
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
  return (
    <div className="np-gallery" ref={rootRef} data-layout={controls.layout} tabIndex={empty ? -1 : undefined}>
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
              className="select sm np-theme-filter"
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
              className="select sm np-sort"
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
      {controls.types && types.length > 0 && (
        <div className="np-types" role="group" aria-label="Kind of site">
          <button type="button" className="np-type" aria-pressed={type === null} onClick={() => onType(null)}>
            All designs
          </button>
          {types.map((id) => (
            <button key={id} type="button" className="np-type" aria-pressed={type === id} onClick={() => onType(type === id ? null : id)}>
              {t(`siteType.${id}`)}
            </button>
          ))}
        </div>
      )}
      <GalleryNotice
        notice={notice}
        onRetry={onRetry}
        onInstallFile={onInstallFile}
        installing={installing}
        noneInstalled={noneInstalled}
      />
      <div className="sr-only" role="status">
        {notice && filtered ? (found.length === 1 ? '1 design found.' : `${found.length} designs found.`) : ''}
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
                aria-describedby={showcase ? `${uid}-${i}-theme ${uid}-${i}-about ${uid}-${i}-styles` : `${uid}-${i}-theme`}
                onClick={() => onOpen(d)}
                // A key held down on what focus came from (Show all designs) doesn't open the card focus moved to.
                onKeyDown={(e) => {
                  if (e.repeat && e.key === 'Enter') e.preventDefault();
                }}
              >
                <DesignPicture theme={d.theme} starter={d.kit.id} variation={d.kit.variation} anyStyle />
                <span className="design-copy">
                  <strong id={`${uid}-${i}-name`}>{d.kit.name}</strong>
                  <ThemeLine theme={d.theme} id={`${uid}-${i}-theme`} installed isNew={fresh?.has(d.key)} />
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
        <div className="np-empty">
          <p>No designs match{query.trim() ? <> “{query.trim()}”</> : null}.</p>
          <button
            type="button"
            className="btn btn-sm"
            // The button goes as every design comes back, and focus with it to where the gallery starts (above).
            onClick={clear}
          >
            Show all designs
          </button>
        </div>
      ) : notice && notice.kind !== 'no-theme' ? (
        <p className="np-empty">No site kits are available yet.{onBlank && ' Start from a blank site instead.'}</p>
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
        <span className="np-specimen-colours" aria-hidden="true">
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

/** The devices the stage shows a page on, as its toggle offers them. */
const DEVICES: Array<SegmentedOption<StageDevice>> = [
  { value: 'desktop', label: 'Desktop', icon: <Monitor aria-hidden="true" /> },
  { value: 'phone', label: 'Phone', icon: <Smartphone aria-hidden="true" /> },
  { value: 'both', label: 'Side by side', icon: <Columns2 aria-hidden="true" /> }
];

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
  barClassName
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
}) {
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
  const styles = showcase
    ? []
    : [{ id: '', name: kit?.variation ? 'The kit’s own style' : `${theme.name} default`, swatches: [] as string[] }, ...theme.variations];
  const staged = kit && page ? { kit, page } : null;
  // A design shown in a style its pictures don't come in (or with none at all) is shown by a specimen of the style.
  const unpictured = !showcase && covers.length === 0;
  const shownStyle = drawnIn ? theme.variations.find((v) => v.id === drawnIn) : undefined;
  const specimenType = shownStyle ? shownStyle.type : theme.type;
  // Nothing to show (a catalogue default with no colours listed and no fonts) leaves the picture that was there.
  const specimenShown = !!shown && unpictured && hasSpecimen(shown.swatches, specimenType, theme.fonts);
  const specimen = shown && specimenShown && (
    <StyleSpecimen name={shown.name} swatches={shown.swatches} type={specimenType} fonts={theme.fonts} />
  );
  const contents = themeContentFacts(theme);
  return (
    <div className="np-preview">
      <div className={`np-stage-bar${barClassName ? ` ${barClassName}` : ''}`}>
        {actions?.leading && <span className="np-stage-actions no-drag">{actions.leading}</span>}
        <div className="np-stage-name">
          <h3 ref={headingRef} tabIndex={-1} className="np-preview-title">
            {name}
          </h3>
          <ThemeLine theme={theme} />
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
              <Segmented label="Preview device" value={shownOn} options={DEVICES} onChange={setDevice} />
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
        ) : theme.download && specimenShown && shown ? (
          // A catalogue design has nothing to draw before its theme is downloaded but its style.
          <div className="np-stage-specimen">
            <StyleSpecimen name={shown.name} swatches={shown.swatches} type={specimenType} fonts={theme.fonts} large />
          </div>
        ) : (
          <DesignPicture theme={theme} starter={starter} variation={drawnIn} open />
        )}
      </div>
      <Disclosure
        className="np-details"
        summary={
          <>
            Design details
            {/* The style the pages are drawn in, in sight while what can change it is folded away. */}
            {shown && <VariationNote variation={shown} />}
          </>
        }
      >
        <div className="np-details-body">
          <div className="np-preview-head">
            <p className="np-preview-about">{about}</p>
            {(kit || (theme.download && theme.downloadSize !== undefined)) && (
              <Facts className="np-preview-facts">
                {kit ? (kit.samples ? 'Sample pictures included' : 'No sample pictures') : ''}
                {theme.download && theme.downloadSize !== undefined ? `${formatBytes(theme.downloadSize)} download` : ''}
              </Facts>
            )}
            {theme.download && !blocked && (
              <p className="np-preview-download">
                {installable
                  ? `The ${theme.name} theme is downloaded when you create your site, or install it now to use its patterns and layouts in any project.`
                  : `The ${theme.name} theme is downloaded when you create your site. It’s then installed on this computer for later projects.`}
              </p>
            )}
          </div>
          {kit && kit.pages.length > 0 && (
            <section className="np-preview-section" aria-labelledby={`${uid}-pages`}>
              <h4 id={`${uid}-pages`} className="field-label">
                {kit.pages.length === 1 ? 'Includes 1 page' : `Includes ${kit.pages.length} pages`}
              </h4>
              <ul className="np-pages">
                {kit.pages.map((p, i) => (
                  <li key={`${i}:${p}`}>{p}</li>
                ))}
              </ul>
            </section>
          )}
          {contents.length > 0 && (
            <section className="np-preview-section" aria-labelledby={`${uid}-contents`}>
              <h4 id={`${uid}-contents`} className="field-label">
                In the {theme.name} theme
              </h4>
              <Facts className="np-preview-facts">{contents}</Facts>
            </section>
          )}
          {theme.fonts.length > 0 && (
            <section className="np-preview-section" aria-labelledby={`${uid}-fonts`}>
              <h4 id={`${uid}-fonts`} className="field-label">
                Fonts
              </h4>
              <Facts className="np-preview-facts">{theme.fonts}</Facts>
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
          {styles.length > 1 && (
            <section className="np-preview-section" aria-labelledby={`${uid}-style`}>
              <h4 id={`${uid}-style`} className="field-label">
                Style
              </h4>
              <div
                ref={styleGroup}
                className="np-variation"
                role="radiogroup"
                aria-labelledby={`${uid}-style`}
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
              {specimen}
            </section>
          )}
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
      </Disclosure>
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
      <DesignPicture theme={theme} starter={starter} variation={variation || kit?.variation || undefined} open />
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
