/**
 * The Themes view (#5145): every design a site can be started from, the installed themes' and those the theme catalogue
 * offers, in a view of its own that fills the window, to browse without starting anything. It is reached from Welcome's
 * side rail, File → Browse Themes…, the editor's App menu and its command menu, over Welcome or the open project, which
 * stays as it is underneath.
 *
 * It holds the shared gallery and preview (DesignGallery.tsx, useDesignGallery, #5142): a card opens its design's preview,
 * and "Start with this design" opens New project on naming the site, with that design, its style and, for a theme the
 * catalogue offers, the release that was shown (#5141). Back from there comes back to the preview; a project made from
 * it closes the view. Themes with no site kit make no card, so they are listed under the gallery, each installed or
 * installable from here as App settings › Themes offers it (catalogue-install-runs.ts).
 *
 * It is a dialog to the keyboard and to screen readers, as every full surface over the editor is (useDialogFocus):
 * what is under it is inert, Tab stays inside, and Escape goes back from a preview to the gallery, then closes it.
 */
import { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { Download, Info, LayoutTemplate, X } from 'lucide-react';
import { findTheme } from '@catalogue/index';
import type { StarterId } from '@catalogue/starter-options';
import { setState, useStore } from '../store';
import { catalogueInstalls, installFromCatalogue } from '../lib/catalogue-install-runs';
import { designKey, searchDesignThemes, type Design, type DesignTheme } from '../lib/design-gallery';
import { useDesignGallery, type ChosenDesign } from '../lib/design-gallery-state';
import { installProgressText } from '../lib/settings-themes';
import { useRefusedStarters } from '../lib/starter-refusals';
import { formatBytes } from '../lib/storage';
import { DesignGallery, DesignPreview, DownloadBlocked, galleryStart } from './DesignGallery';
import { NewProjectModal } from './ProjectDialogs';
import { Tooltip } from './Tooltip';
import { claimDialogFocus, Spinner, useDialogFocus } from './ui';
import './ThemesView.css';

/** What the gallery says when the design being looked at went (its theme removed, or the catalogue out of reach). */
const LOST_DESIGN = 'The design you were looking at is no longer available.';

/** Whether a theme makes no card of the gallery: it has no site kit the gallery can offer. */
const kitless = (t: DesignTheme) => t.kits.length === 0;

/** The Themes view while the store says it is open. */
export function ThemesHost() {
  const open = useStore((s) => s.themesOpen);
  return open ? <ThemesView onClose={() => setState({ themesOpen: false })} /> : null;
}

function ThemesView({ onClose }: { onClose: () => void }) {
  const ready = useStore((s) => s.packs.ready);
  const refused = useRefusedStarters();
  const gallery = useDesignGallery({ refused });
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
    pickedNow,
    pickedTheme,
    starterOk,
    chosenVariation,
    setVariation,
    blankFrom,
    showcaseFrom
  } = gallery;
  const [view, setView] = useState<'gallery' | 'preview'>('gallery');
  // The design to start with, while New project is open over the view on naming the site.
  const [starting, setStarting] = useState<ChosenDesign | null>(null);
  // Why the design being looked at went, said in the gallery it went back to.
  const [lost, setLost] = useState<string | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  // The card a preview was opened from, and where the gallery was scrolled to: going back finds both again.
  const returnTo = useRef<{ key: string; scroll: number | null } | null>(null);
  const titleId = useId();

  const backToGallery = () => {
    // The card the design was opened from, or, when it was opened another way (a blank site), the search.
    if (returnTo.current === null && picked) {
      const key = designKey(picked.themeId, picked.starter);
      if (found.some((d) => d.key === key)) returnTo.current = { key, scroll: null };
    }
    setView('gallery');
  };
  // Escape goes back a step: from a preview to the gallery, from the gallery out of the view.
  const onKeyDown = useDialogFocus(ref, () => (view === 'preview' ? backToGallery() : onClose()));

  const openDesign = (d: Design) => {
    returnTo.current = { key: d.key, scroll: bodyRef.current?.scrollTop ?? 0 };
    choose(d.theme.id, d.kit.id);
    setLost(null);
    setView('preview');
  };
  const openStarter = (theme: DesignTheme | null, starter: 'blank' | 'showcase') => {
    if (!theme) return;
    returnTo.current = null;
    choose(theme.id, starter);
    setLost(null);
    setView('preview');
  };

  // The design looked at went (its theme removed, the catalogue out of reach, or a kit its new release hasn't): back to
  // the gallery, saying so. While New project is over the view, it says so itself.
  useEffect(() => {
    if (view !== 'preview' || !loaded || pickedTheme || starting) return;
    setView('gallery');
    setLost(LOST_DESIGN);
  }, [view, loaded, pickedTheme, starting]);

  // Each step starts where its work is: the gallery's search (its first design when it offers none), or the design's
  // name. Back in the gallery, the card the preview was opened from, where it was.
  useLayoutEffect(() => {
    if (!ready) return;
    const body = bodyRef.current;
    if (view === 'gallery') {
      const back = returnTo.current;
      returnTo.current = null;
      if (back && body && back.scroll !== null) body.scrollTop = back.scroll;
      const card = back ? body?.querySelector<HTMLElement>(`.design-card[data-design="${CSS.escape(back.key)}"]`) : null;
      (card ?? galleryStart(body))?.focus({ preventScroll: !!card && back?.scroll !== null });
      // Brought into view when it was not where it was (designs came or went while the preview was open, or it was
      // picked another way); one still in sight doesn't move.
      card?.scrollIntoView({ block: 'nearest' });
      return;
    }
    if (body) body.scrollTop = 0;
    headingRef.current?.focus();
  }, [view, ready]);

  // A theme to download that can't be now (#5137): the design stays on show and says so, with Try again.
  const downloadBlocked = !!pickedTheme?.download && !findTheme(pickedTheme.id) && !canDownload;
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

  const start = () => {
    if (!picked || !pickedTheme) return;
    const choice = pickedTheme.choice;
    setStarting({
      themeId: pickedTheme.id,
      starter: picked.starter,
      ...(chosenVariation ? { variation: chosenVariation } : {}),
      // A theme the catalogue offers is made from the release whose pages were shown (#5141).
      ...(choice.kind === 'available' ? { release: choice.release.version } : {})
    });
  };

  // Themes with no kit follow the search as the designs do (fonts and style names too), and step aside under a kind of
  // site or a theme, which are about kits; one with an install under way, or one that failed, stays in sight whatever
  // they say, so its Cancel or its reason stays in reach.
  const installs = useSyncExternalStore(catalogueInstalls().subscribe, catalogueInstalls().get);
  const searched = new Set(searchDesignThemes(themes.filter(kitless), gallery.query));
  const plain = themes
    .filter(kitless)
    .filter((t) => installs.running.has(t.id) || installs.failed.has(t.id) || (!gallery.type && !gallery.theme && searched.has(t)));

  let body;
  if (!ready)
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
        variation={chosenVariation}
        onVariation={setVariation}
        onStarter={(s) => setPicked({ themeId: shown.theme.id, starter: s })}
        starterThemes={starterThemes}
        onTheme={(themeId) => {
          // A variation belongs to the theme that offers it; the new theme starts on its own default.
          setVariation('');
          setPicked({ themeId, starter: generic });
        }}
        headingRef={headingRef}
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
        <p className="themes-lead">
          Every design you can start a site from, from your installed themes and the theme catalog. Open one to see its pages and styles.
        </p>
        {lost && (
          <div className="scope-note info" role="status">
            <Info aria-hidden="true" />
            <span>{lost}</span>
          </div>
        )}
        <DesignGallery
          designs={gallery.designs}
          found={found}
          types={gallery.types}
          type={gallery.type}
          onType={gallery.setType}
          themes={gallery.filterThemes}
          theme={gallery.theme}
          onTheme={gallery.setTheme}
          controls={gallery.controls}
          query={gallery.query}
          onQuery={gallery.setQuery}
          notice={notice}
          onRetry={retry}
          onInstallFile={() => void gallery.installFromFile()}
          installing={gallery.installing}
          noneInstalled={gallery.noneInstalled}
          onOpen={openDesign}
          onBlank={blankFrom ? () => openStarter(blankFrom, 'blank') : undefined}
          onShowcase={showcaseFrom ? () => openStarter(showcaseFrom, 'showcase') : undefined}
          searchRef={searchRef}
        />
        {plain.length > 0 && <KitlessThemes themes={plain} />}
      </>
    );

  return createPortal(
    <div className="overlay-backdrop themes-backdrop">
      <div
        ref={ref}
        tabIndex={-1}
        className="themes-view"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        data-step={!ready ? 'loading' : shown ? 'preview' : 'gallery'}
        aria-busy={!ready || (checking && !loaded) || undefined}
        onKeyDown={onKeyDown}
      >
        <header className="themes-bar drag">
          <LayoutTemplate className="themes-bar-icon" aria-hidden="true" />
          <h2 id={titleId} className="themes-title">
            Themes
          </h2>
          <Tooltip label="Close">
            <button type="button" className="icon-btn no-drag" aria-label="Close" onClick={onClose}>
              <X />
            </button>
          </Tooltip>
        </header>
        <div className="themes-body" ref={bodyRef}>
          <div className="themes-content">{body}</div>
        </div>
        {shown && (
          <footer className="themes-foot">
            <button type="button" className="btn" onClick={backToGallery}>
              Back to designs
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={!starterOk(pickedNow, shown.picked.starter) || downloadBlocked}
              onClick={start}
            >
              Start with this design
            </button>
          </footer>
        )}
      </div>
      {starting && (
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
      )}
    </div>,
    document.body
  );
}

/**
 * The themes that make no card of the gallery, having no site kit: listed so nothing App settings › Themes could
 * install is lost here, each installed, or installable with its progress, Cancel and failure as Settings shows them.
 */
function KitlessThemes({ themes }: { themes: readonly DesignTheme[] }) {
  const id = useId();
  return (
    <section className="themes-kitless" aria-labelledby={id}>
      <h3 id={id} className="themes-section-title">
        Themes without site kits
      </h3>
      <p className="themes-section-note">
        These themes have no ready-made sites. Install one to use its patterns and layouts in any project, or start a blank site with it.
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
  const store = catalogueInstalls();
  const now = useSyncExternalStore(store.subscribe, store.get);
  const run = now.running.get(theme.id);
  const failed = now.failed.get(theme.id);
  const statusId = `${useId()}-status`;
  const choice = theme.choice;
  const installed = choice.kind === 'installed';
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
      {choice.kind === 'installed' ? (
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
          onClick={() => void installFromCatalogue({ entry: choice.theme, release: choice.release })}
        >
          <Download aria-hidden="true" />
          {failed ? 'Try again' : 'Install'}
        </button>
      )}
    </li>
  );
}
