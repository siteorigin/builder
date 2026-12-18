/**
 * The Themes view (#5145): every design a site can be started from, the installed themes' and those the theme catalogue
 * offers, in a view of its own, to browse without starting anything. On Welcome it is one of the rail's two places, drawn
 * in the pane beside the rail (Home is the other); over an open project (File → Browse Themes, the editor's App menu and
 * its command menu) it fills the window, the project staying as it is underneath.
 *
 * It holds the shared gallery and preview (DesignGallery.tsx, useDesignGallery, #5142): a card opens its design's preview,
 * and "Start with this design" opens New project on naming the site, with that design, its style and, for a theme the
 * catalogue offers, the release that was shown (#5141). Back from there comes back to the preview; a project made from
 * it closes the view. A preview fills the window (#5147): the design's page as large as it fits, under a bar of its own
 * with Back to designs, the design's name, the page and device it is shown on, and Start with this design. Themes with
 * no site kit make no card, so they are listed under the gallery, each installed or installable from here. App settings
 * manages installed themes and shares this view's install queue with Downloads. A theme the catalogue offers can
 * be installed from its preview too, without starting
 * a site, and every install under way or failed that no row in sight shows is listed above the gallery, with its
 * progress and Cancel, or why it failed (catalogue-install-runs.ts).
 *
 * The designs are sorted Featured (the default), Newest or by Name, and those that appeared since the view was last opened,
 * or recently, are marked New (design-order.ts, #5149). Every design of the catalogue's the gallery shows is recorded as
 * seen (design-seen.ts), and the New marks stay as they were when the view was opened until it is opened again.
 *
 * It is a dialog to the keyboard and to screen readers, as every full surface over the editor is (useDialogFocus):
 * what is under it is inert, Tab stays inside, and Escape goes back from a preview to the gallery, then closes it.
 */
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { ArrowLeft, ChevronDown, Download, FileArchive, Info, X } from 'lucide-react';
import { findTheme } from '@catalogue/index';
import type { StarterId } from '@catalogue/starter-options';
import { setState, useStore } from '../store';
import { useOffline } from '../lib/connection';
import { useI18n } from '../lib/i18n';
import { admittedRemote } from '../lib/remote-session';
import { catalogueInstalls, installFromCatalogue } from '../lib/catalogue-install-runs';
import type { CatalogueInstallsState } from '../lib/catalogue-installs';
import { designDownloadsFirst, designKey, designRelease, type Design, type DesignTheme } from '../lib/design-gallery';
import { useDesignGrid } from './DesignGrid';
import { useDesignGallery, type ChosenDesign } from '../lib/design-gallery-state';
import { listedDesignKeys, newDesignKeys } from '../lib/design-order';
import { useGallerySort } from '../lib/design-gallery-sort';
import { markDesignsSeen, seenDesigns } from '../lib/design-seen';
import { installProgressText } from '../lib/settings-themes';
import { useRefusedStarters } from '../lib/starter-refusals';
import { formatBytes } from '../lib/storage';
import { DesignGallery, DesignPreview, DownloadBlocked, focusGallery, galleryStart } from './DesignGallery';
import { NewProjectModal } from './ProjectDialogs';
import { Tooltip } from './Tooltip';
import { claimDialogFocus, Spinner, useDialogFocus, useMenu } from './ui';
import { isImeComposing } from '../lib/ime';
import './ThemesView.css';

/** What the gallery says when the design being looked at went (its theme removed, or the catalogue out of reach). */
const LOST_DESIGN = 'The design you were looking at is no longer available.';
/**
 * The narrowest an embedded view keeps a preview's details beside its stage: their 340px and a stage of 1060px, as
 * wide as a laptop's folded stage, so a laptop's window gives the stage the whole pane and folds the details under it,
 * and hiding the finder there never brings them back beside a stage narrower than the one it had.
 */
const ROOMY_PREVIEW = 1400;

/**
 * What the gallery offers, in a sentence under its heading: how many designs from which themes, and what opening one
 * shows, so three designs from one theme read as a deliberate choice and a catalogue of dozens says its size. Short
 * enough to keep to one line over the tools, counted from the designs on offer. With no theme installed yet
 * (`downloads`, #5060), its second sentence says instead that a design's theme comes with it, so a newcomer knows there
 * is nothing to install first.
 */
export function galleryLede(designs: readonly Design[], { downloads = false }: { downloads?: boolean } = {}): string {
  const themes = [...new Map(designs.map((d) => [d.theme.id, d.theme.name])).values()];
  const from = themes.length === 1 ? `the ${themes[0]} theme` : `${themes.length} themes`;
  const count = designs.length === 1 ? '1 design' : `${designs.length} designs`;
  const their = designs.length === 1 ? 'its' : 'their';
  return downloads
    ? `Preview ${count} from ${from}. The theme you choose downloads when you create your site.`
    : `Preview ${count} from ${from}. Explore ${their} pages and styles before you start.`;
}

/** Whether a theme makes no card of the gallery: it has no site kit the gallery can offer. */
const kitless = (t: DesignTheme) => t.kits.length === 0;

