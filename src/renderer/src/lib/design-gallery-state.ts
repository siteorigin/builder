/**
 * The state of the design gallery's controls and of the design it has open (#5142), held apart from any dialog so
 * the gallery and its preview (components/DesignGallery.tsx) can sit in New project and in any other container: the
 * themes on offer (useProjectThemes, with the catalogue's notice and Try again), the designs they make, the kinds of
 * site to filter by, the search, a theme installed from a file, and the starting point opened with its style.
 *
 * Browsing never loads the editor's code. Whether the engine can make a starting point is checked only as it is about
 * to be made (New project's Create, then main's create); one refused then is left out through `refused`.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { SITE_TYPES, type SiteType } from '@catalogue/content';
import { searchDesigns } from '@catalogue/design-search';
import { fold, type DesignSearchScope } from '@catalogue/theme-catalogue';
import { listThemes } from '@catalogue/index';
import type { StarterId } from '@catalogue/starter-options';
import type { StartupBrief } from '@shared/startup-brief';
import { api, errorText, toast, useStore } from '../store';
import {
  blankTheme,
  showcaseTheme,
  chosenDesignTheme,
  designRelease,
  designThemes,
  pickedDesignTheme,
  filterGallery,
  galleryControls,
  galleryDesigns,
  galleryFilterTypes,
  galleryThemes,
  galleryMatches,
  gallerySiteTypes,
  searchTerms,
  shorterSearches,
  SHORTER_SEARCH_TERMS,
  type GalleryMatches,
  type DesignTheme
} from './design-gallery';
import { designDiscovery } from './design-order';
import { savedDesignNow, type SavedDesign } from './design-shortlist';
import { useI18n, type NamespaceText } from './i18n';
import { useProjectThemes } from './project-themes';

/**
 * What has been opened or chosen: a starting point of a theme, a kit by its ID or `blank` (or, in development,
 * `showcase`). `release`: the version of the theme it was picked from, which the gallery records as it is picked.
 * `digest`: that release's manifest digest, when the pick names the very copy of it (a recommendation, #5340): another
 * copy of the same version installed from a file is not it.
 */
export interface DesignPick {
  themeId: string;
  starter: StarterId;
  release?: string;
  digest?: string;
}

/**
 * A design chosen before New project opened (#5141), in a Themes view, Welcome's showcase or a recommendation of the
 * startup assistant (#5340): the dialog opens on its name step. `variation` is the style chosen, the kit's own when left
 * out; `release`, for a theme the catalogue offers, the version whose pages were shown, which is the one downloaded.
 * `siteName`: a name for the site to start the name step with, which the author can change (one the assistant
 * suggested). `startupBrief`: what the author told the assistant about the site (#5341), which the name step offers to
 * carry into the project.
 */
export interface ChosenDesign extends DesignPick {
  variation?: string;
  /** The page of its kit its preview opens on, by key, rather than Home: the page Welcome's card pictured (#5807). */
  page?: string;
  release?: string;
  siteName?: string;
  startupBrief?: StartupBrief;
}

export interface DesignGalleryOptions {
  /** A design chosen elsewhere (#5141): held, with its own release, until the gallery is shown (`endArrival`). */
  design?: ChosenDesign;
  /**
   * A design to open, as if it had been opened from the gallery (Welcome's showcase, #5151, or a recommendation, #5340):
   * the gallery's own, which a change of starting point or theme in its preview replaces as it would any other. It opens
   * in its `variation`, and at its `release` when it names one: a release no longer installed nor offered is a design
   * no longer offered.
   */
  opened?: ChosenDesign;
  /** A theme put first (the one a redesign was asked for, #4992). */
  first?: string;
  /** A theme put last, and not the one a blank site is made from while another can (the open site's own, for a redesign). */
  last?: string;
  /**
   * The starting points the engine refused, by theme, once one was about to be made (New project checks as it creates):
   * left out from then on. Browsing never checks them.
   */
  refused?: ReadonlyMap<string, ReadonlySet<string>>;
}