/** Whether `theme` has an install from the catalogue under way or failed that is this view's: any but an update's. */
function ownInstall(installs: CatalogueInstallsState, theme: string): boolean {
  const it = installs.running.get(theme) ?? installs.failed.get(theme);
  return !!it && !it.update;
}

/** A held key fires one press: its repeats don't press the control that took the pressed one's place. */
const oncePerPress = (e: KeyboardEvent) => {
  if ((e.key === 'Enter' || e.key === ' ') && e.repeat) e.preventDefault();
};

/** Closes the Themes view, wherever it is shown. */
export const closeThemes = () => setState({ themesOpen: false, themesOpener: null, themesDesign: null, themesAfter: null });

/**
 * The Designs view over the window while the store says it is open. On Welcome (`onWelcome`) it is drawn in Welcome's
 * own pane instead, beside the rail (Welcome.tsx), so nothing is drawn here.
 */
export function ThemesHost({ onWelcome = false }: { onWelcome?: boolean }) {
  const open = useStore((s) => s.themesOpen);
  const opener = useStore((s) => s.themesOpener);
  const design = useStore((s) => s.themesDesign);
  const after = useStore((s) => s.themesAfter);
  return open && !onWelcome ? <ThemesView opener={opener} design={design} after={after} onClose={closeThemes} /> : null;
}

/**
 * `design`: the design to open on, its preview (Welcome's showcase, #5151), as the gallery would open it. Back goes on to
 * the whole gallery. `embedded`: drawn in Welcome's pane, one of its places beside Home, rather than over the window: no
 * dialog, nothing under it inert, no Close (the rail's Home goes back), and Escape steps back from a preview to the
 * gallery, then to Home. `fromHome`: the preview on show was opened from Home (a card, a recommendation), so Back goes
 * Home, where it came from. A design given while the view is open (a recommendation's Preview beside the gallery) opens
 * its preview in place, the gallery's search and filters kept for Back. `galleryRequest`: counted up when the rail's
 * Browse themes is chosen again, which brings a preview back to the gallery, its search and filters as they were.
 * `after`: the designs Home showed, by key, for a gallery opened as the rest of them: once its designs are in, the first
 * one Home didn't show is brought into view with the focus, every design still in the gallery in its usual order.
 */
export function ThemesView({
  opener,
  design,
  onClose,
  embedded = false,
  fromHome = false,
  onLeaveHome,
  galleryRequest = 0,
  after = null,
  onAskForDesigns
}: {
  opener: HTMLElement | null;
  design: ChosenDesign | null;
  after?: readonly string[] | null;
  onClose: () => void;
  embedded?: boolean;
  fromHome?: boolean;
  /** A preview opened from Home that gave way to the gallery (its design gone): the gallery is Themes' place again. */
  onLeaveHome?: () => void;
  galleryRequest?: number;
  /** On Welcome with AI features on: asks its design finder for designs for words the gallery found none for (#6927). */
  onAskForDesigns?: (query: string) => void;
}) {
  const ready = useStore((s) => s.packs.ready);
  const { t } = useI18n('settings');
  const refused = useRefusedStarters();
  const grid = useDesignGrid();
  const gallery = useDesignGallery({ refused, opened: design ?? undefined });
  // The Manage themes menu beside the title.
  const manage = useMenu();
  const {
    notice,
    checking,
    canDownload,
    retry,
    loaded,
    themes,
    found,
    picked,
    setPicked,
    choose,
    pickStarter,
    open: openGiven,
    pickedNow,
    pickedTheme,
    starterOk,
    chosenVariation,
    setVariation,
    blankFrom,
    showcaseFrom,
    blankWith,
    showcaseWith,
    designs,
    discovery,
    controls
  } = gallery;
  // The order the designs are in (#5149), as New project's gallery has it: lib/design-gallery-sort.ts.
  const { sort, options: sorts, setSort, ordered } = useGallerySort({ designs, found, discovery, matches: gallery.matches });
  // The designs seen as the view opened: what marks a design New for as long as it is open (#5149). Whether one appeared
  // recently is asked of the clock as the designs come, so one published after the view opened is recent too.
  const [seenBefore] = useState(seenDesigns);
  const fresh = useMemo(() => newDesignKeys(designs, discovery, seenBefore, Date.now()), [designs, discovery, seenBefore]);
  const [view, setView] = useState<'gallery' | 'preview'>(design ? 'preview' : 'gallery');
  // The page a design was given on (a Welcome card's picture, #5807): its preview opens there rather than on Home.
  const openOn = useMemo(() => (design?.page ? { kit: design.starter, page: design.page } : null), [design]);
  // The design to start with, while New project is open over the view on naming the site.
  const [starting, setStarting] = useState<ChosenDesign | null>(null);
  // Why the design being looked at went, said in the gallery it went back to.
  const [lost, setLost] = useState<string | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  // A preview has its details beside the stage while the view is wide enough for both; narrower (a place on Welcome beside
  // the rail and the finder, on a laptop) they fold under it, so the stage keeps the width a design is judged at.
  const [roomy, setRoomy] = useState(true);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!embedded || !el || typeof ResizeObserver === 'undefined') return;
    const watch = new ResizeObserver(() => setRoomy(el.clientWidth >= ROOMY_PREVIEW));
    watch.observe(el);
    return () => watch.disconnect();
  }, [embedded]);
  // Embedded, the view is a place on Welcome, not a dialog: the dialog's focus trap is handed a ref that never holds one.
  const noDialog = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  // The card a preview was opened from, and where the gallery was scrolled to: going back finds both again.
  const returnTo = useRef<{ key: string; scroll: number | null; held?: boolean } | null>(null);
  const titleId = useId();
  const offerStatusId = `${titleId}-install`;
  const startRef = useRef<HTMLButtonElement>(null);
  // A guest in another computer's live session browses and installs themes here (#5148), as App settings let it, but
  // starts no site of this computer's until it has left (lib/remote-session.ts).
  const guest = useStore((s) => !!admittedRemote(s));

  const backToGallery = () => {
    // The card the design was opened from, or, when it was opened another way (a blank site), the search.
    if (returnTo.current === null && picked) {
      const key = designKey(picked.themeId, picked.starter);
      if (found.some((d) => d.key === key)) returnTo.current = { key, scroll: null };
    }
    setView('gallery');
    // The design that was given is let go, so the same recommendation's Preview opens it again.
    setState({ themesDesign: null });
  };
  const back = () => (fromHome ? onClose() : backToGallery());
  // A design given while the view is open: its preview, in place, Back finding the gallery's search as it was left.
  const given = useRef(design);
  // Counted up for each design given while the view is open, so focus moves to its heading even when a preview was
  // already on show and the view itself doesn't change.
  const [givenRun, setGivenRun] = useState(0);
  useEffect(() => {
    if (given.current === design) return;
    given.current = design;
    if (!design) return;
    returnTo.current = null;
    // The design as it was described, its release, digest and style with it, as when the view opens on it.
    openGiven(design);
    setLost(null);
    setView('preview');
    setGivenRun((n) => n + 1);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only a newly given design moves it
  }, [design]);
  // Browse themes chosen again: a preview gives way to the gallery.
  const asked = useRef(galleryRequest);
  useEffect(() => {
    if (asked.current === galleryRequest) return;
    asked.current = galleryRequest;
    if (view === 'preview') backToGallery();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only a new request moves it
  }, [galleryRequest]);
  // Escape goes back a step: from a preview to where it came from, from the gallery out of the view.
  const onDialogKeyDown = useDialogFocus(embedded ? noDialog : ref, () => (view === 'preview' ? back() : onClose()), opener);
  const onKeyDown = embedded
    ? (e: KeyboardEvent) => {
        // A place on Welcome, not a dialog: Escape steps back out of a preview, and the gallery itself stays.
        if (e.key !== 'Escape' || e.defaultPrevented || isImeComposing(e) || view !== 'preview') return;
        e.preventDefault();
        if (!e.repeat) back();
      }
    : onDialogKeyDown;

  const openDesign = (d: Design) => {
    returnTo.current = { key: d.key, scroll: bodyRef.current?.scrollTop ?? 0, held: held.current !== null };
    choose(d.theme.id, d.kit.id);
    setLost(null);
    setView('preview');
    setState({ themesDesign: null });
  };
  const openStarter = (theme: DesignTheme | null, starter: 'blank' | 'showcase') => {
    if (!theme) return;
    returnTo.current = null;
    choose(theme.id, starter);
    setLost(null);
    setView('preview');
    setState({ themesDesign: null });
  };

  // The design looked at went (its theme removed, the catalogue out of reach, or a kit its new release hasn't): back to
  // the gallery, saying so. While New project is over the view, it says so itself.
  useEffect(() => {
    if (view !== 'preview' || !loaded || pickedTheme || starting || gallery.openedUnsure) return;
    setView('gallery');
    setLost(LOST_DESIGN);
    setState({ themesDesign: null });
    onLeaveHome?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the callback's identity moves nothing
  }, [view, loaded, pickedTheme, starting, gallery.openedUnsure]);

  // A preview with its design to show: one the view opened on waits for the themes to be read (below).
  const staged = view === 'preview' && !!pickedTheme && !!picked;
  // Each step starts where its work is: the gallery's search (its first design when it offers none), or the design's
  // name, once it is shown. Back in the gallery, the card the preview was opened from, where it was.
  useLayoutEffect(() => {
    if (!ready) return;
    const body = bodyRef.current;
    if (view === 'gallery') {
      const back = returnTo.current;
      returnTo.current = null;
      if (body) measureTools(body);
      // A short result was held a window tall to keep the tools stuck (below); held again before the scroll goes back,
      // or the scroll would be cut short and the tools come down.
      const start = back?.held && body ? galleryStartIn(body) : null;
      if (start && body) {
        start.start.style.minBlockSize = `${body.clientHeight}px`;
        held.current = start.start;
      }
      const cancel = focusGallery(body, body, grid, back);
      if (body) lastScroll.current = body.scrollTop;
      return cancel;
    }
    if (body) body.scrollTop = 0;
    headingRef.current?.focus();
  }, [view, ready, staged, givenRun, grid]);
  // Opened as the rest of the designs Home showed: once the gallery has its designs, the first one Home didn't show
  // takes the focus where the gallery would have started, brought into view. Focus moved anywhere else meanwhile stays.
  const carryOn = useRef(after);
  useEffect(() => {
    const keys = carryOn.current;
    const body = bodyRef.current;
    if (!keys || view !== 'gallery' || !ready || !loaded || !notice || !body) return;
    carryOn.current = null;
    const at = document.activeElement;
    if (at && at !== document.body && at !== galleryStart(body) && !at.matches('.np-gallery')) return;
    const onHome = new Set(keys);
    const next = ordered.find((d) => !onHome.has(d.key));
    if (next) return focusGallery(body, body, grid, { key: next.key, scroll: null }, 'center');
  }, [view, ready, loaded, notice, grid, ordered]);
  // Another search, kind of site, theme or order shows its results from the top, focus staying on the control that
  // changed them: a list changed under the person never opens partway down. Back from a preview changes none of them.
  // Tools already stuck at the top stay there, the first results under them, so the control just used doesn't move
  // out from under the pointer: results too few to fill the window keep the gallery a window tall (held) until the
  // person scrolls back up past its start. Tools not yet stuck have the first results under them already.
  const filters = `${gallery.query}\n${gallery.type ?? ''}\n${gallery.theme ?? ''}\n${sort}\n${gallery.localFilter?.active}`;
  const lastFilters = useRef(filters);
  // Where the gallery was scrolled before this render: the browser has already pulled a shortened list's scroll back by
  // the time the effect below runs.
  const lastScroll = useRef(0);
  const held = useRef<HTMLElement | null>(null);
  const galleryStartIn = (body: HTMLElement) => {
    const start = body.querySelector<HTMLElement>('.themes-content > .np-gallery');
    return start ? { start, top: start.getBoundingClientRect().top - body.getBoundingClientRect().top + body.scrollTop } : null;
  };
  const measureTools = (body: HTMLElement) => {
    const tools = body.querySelector<HTMLElement>('.themes-content > .np-gallery > .np-gallery-tools');
    if (tools) body.style.setProperty('--gallery-tools-height', `${tools.offsetHeight}px`);
  };
  const release = () => {
    held.current?.style.removeProperty('min-block-size');
    held.current = null;
  };
  useLayoutEffect(() => {
    // Until main answers, the grid still has the previous results' height.
    if (gallery.searching || lastFilters.current === filters) return;
    lastFilters.current = filters;
    const body = bodyRef.current;
    const at = body && view === 'gallery' ? galleryStartIn(body) : null;
    // Pinned: scrolled to where the tools stick or past it, the place an earlier filter left them included.
    const pinned = !!at && lastScroll.current >= at.top - 1;
    release();
    if (!body || !at || !pinned) return;
    if (body.scrollHeight - body.clientHeight < at.top) {
      at.start.style.minBlockSize = `${body.clientHeight}px`;
      held.current = at.start;
    }
    body.scrollTop = at.top;
    lastScroll.current = at.top;
  }, [filters, view, gallery.searching]);
  // Focus is kept clear of the stuck tools by their own height (scroll-padding, ThemesView.css), not a worst case: a
  // card back from its preview that is already in sight under the tools stays where it was.
  useLayoutEffect(() => {
    const body = bodyRef.current;
    const tools = body?.querySelector<HTMLElement>('.themes-content > .np-gallery > .np-gallery-tools');
    if (!body || !tools) return;
    const seen = new ResizeObserver(() => measureTools(body));
    seen.observe(tools);
    return () => seen.disconnect();
  }, [view, ready, loaded]);
  const onBodyScroll = (body: HTMLElement) => {
    lastScroll.current = body.scrollTop;
    if (!held.current) return;
    const at = galleryStartIn(body);
    if (!at || body.scrollTop < at.top - 1) release();
  };

  // A theme to download that can't be now (#5137): the design stays on show and says so, with Try again.
  const downloadBlocked = !!pickedTheme && designDownloadsFirst(pickedTheme, (id) => !!findTheme(id)) && !canDownload;
  // Try again pressed in a preview: once the check that found the catalogue has taken the note and its button away,
  // focus, left nowhere, goes to the design's heading.
  const retried = useRef(false);
  useEffect(() => {
    if (!retried.current || checking) return;
    retried.current = false;
    const at = document.activeElement;
    if (downloadBlocked || (at && at !== document.body)) return;
    headingRef.current?.focus();
  }, [downloadBlocked, checking]);
  // The preview on show: the design opened, while it is still offered.
  const shown = view === 'preview' && pickedTheme && picked ? { theme: pickedTheme, picked } : null;

  // The catalogue's designs the gallery shows are seen from now on: those a search or a filter hides, or that came while
  // a preview or New project covered the gallery, are not, so Welcome goes on saying there are new ones until they are
  // shown.
  const listing = ready && view === 'gallery' && !starting && !gallery.searching ? found : null;
  useEffect(() => {
    if (listing) markDesignsSeen(listedDesignKeys(listing, discovery));
  }, [listing, discovery]);

  const start = () => {
    if (!picked || !pickedTheme) return;
    // Still the design the view opened on (a recommendation, #5340): the name suggested for the site goes with it, the
    // very copy of its release it named, and what the author told the assistant (#5341), in whichever style.
    const opened = design && design.themeId === pickedTheme.id && design.starter === picked.starter ? design : null;
    setStarting({
      themeId: pickedTheme.id,
      starter: picked.starter,
      ...(chosenVariation ? { variation: chosenVariation } : {}),
      // Made from the release whose pages were shown (#5141): the one the catalogue offers, or the one installed, so a
      // newer release offered by the time New project opens is never made in its place unseen.
      release: designRelease(pickedTheme),
      ...(picked.digest !== undefined ? { digest: picked.digest } : {}),
      ...(opened?.siteName ? { siteName: opened.siteName } : {}),
      ...(opened?.startupBrief ? { startupBrief: opened.startupBrief } : {})
    });
  };

  // Themes with no kit follow the search as the designs do (fonts and style names too), and step aside under a kind of
  // site or a theme, which are about kits; one with an install under way, or one that failed, stays in sight whatever
  // they say, so its Cancel or its reason stays in reach.
  const installs = useSyncExternalStore(catalogueInstalls().subscribe, catalogueInstalls().get);
  const plain = themes
    .filter(kitless)
    .filter(
      (t) =>
        ownInstall(installs, t.id) ||
        (!gallery.searching && !gallery.type && !gallery.theme && (!gallery.matches || gallery.matches.themes.has(t.id)))
    );
  // The theme the preview on show downloads, when the catalogue offers it: it can be installed alone (#5148), its
  // progress, Cancel and failure shown beside the actions, and a site waits to start from it until that is done.
  const offline = useOffline();
  const offer = shown?.theme.choice.kind === 'available' ? shown.theme.choice : null;
  const offerRun = offer ? installs.running.get(offer.theme.id) : undefined;
  const offerFailure = offer ? installs.failed.get(offer.theme.id) : undefined;
  // An older release installed is updated by it rather than installed (#4997): its failures are an update's.
  const offerUpdates = !!offer?.installed;
  const offerFailed = offerFailure && offerFailure.update === offerUpdates ? offerFailure : undefined;
  // The footer's install action went or was disabled under the focus (Cancel pressed, or the theme installed): focus,
  // left nowhere, goes to Start, or else to the design's heading.
  useEffect(() => {
    if (view !== 'preview') return;
    const at = document.activeElement;
    if (at && at !== document.body) return;
    (startRef.current && !startRef.current.disabled ? startRef.current : headingRef.current)?.focus();
  }, [view, offer?.theme.id, !!offerRun, offerRun?.canceling, !!offerFailed]); // eslint-disable-line react-hooks/exhaustive-deps

  // The design the view opened on, until the themes have been read and it can be told whether it is still offered.
  const waiting = !ready || (view === 'preview' && !shown && (!loaded || gallery.openedUnsure));
  let body;
  if (waiting)
    body = (
      <p className="np-notice" role="status">
        <Spinner decorative /> Loading themes…
      </p>
    );
  else if (shown) {
    // A blank site, or a development run's showcase, can be made from any theme that can make it: chosen in its preview.
    const generic: StarterId = shown.picked.starter;
    const starterThemes =
      generic === 'blank' ? themes.filter((t) => t.blank) : generic === 'showcase' ? themes.filter((t) => t.showcase) : [];
    body = (
      <DesignPreview
        theme={shown.theme}
        starter={generic}
        openOn={openOn}
        variation={chosenVariation}
        onVariation={setVariation}
        onStarter={pickStarter}
        starterThemes={starterThemes}
        onTheme={(themeId) => {
          // A variation belongs to the theme that offers it; the new theme starts on its own default.
          setVariation('');
          setPicked({ themeId, starter: generic });
        }}
        headingRef={headingRef}
        installable={shown.theme.choice.kind === 'available'}
        barClassName="themes-bar drag"
        oneRow
        aside={roomy}
        asideActions={
          offer && (
            <div className="themes-offer">
              {offer && (offerRun || offerFailed) && (
                <span className="themes-foot-status">
                  {offerRun ? (
                    <span className="themes-kitless-status" id={offerStatusId} role="status">
                      <Spinner decorative />
                      <span>{installProgressText(offerRun.progress, offerRun.canceling, offerRun.update)}</span>
                    </span>
                  ) : (
                    offerFailed && (
                      <span className="themes-kitless-failed">
                        <span className="field-error" id={offerStatusId} role="alert">
                          {offerFailed.message}
                        </span>
                        <button
                          type="button"
                          className="btn btn-sm"
                          onKeyDown={oncePerPress}
                          onClick={() => catalogueInstalls().dismiss(offer.theme.id)}
                        >
                          Dismiss
                        </button>
                      </span>
                    )
                  )}
                </span>
              )}
              {offer &&
                (offerRun ? (
                  <button
                    type="button"
                    className="btn btn-sm"
                    aria-label={`Cancel ${offerUpdates ? 'updating' : 'installing'} ${offer.theme.name}`}
                    aria-describedby={offerStatusId}
                    // The Install it took the place of, held down: one press, not a Cancel too.
                    onKeyDown={oncePerPress}
                    disabled={offerRun.canceling}
                    onClick={() => void catalogueInstalls().cancel(offer.theme.id)}
                  >
                    {offerUpdates ? 'Cancel update' : 'Cancel install'}
                  </button>
                ) : (
                  <button
                    type="button"
                    className="btn btn-sm"
                    // Named first by the words it shows, so it can be asked for by them, then what it installs.
                    aria-label={`${offerFailed ? 'Try again' : offerUpdates ? 'Update theme only' : 'Install theme only'}: ${offer.theme.name} ${offer.release.version} without starting a site, a ${formatBytes(offer.release.size)} download`}
                    aria-describedby={offerFailed ? offerStatusId : undefined}
                    disabled={offline}
                    onKeyDown={oncePerPress}
                    onClick={() => void installFromCatalogue({ entry: offer.theme, release: offer.release, update: offerUpdates })}
                  >
                    <Download aria-hidden="true" />
                    {offerFailed ? 'Try again' : offerUpdates ? 'Update theme only' : 'Install theme only'}
                  </button>
                ))}
            </div>
          )
        }
        actions={{
          leading: (
            // It says where it goes, in a word that fits any width: Home, when the preview was opened there.
            <button type="button" className="btn themes-back" aria-label={fromHome ? 'Back to Home' : 'Back to themes'} onClick={back}>
              <ArrowLeft aria-hidden="true" />
              <span>{fromHome ? 'Home' : 'Themes'}</span>
            </button>
          ),
          trailing: (
            <>
              {guest && !(offer && (offerRun || offerFailed)) && (
                <span className="themes-foot-status field-hint">Leave the live session first to start a site of your own.</span>
              )}
              <button
                ref={startRef}
                // Focus can land here from an install action that went under a held key: its repeats start nothing.
                onKeyDown={oncePerPress}
                type="button"
                className="btn btn-primary"
                disabled={!starterOk(pickedNow, shown.picked.starter) || downloadBlocked || !!offerRun || guest}
                onClick={start}
              >
                {/* Named for what it starts, as a recommendation's Start is, so two beside each other are never taken for one. */}
                {generic === 'blank'
                  ? 'Start with a blank site'
                  : generic === 'showcase'
                    ? 'Start with the showcase'
                    : `Start with ${gallery.pickedKit?.name ?? 'this design'}`}
              </button>
              {!embedded && (
                <>
                  <span className="themes-bar-rule" aria-hidden="true" />
                  <Tooltip label="Close">
                    <button type="button" className="icon-btn" aria-label="Close" onClick={onClose}>
                      <X />
                    </button>
                  </Tooltip>
                </>
              )}
            </>
          )
        }}
        blocked={
          downloadBlocked && notice ? (
            <DownloadBlocked
              theme={shown.theme.name}
              notice={notice}
              onRetry={() => {
                retried.current = true;
                retry();
              }}
            />
          ) : undefined
        }
      />
    );
  } else
    body = (
      <>
        <header className="themes-head">
          <div className="themes-title-row">
            <h2 id={titleId} className="themes-title">
              Themes
            </h2>
            {/* The other ways to start, beside the title rather than among the filters: they start something, they
                narrow nothing. Every button here has the same outlined face, so each reads as a button at rest. */}
            <div className="themes-other-starts">
              {blankFrom && (
                <button type="button" className="btn btn-sm" data-gallery-blank onClick={() => openStarter(blankFrom, 'blank')}>
                  {blankWith ? `Start from a blank site with ${blankWith}` : 'Start from a blank site'}
                </button>
              )}
              {showcaseFrom && (
                <button type="button" className="btn btn-sm" onClick={() => openStarter(showcaseFrom, 'showcase')}>
                  {showcaseWith ? `Component showcase with ${showcaseWith}` : 'Component showcase'}
                </button>
              )}
              {/* The themes themselves, kept out of the way of choosing a design: one from a file, and the downloaded ones. A
                  menu, so it stands a little apart from the ways to start, with its chevron. */}
              <button
                type="button"
                className="btn btn-sm themes-manage"
                {...manage.triggerProps('manage')}
                onClick={(e) =>
                  manage.openAt(
                    e.currentTarget,
                    [
                      {
                        label: 'Install theme from file…',
                        icon: <FileArchive />,
                        disabled: gallery.installing,
                        onSelect: () => void gallery.installFromFile()
                      },
                      {
                        label: `${t('tabs.downloads')}…`,
                        icon: <Download />,
                        onSelect: () => {
                          if (!embedded) onClose();
                          setState({ modal: { kind: 'settings', tab: 'downloads' } });
                        }
                      }
                    ],
                    'Manage themes',
                    { end: true }
                  )
                }
              >
                Manage themes
                <ChevronDown aria-hidden="true" />
              </button>
              {manage.node}
            </div>
          </div>
          {gallery.offeredDesigns.length > 0 && (
            <p className="themes-lede">
              {galleryLede(gallery.offeredDesigns, { downloads: gallery.noneInstalled && notice?.kind === 'online' })}
            </p>
          )}
        </header>
        {lost && (
          <div className="scope-note info" role="status">
            <Info aria-hidden="true" />
            <span>{lost}</span>
          </div>
        )}
        <ThemeInstalls shown={new Set(plain.map((t) => t.id))} />
        <DesignGallery
          grid={grid}
          searching={gallery.searching}
          designs={designs}
          found={ordered}
          types={gallery.types}
          type={gallery.type}
          onType={gallery.setType}
          themes={gallery.filterThemes}
          theme={gallery.theme}
          onTheme={gallery.setTheme}
          localFilter={gallery.localFilter}
          controls={controls}
          query={gallery.query}
          onQuery={gallery.setQuery}
          notice={notice}
          onRetry={retry}
          onInstallFile={() => void gallery.installFromFile()}
          installing={gallery.installing}
          noneInstalled={gallery.noneInstalled}
          onOpen={openDesign}
          total={gallery.offeredDesigns.length}
          blankOffered={!!blankFrom}
          searchRef={searchRef}
          sort={{ value: sort, options: sorts, onChange: setSort }}
          fresh={fresh}
          matches={gallery.matches}
          shorter={gallery.shorter}
          recovery={gallery.recovery}
          onAskForDesigns={onAskForDesigns}
          fileElsewhere
        />
        {plain.length > 0 && <KitlessThemes themes={plain} />}
      </>
    );

  const newProject = starting && (
    <NewProjectModal
      design={starting}
      // Back, or closed: the preview the design was chosen in, as it was.
      onBack={() => setStarting(null)}
      onClose={() => setStarting(null)}
      // Made: the view goes with the dialog, and the new project takes the focus.
      onCreated={() => {
        claimDialogFocus();
        setStarting(null);
        onClose();
      }}
      // The open project kept, to finish what is being edited: both make way for it.
      onKeepEditing={() => {
        setStarting(null);
        onClose();
      }}
    />
  );
  const step = waiting ? 'loading' : shown ? 'preview' : 'gallery';
  // A design on its stage (#5147): its own bar, with the way back, the page, the device and the one action, stays in view
  // over the page, which takes the rest of the view.
  const stage = <div className="themes-stage">{body}</div>;
  const galleryPane = (
    <div className="themes-body" ref={bodyRef} onScroll={(e) => onBodyScroll(e.currentTarget)}>
      <div className="themes-content">{body}</div>
    </div>
  );

  // On Welcome, a place of its own in the pane beside the rail: named by its heading, nothing under it made inert.
  if (embedded)
    return (
      <div
        ref={ref}
        tabIndex={-1}
        className="themes-view embedded"
        role="region"
        aria-labelledby={shown || waiting ? undefined : titleId}
        // A preview is named for its design, which may have been opened from Home: the pane is not the gallery then.
        aria-label={shown ? `${gallery.pickedKit?.name ?? shown.theme.name} preview` : waiting ? 'Themes' : undefined}
        data-step={step}
        aria-busy={!ready || (checking && !loaded) || undefined}
        onKeyDown={onKeyDown}
      >
        {shown ? stage : galleryPane}
        {newProject}
      </div>
    );

  return createPortal(
    <div className="overlay-backdrop themes-backdrop">
      <div
        ref={ref}
        tabIndex={-1}
        className="themes-view"
        role="dialog"
        aria-modal="true"
        aria-labelledby={shown || waiting ? undefined : titleId}
        aria-label={shown || waiting ? 'Themes' : undefined}
        data-step={step}
        aria-busy={!ready || (checking && !loaded) || undefined}
        onKeyDown={onKeyDown}
      >
        {shown ? (
          stage
        ) : (
          <>
            {/* The window's drag strip, holding Close: the view's title is the gallery's heading, on the cards' edge. */}
            <header className="themes-bar themes-bar-plain drag">
              <Tooltip label="Close">
                <button type="button" className="icon-btn no-drag" aria-label="Close" onClick={onClose}>
                  <X />
                </button>
              </Tooltip>
            </header>
            {galleryPane}
          </>
        )}
      </div>
      {newProject}
    </div>,
    document.body
  );
}