/**
 * What a search finds a kind of site by: its label, and where the label sums up words people still search by
 * (`siteTypeSearch.<id>`), those words too, so a café is found among the places to eat.
 */
function typeSearchLabel(t: NamespaceText<'welcome'>['t'], id: SiteType): string {
  const label = t(`siteType.${id}`);
  return id === 'hospitality' ? `${label} ${t('siteTypeSearch.hospitality')}` : label;
}

/** Never let a late answer replace a newer query, a cleared search, or a different set of releases. */
function useDesignSearch(themes: readonly DesignTheme[], query: string, scope: DesignSearchScope, labels: string[], held?: string) {
  const text = fold(query);
  const request = useMemo(() => (text ? { text, themes, scope, held, labels } : null), [text, themes, scope, held, labels]);
  const [answer, setAnswer] = useState<{ request: NonNullable<typeof request>; matches: GalleryMatches } | null>(null);
  useEffect(() => {
    if (!request) {
      setAnswer(null);
      return;
    }
    let current = true;
    const { text, labels, scope, held, themes } = request;
    void api.app
      .searchDesigns(text, labels, scope, held)
      // An IPC failure mustn't take search away from installed themes or the saved catalogue.
      .catch(() =>
        current
          ? searchDesigns(
              themes.map((t) => t.choice),
              text,
              labels
            )
          : null
      )
      .then((result) => {
        if (current && result) setAnswer({ request, matches: galleryMatches(result) });
      });
    return () => {
      current = false;
    };
  }, [request]);
  // Leave the previous cards in place but inactive while typing. Clearing is local and immediate.
  const matches = request && answer?.request.themes === themes ? answer.matches : null;
  return { matches, searching: !!request && answer?.request !== request };
}

/**
 * What each of a search's words finds alone, asked only once the whole search has found nothing (#6818): the same
 * search as the whole one (main's, or the shown releases' own when main can't answer), so what a shorter search offered
 * says it finds is what choosing it finds. `words` are the folded words, joined by spaces: a search typed differently
 * with the same words asks nothing again. Null until every word has answered, and for words or releases since changed;
 * empty, which offers no shorter search, when one couldn't be searched.
 */
function useWordSearches(
  words: string | null,
  themes: readonly DesignTheme[],
  scope: DesignSearchScope,
  labels: string[],
  held?: string
): GalleryMatches[] | null {
  const request = useMemo(() => (words ? { words, themes, scope, held, labels } : null), [words, themes, scope, held, labels]);
  const [answer, setAnswer] = useState<{ request: NonNullable<typeof request>; matches: GalleryMatches[] } | null>(null);
  useEffect(() => {
    if (!request) return;
    let current = true;
    const { words, themes, scope, held, labels } = request;
    const search = (text: string) =>
      api.app.searchDesigns(text, labels, scope, held).catch(() =>
        searchDesigns(
          themes.map((t) => t.choice),
          text,
          labels
        )
      );
    void Promise.all(words.split(' ').map(search)).then(
      (results) => {
        if (current) setAnswer({ request, matches: results.map(galleryMatches) });
      },
      // No shorter search is offered when one can't be checked: the empty gallery still says so honestly.
      () => {
        if (current) setAnswer({ request, matches: [] });
      }
    );
    return () => {
      current = false;
    };
  }, [request]);
  return request && answer?.request === request ? answer.matches : null;
}

/** The ways on an empty search offers (#6927): browsing a kind of site with the search set aside, and taking it up again. */
export interface GalleryRecovery {
  /** The shorter searches are still being worked out, so it isn't known yet whether one helps. */
  checking: boolean;
  /** The search set aside to browse a kind of site, as typed. */
  aside: string | null;
  browse: (kind: SiteType) => void;
  /** Back to the search set aside, and the kind of site chosen with it. */
  restore: () => void;
}

export function useDesignGallery({ first, last, refused, design, opened }: DesignGalleryOptions = {}) {
  // Development fixtures are offered only when the app is not packaged; until that is known, none is.
  const [dev, setDev] = useState(false);
  useEffect(() => {
    let current = true;
    void api.app.info().then(
      (i) => current && setDev(i.dev),
      () => undefined
    );
    return () => {
      current = false;
    };
  }, []);
  // The themes a project can be made from: the installed ones, and those the catalogue offers while it can be reached.
  // A check under way leaves the designs on show and updates them in place as it answers (#5137).
  const { themes: offered, view, checking, retry, revoked, held } = useProjectThemes();
  // What the catalogue says of its designs (#5149): its featured order, its themes' order, and when each appeared.
  const discovery = useMemo(() => designDiscovery(view), [view]);
  const packs = useStore((s) => s.packs);
  // A fresh install has no theme (#5060): the gallery offers a theme file beside the catalogue's designs.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- read again whenever the catalogue of packs changes
  const noneInstalled = useMemo(() => !listThemes().some((t) => !t.devOnly), [packs]);
  // Browsing a saved catalog while disconnected doesn't change the filter the author had online, or vice versa.
  const [onlyInstalled, setOnlyInstalled] = useState(false);
  const [onlyInstalledOffline, setOnlyInstalledOffline] = useState(true);
  const canFilter = !noneInstalled && offered?.choices.some((c) => c.kind === 'available');
  const local = !!canFilter && (view?.unreachable ? onlyInstalledOffline : onlyInstalled);
  const allThemes = useMemo(() => {
    if (!offered) return [];
    const all = designThemes(offered.choices, { last, refused, preferInstalled: local });
    const chosen = first === undefined ? undefined : all.find((t) => t.id === first);
    return chosen ? [chosen, ...all.filter((t) => t !== chosen)] : all;
  }, [offered, first, last, refused, local]);
  // Keep an open preview in place if its theme is filtered out while the person is looking at it.
  const themes = useMemo(() => (local ? allThemes.filter((t) => !t.download) : allThemes), [allThemes, local]);
  const designs = useMemo(() => galleryDesigns(themes), [themes]);
  // Every design the gallery offers, before On this computer narrows them. That toggle is one of the filters: like a
  // kind of site or a theme it never takes the other controls or their choices away (#6388). Which controls there are,
  // the kinds and themes they offer, and what a choice keeps are judged by these, so turning it on leaves every control
  // where it was, under the pointer, and a theme chosen that has no design installed stays chosen and finds none.
  const offeredDesigns = useMemo(() => (local ? galleryDesigns(allThemes) : designs), [local, allThemes, designs]);
  // The kinds of site that narrow the designs: the gallery's filters.
  const types = useMemo(() => galleryFilterTypes(offeredDesigns), [offeredDesigns]);
  const filterThemes = useMemo(() => galleryThemes(offeredDesigns), [offeredDesigns]);
  // How the designs are laid out, and which controls have something to narrow (#5146).
  const controls = useMemo(() => galleryControls(offeredDesigns), [offeredDesigns]);
  const [typed, setTyped] = useState('');
  const [chosenType, setType] = useState<SiteType | null>(null);
  // A search that found nothing, set aside to browse a kind of site instead (#6927): kept until another is typed.
  const [aside, setAside] = useState<{ query: string; type: SiteType | null } | null>(null);
  const setQuery = useCallback((next: string) => {
    setAside(null);
    setTyped(next);
  }, []);
  const [chosenTheme, setTheme] = useState<string | null>(null);
  // A control the gallery doesn't show narrows nothing, and a kind of site or a theme no design has any more (the
  // catalogue went out of reach) shows them all again. Once no check is under way, a control or a choice that went
  // takes what was chosen along, so a theme or a search picked before never comes back unasked when the designs do;
  // while a check runs, what it answers may bring them back, and they are kept for it.
  // A kind browsed from an empty search (#6927) narrows whatever the filters offer: a gallery of a few designs shows
  // none, and a kind every design has is left out of them.
  const browsed = !!aside && chosenType !== null && gallerySiteTypes(offeredDesigns).includes(chosenType);
  const typeGone = !browsed && (!controls.types || (chosenType !== null && !types.includes(chosenType)));
  const themeGone = !controls.themes || (chosenTheme !== null && !filterThemes.some((t) => t.id === chosenTheme));
  useEffect(() => {
    if (checking) return;
    // Not setQuery: a search set aside is kept for when the designs are back.
    if (!controls.search) setTyped('');
    if (typeGone) setType(null);
    if (themeGone) setTheme(null);
  }, [checking, controls.search, typeGone, themeGone, chosenType]);
  const query = controls.search ? typed : '';
  const type = browsed || (controls.types && chosenType && types.includes(chosenType)) ? chosenType : null;
  const theme = controls.themes && chosenTheme && filterThemes.some((t) => t.id === chosenTheme) ? chosenTheme : null;
  const scope = local ? 'installed' : offered?.canDownload ? 'all' : 'saved';
  const { t } = useI18n('welcome');
  const labels = useMemo(() => SITE_TYPES.map((id) => typeSearchLabel(t, id)), [t]);
  const { matches, searching } = useDesignSearch(themes, query, scope, labels, held);
  const found = useMemo(() => filterGallery(designs, { type, theme, matches }), [designs, type, theme, matches]);
  // A search of several words that finds nothing, with the filters chosen, offers the shorter ones that do (#6818).
  const terms = useMemo(() => searchTerms(query), [query]);
  const emptySearch = !!matches && !searching && found.length === 0 && terms.length > 1 && terms.length <= SHORTER_SEARCH_TERMS;
  const wordMatches = useWordSearches(emptySearch ? terms.map((term) => term.word).join(' ') : null, themes, scope, labels, held);
  const shorter = useMemo(
    () => (emptySearch && wordMatches ? shorterSearches(designs, { type, theme }, terms, wordMatches) : []),
    [emptySearch, wordMatches, designs, type, theme, terms]
  );
  const recovery: GalleryRecovery = {
    checking: emptySearch && !wordMatches,
    aside: aside?.query ?? null,
    browse: (kind) => {
      setAside({ query: typed, type: chosenType });
      setTyped('');
      setType(kind);
    },
    restore: () => {
      if (!aside) return;
      setQuery(aside.query);
      setType(aside.type);
    }
  };
  const { t: settingsText } = useI18n('settings');
  const notice = useMemo(() => {
    const notice = offered?.notice;
    if (local && notice?.kind === 'saved') return { ...notice, message: settingsText('downloads.localHint') };
    return notice ?? null;
  }, [offered, local, settingsText]);

  // The starting point opened or chosen: kept by its theme and ID, so it follows the theme as the themes are loaded
  // again (one the catalogue offered, installed meanwhile, is the same design).
  const [picked, setPickedAs] = useState<DesignPick | null>(
    design
      ? { themeId: design.themeId, starter: design.starter }
      : opened
        ? {
            themeId: opened.themeId,
            starter: opened.starter,
            ...(opened.release !== undefined ? { release: opened.release } : {}),
            ...(opened.digest !== undefined ? { digest: opened.digest } : {})
          }
        : null
  );
  // Picked, a design keeps the release it was shown from: one installed meanwhile at that release is the same design,
  // but another release in its place (an update taken back once the catalogue can't be reached, an update installed
  // from App settings) may have other kits, styles and pages, so it is a design no longer offered, never made unseen.
  // The design opened from elsewhere at the release it names (a recommendation, #5340), until another is picked: that
  // release exactly, whichever the gallery shows of its theme. A pick in the gallery is of the release the gallery shows.
  const [pinned, setPinned] = useState(!design && opened?.release !== undefined);
  const setPicked = (pick: DesignPick | null) => {
    const shown = pick && pick.release === undefined ? themes.find((t) => t.id === pick.themeId) : undefined;
    const installed = shown?.choice.kind === 'installed' ? shown.choice.theme : null;
    // Reconnecting can bring back an update while naming a site. Keep the local release the person picked.
    setPinned(!!installed && (local || !offered?.canDownload));
    setPickedAs(
      pick && shown ? { ...pick, release: designRelease(shown), ...(installed?.digest ? { digest: installed.digest } : {}) } : pick
    );
  };
  // A design chosen before the dialog opened (#5141), until the gallery is shown: made from the release that was shown.
  const [arrival, setArrival] = useState<ChosenDesign | null>(design ?? null);
  const starterOk = (t: DesignTheme | null, starter: StarterId) =>
    !!t && (starter === 'blank' ? t.blank : starter === 'showcase' ? t.showcase && dev : t.kits.some((k) => k.id === starter));
  const shownDesign = useMemo(
    () => (arrival && offered ? chosenDesignTheme(offered.choices, arrival, refused, revoked) : null),
    [arrival, offered, refused, revoked]
  );
  // Whether it can't be told yet if that design is still offered: until the themes are read; for one to download that
  // the catalogue as last verified doesn't offer, kit and all, until its check answers. One a saved copy offers is
  // shown at once, its download held until a check finds the catalogue (#5137). Whether the engine can make an
  // installed theme's starting point is found out as it is made, never while browsing (#5142).
  const unsure =
    !!arrival &&
    (!offered ||
      (!offered.choices.some((c) => c.kind === 'installed' && c.theme.id === arrival.themeId) &&
        !starterOk(shownDesign, arrival.starter) &&
        checking));
  const arrived = unsure ? null : shownDesign;
  // The design opened at its release is that release (and, when it names one, that very copy) while it is still
  // installed or offered, also when the gallery shows another of its theme (a recommendation of the release installed,
  // which the catalogue offers a newer one of).
  const pinnedTheme = useMemo(
    () => (pinned && picked && offered ? chosenDesignTheme(offered.choices, picked, refused, revoked) : null),
    [pinned, picked, offered, refused, revoked]
  );
  const pickedNow = arrival ? arrived : pinned ? pinnedTheme : picked ? pickedDesignTheme(allThemes, picked) : null;
  const pickedTheme = picked && starterOk(pickedNow, picked.starter) ? pickedNow : null;
  // Whether it can't be told yet if the design opened at its release is still offered: until the themes are read, and
  // while a check that may bring it back is under way.
  const openedUnsure = pinned && !pickedTheme && (!offered || checking);
  // The design's style variation; the kit's own until one is chosen.
  const [variation, setVariation] = useState(design?.variation ?? opened?.variation ?? '');
  const chosenVariation = pickedTheme?.variations.some((v) => v.id === variation) ? variation : '';
  const pickedKit = picked && pickedTheme ? (pickedTheme.kits.find((k) => k.id === picked.starter) ?? null) : null;
  /**
   * Opens a starting point in the style its card pictures it in, its own: a style chosen for the design looked at
   * before is that design's, not carried to the next one opened (moving between a theme's designs inside the preview
   * keeps it, setPicked).
   */
  const choose = (themeId: string, starter: StarterId) => {
    setVariation('');
    setPicked({ themeId, starter });
  };
  /**
   * Another starting point of the design on show, from its preview (another of its theme's designs under Design
   * details): the same theme at the same release and digest, pinned as it was, since the designs offered there are that
   * release's. Going back to the gallery or choosing another theme lets that release go.
   */
  const pickStarter = (starter: StarterId) => setPickedAs((was) => (was ? { ...was, starter } : was));
  /**
   * Opens a design given from elsewhere while the gallery is already up (a recommendation's Preview beside it), exactly
   * as `opened` opens one as the gallery mounts: in its style, and at its release and digest when it names them, so the
   * design described is the one shown and later made, whichever release the gallery offers of its theme.
   */
  const open = (given: ChosenDesign) => {
    setVariation(given.variation ?? '');
    setPinned(given.release !== undefined);
    setPickedAs({
      themeId: given.themeId,
      starter: given.starter,
      ...(given.release !== undefined ? { release: given.release } : {}),
      ...(given.digest !== undefined ? { digest: given.digest } : {})
    });
  };

  // What a design saved earlier can be opened as (#6987), from every theme on offer whatever the filters and search leave.
  const savedNow = useCallback(
    (saved: SavedDesign) =>
      savedDesignNow(saved, {
        choices: offered?.choices ?? null,
        catalogue: view?.state === 'fresh' || view?.state === 'stale' ? view.themes : null,
        fresh: view?.state === 'fresh',
        checking,
        refused,
        revoked
      }),
    [offered, view, refused, revoked, checking]
  );

  // The starting points that are no design: a blank site, and in development the showcase of an installed theme. Each
  // is made from the theme the designs are narrowed to while it can be; where it can't, its button names the other.
  const blankFrom = blankTheme(themes, last, offered?.canDownload, theme);
  const showcaseFrom = dev ? showcaseTheme(themes, theme) : null;
  // Compared with the choice as made, so it is named too while a check holds that theme out of the gallery.
  const insteadOfChosen = (from: DesignTheme | null) => (chosenTheme && from && from.id !== chosenTheme ? from.name : undefined);

  const [installing, setInstalling] = useState(false);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  const installFromFile = async () => {
    setInstalling(true);
    try {
      const r = await api.app.installTheme();
      if (!r.ok && !('canceled' in r && r.canceled)) toast(r.message, 'error');
    } catch (e) {
      toast(`The theme could not be installed: ${errorText(e)}`, 'error');
    } finally {
      if (live.current) setInstalling(false);
    }
  };

  return {
    dev,
    notice,
    /** A check of the catalogue is under way. */
    checking,
    retry,
    /** A theme the catalogue offers can be downloaded now (a fresh catalogue, #5137). */
    canDownload: !!offered?.canDownload,
    /** The catalogue has been read (or found out of reach) at least once: until then only `notice` is null. */
    loaded: !!offered,
    noneInstalled,
    themes,
    designs,
    /** Every design on offer before On this computer narrows `designs`: the whole the gallery's count is part of. */
    offeredDesigns,
    /** What the catalogue says of the designs: what they are sorted and marked New by (design-order.ts, #5149). */
    discovery,
    types,
    /** The themes the designs come from: the theme filter's choices. */
    filterThemes,
    localFilter: canFilter ? { active: local, change: view?.unreachable ? setOnlyInstalledOffline : setOnlyInstalled } : undefined,
    controls,
    query,
    setQuery,
    type,
    setType,
    /** The theme the designs are narrowed to, by its ID. */
    theme,
    setTheme,
    found,
    matches,
    searching,
    /** Searches with fewer of the words typed that find designs, when all of them together find none (#6818). */
    shorter,
    recovery,
    picked,
    setPicked,
    choose,
    pickStarter,
    /** Opens a design given from elsewhere, at its own release and style (`opened`, once the gallery is up). */
    open,
    /** What a saved design can be opened as now (design-shortlist.ts): its own release, or what there is instead. */
    savedNow,
    pickedNow,
    /** A design chosen before the dialog opened is still the one on show, not one picked in the gallery. */
    arrival,
    /** From here the design is one picked in the gallery, of the release it offers. */
    endArrival: () => setArrival(null),
    /** It can't be told yet whether the design chosen before the dialog opened is still offered. */
    unsure,
    /** It can't be told yet whether the design opened at its release (`opened`) is still offered. */
    openedUnsure,
    pickedTheme,
    pickedKit,
    starterOk,
    variation,
    chosenVariation,
    setVariation,
    blankFrom,
    showcaseFrom,
    /** The theme a blank site is made from instead of the one the designs are narrowed to, by name. */
    blankWith: insteadOfChosen(blankFrom),
    /** The same, for the showcase. */
    showcaseWith: insteadOfChosen(showcaseFrom),
    installing,
    installFromFile
  };
}

export type DesignGalleryState = ReturnType<typeof useDesignGallery>;