/**
 * The installs from the catalogue under way, or failed, that no row in sight shows (#5148): a theme with a site kit
 * installed from its preview, whose card says nothing of it, and one the catalogue stopped offering meanwhile (it
 * expired, or SiteOrigin withdrew the release). `shown` is the themes whose own row shows theirs. An update is App
 * settings' to show, on the installed theme's row, and an install's failure goes once the theme is installed (from a
 * file, say).
 */
function ThemeInstalls({ shown }: { shown: ReadonlySet<string> }) {
  const store = catalogueInstalls();
  const now = useSyncExternalStore(store.subscribe, store.get);
  const packs = useStore((s) => s.packs);
  useEffect(() => {
    for (const [id, failure] of now.failed) if (!failure.update && findTheme(id)) store.dismiss(id);
  }, [now.failed, packs, store]);
  const id = useId();
  // A run whose theme is installed already (the themes load again before the request settles) has nothing to show.
  const ids = [...new Set([...now.running.keys(), ...now.failed.keys()])].filter(
    (theme) => !shown.has(theme) && ownInstall(now, theme) && !findTheme(theme)
  );
  if (!ids.length) return null;
  return (
    <section className="themes-installs" aria-labelledby={id}>
      <h3 id={id} className="themes-section-title">
        Theme installs
      </h3>
      <ul className="themes-kitless-list" aria-labelledby={id}>
        {ids.map((theme) => {
          const run = now.running.get(theme);
          const failed = now.failed.get(theme);
          return (
            <li key={theme} className="themes-kitless-row" data-theme={theme}>
              {run ? (
                <>
                  <span className="themes-kitless-status themes-kitless-text" role="status">
                    <Spinner decorative />
                    <span>
                      {run.name} {run.version} is being installed. {installProgressText(run.progress, run.canceling)}
                    </span>
                  </span>
                  <button
                    type="button"
                    className="btn btn-sm"
                    aria-label={`Cancel installing ${run.name}`}
                    disabled={run.canceling}
                    onClick={() => void store.cancel(theme)}
                  >
                    Cancel
                  </button>
                </>
              ) : (
                failed && (
                  <>
                    <span className="field-error themes-kitless-text" role="alert">
                      {failed.message}
                    </span>
                    <button type="button" className="btn btn-sm" onClick={() => store.dismiss(theme)}>
                      Dismiss
                    </button>
                  </>
                )
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/**
 * The themes that make no card of the gallery, having no site kit: listed so every theme the catalogue offers can be
 * installed here, each installed, or installable with its progress, Cancel and failure.
 */
function KitlessThemes({ themes }: { themes: readonly DesignTheme[] }) {
  const id = useId();
  return (
    <section className="themes-kitless" aria-labelledby={id}>
      <h3 id={id} className="themes-section-title">
        Themes without designs
      </h3>
      <p className="themes-section-note">
        These themes have no ready-made designs. Install one to use its patterns and layouts in any project, or start a blank site with it.
      </p>
      <ul className="themes-kitless-list" aria-labelledby={id}>
        {themes.map((t) => (
          <KitlessRow key={t.id} theme={t} />
        ))}
      </ul>
    </section>
  );
}

function KitlessRow({ theme }: { theme: DesignTheme }) {
  const offline = useOffline();
  const store = catalogueInstalls();
  const now = useSyncExternalStore(store.subscribe, store.get);
  // An update of it is App settings' to show, on its installed row.
  const run = ownInstall(now, theme.id) ? now.running.get(theme.id) : undefined;
  const failed = ownInstall(now, theme.id) ? now.failed.get(theme.id) : undefined;
  const statusId = `${useId()}-status`;
  const choice = theme.choice;
  // An older release installed that the catalogue's newest updates is installed all the same: its update is App
  // settings' to offer, on its installed row.
  const installed = choice.kind === 'installed' || !!choice.installed;
  // An install's failure has nothing left to say once the theme is installed (from a file, say), as in Settings.
  useEffect(() => {
    if (installed && failed && !failed.update) store.dismiss(theme.id);
  }, [installed, failed, store, theme.id]);
  return (
    <li className="themes-kitless-row" data-theme={theme.id}>
      <span className="themes-kitless-text">
        <strong>{theme.name}</strong>
        {theme.description && <span className="themes-kitless-about">{theme.description}</span>}
        {run ? (
          <span className="themes-kitless-status" id={statusId} role="status">
            <Spinner decorative />
            <span>{installProgressText(run.progress, run.canceling, run.update)}</span>
          </span>
        ) : failed && !(installed && !failed.update) ? (
          <span className="themes-kitless-failed">
            <span className="field-error" id={statusId} role="alert">
              {failed.message}
            </span>
            <button type="button" className="btn btn-sm" onClick={() => store.dismiss(theme.id)}>
              Dismiss
            </button>
          </span>
        ) : null}
      </span>
      {choice.kind === 'installed' || choice.installed ? (
        <span className="badge">Installed</span>
      ) : run ? (
        <button
          type="button"
          className="btn btn-sm"
          aria-label={`Cancel installing ${theme.name}`}
          aria-describedby={statusId}
          disabled={run.canceling}
          onClick={() => void store.cancel(theme.id)}
        >
          Cancel
        </button>
      ) : (
        <button
          type="button"
          className="btn btn-sm"
          aria-label={`${failed ? 'Try again to install' : 'Install'} ${theme.name} ${choice.release.version}, a ${formatBytes(choice.release.size)} download`}
          disabled={offline}
          onClick={() => void installFromCatalogue({ entry: choice.theme, release: choice.release })}
        >
          <Download aria-hidden="true" />
          {failed ? 'Try again' : 'Install'}
        </button>
      )}
    </li>
  );
}
