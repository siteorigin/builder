import { useMemo, useState, type ReactNode } from 'react';
import type { NotFoundLink, ProjectState } from '@shared/types';
import { isHomeVersion, siteDirection, siteLanguage } from '@shared/languages';
import {
  NOT_FOUND_ENGLISH,
  NOT_FOUND_LINK_LABEL_MAX,
  NOT_FOUND_LINKS_MAX,
  NOT_FOUND_PIECES,
  NOT_FOUND_ROUTE,
  notFoundCopy,
  notFoundEnglish,
  notFoundLinkLabel,
  notFoundLinks,
  notFoundSearch
} from '@shared/not-found';
import { linkableIndexes } from '@shared/archives';
import { notFoundLanguageSections, notFoundRecovery, type NotFoundRecovery } from '@generator/index';
import { isDraftPage } from '@engine/published-state';
import {
  NOT_FOUND_LIMITS,
  clipText,
  ownVisitorTextFor,
  resolveVisitorText,
  visitorTextFor,
  visitorTextLanguage,
  type NotFoundTextKey
} from '@shared/visitor-text';
import { WordingField, languageName, type Wording } from './VisitorText';
import { api, getState, setState, toast, useStore } from '../store';
import { setMode } from '../lib/actions';
import { openSiteSettings } from '../lib/site-settings';
import { changeNotFoundLinks, keyOf, type NotFoundPatch } from '../lib/not-found-links';
import { visitAddress } from './Canvas';
import { activeWorkspace, canvasCovered } from '../lib/workspace';
import { DraftInput, Field, SwitchRow, useLockedFields } from '../components/ui';

/** Where a recovery link can go: a published page, or a collection's index, with the name the picker shows and the label a new link starts with. */
interface Destination {
  key: string;
  link: NotFoundLink['link'];
  name: string;
  label: string;
  /**
   * Home, or Home in another language. The page's own Home link leads to `root`, so no new link starts there; a
   * `translated` Home is offered only once there is nowhere else, since that link leads to it under its own address.
   */
  home?: 'root' | 'translated';
}

/** The pages visitors can open, in page order, then the collection indexes the website has. */
function destinations(state: ProjectState): Destination[] {
  const pages = state.site.pageOrder
    .map((id) => (Object.hasOwn(state.pages, id) ? state.pages[id] : undefined))
    .filter((p): p is NonNullable<typeof p> => !!p && !isDraftPage(state, p))
    .map((p) => ({
      key: keyOf({ type: 'page', target: p.id }),
      link: { type: 'page' as const, target: p.id },
      name: p.title,
      label: notFoundLinkLabel(p.title) || 'Page',
      home: p.id === state.site.homePageId ? ('root' as const) : isHomeVersion(state, p.id) ? ('translated' as const) : undefined
    }));
  const indexes = linkableIndexes(state).map((c) => ({
    key: keyOf({ type: 'collection', target: c.id }),
    link: { type: 'collection' as const, target: c.id },
    name: `${c.name} index`,
    label: notFoundLinkLabel(c.name) || 'Index'
  }));
  return [...pages, ...indexes];
}

/**
 * One answer for each state and language (the site's under ''): the fields and the card ask about the same one, and
 * finding the search page reads every published page.
 */
const waysOn = new WeakMap<ProjectState, Map<string, NotFoundRecovery>>();

/** The search box and recovery links the built page shows in a language (the site's when not given), as the generator works them out. */
function recoveryOf(state: ProjectState, language?: string): NotFoundRecovery {
  let byLanguage = waysOn.get(state);
  if (!byLanguage) waysOn.set(state, (byLanguage = new Map()));
  let ways = byLanguage.get(language ?? '');
  if (!ways) byLanguage.set(language ?? '', (ways = notFoundRecovery(state, language)));
  return ways;
}

/**
 * What follows the Home link in Site settings' picture of the page ("How the page reads"): its search box, worded in the
 * language shown, then its recovery links as they read in that language. A picture only: nothing in it can be typed in
 * or followed.
 */
export function NotFoundCardWays({ state, language }: { state: ProjectState; language: string }) {
  const { search, links } = recoveryOf(state, language);
  const { words, english } = resolveVisitorText(state.site, language);
  // Built-in English on a page in another language is marked as English, as the built page marks it.
  const marked = (key: 'searchLabel' | 'searchButton') => (english.includes(key) ? NOT_FOUND_ENGLISH : {});
  return (
    <>
      {search && (
        <div className="nf-search">
          <span className="nf-search-label" {...marked('searchLabel')}>
            {words.searchLabel}
          </span>
          <div className="nf-search-row">
            <span className="nf-search-input" aria-hidden="true" />
            <span className="nf-search-button" {...marked('searchButton')}>
              {words.searchButton}
            </span>
          </div>
        </div>
      )}
      {links.length > 0 && (
        <ul className="nf-links-shown">
          {links.map((l, i) => (
            <li key={i} className="nf-link" lang={l.lang} dir={l.dir}>
              {l.label}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

/** The latest request to show the not-found page: an older one, or one the author has moved on from, opens nothing. */
let previewAsk = 0;

/**
 * The not-found page in the canvas, as visitors get it: the preview opens its own address (/404.html). Site settings
 * covers the canvas, so it gives way to the page, which the notice's Back to Not-found page (or the rail's Site settings)
 * returns from, to this section, with what was typed in it kept. Back to editing returns to the page being edited.
 */
export function previewNotFound() {
  const opening = getState().snapshot?.workspaceKey;
  // Site settings gives way to the page itself, not to the sidebar panel it was opened from (the SEO view, say, which
  // covers the canvas too), and a component being edited closes first, as opening Site styles closed it.
  if (getState().workspace === 'site') {
    const dm = getState().definitionMode;
    setState({ leftTab: 'pages', ...(dm ? { definitionMode: null, pageId: dm.returnPageId, selection: null } : {}) });
  }
  // The page is a page of the website: a layout being edited closes first, as opening a page closes it.
  if (getState().templateMode)
    setState({ templateMode: null, ...(getState().selection?.owner.kind === 'template' ? { selection: null } : {}) });
  setMode('preview');
  toast('Showing the not-found page. Its wording is in Site settings.', 'info', {
    label: 'Back to Not-found page',
    ...(opening ? { opening } : {}),
    run: () => {
      // Nothing changes where Site settings is no longer offered (a guest's role changed, say): Preview stays.
      if (openSiteSettings(null, { section: 'site-not-found', control: '#site-not-found-preview' })) setMode('edit');
    }
  });
  const ask = ++previewAsk;
  const key = getState().snapshot?.workspaceKey;
  // Leaving Preview (even to come back), choosing another page, another project, or a view over the canvas (the SEO
  // view) is a newer choice than this one.
  const stop = useStore.subscribe((s, prev) => {
    if (
      previewAsk === ask &&
      (s.mode !== 'preview' || s.pageId !== prev.pageId || s.snapshot?.workspaceKey !== key || canvasCovered(activeWorkspace(s)))
    )
      previewAsk++;
  });
  const wanted = () => previewAsk === ask;
  // Once the canvas shows the preview; one still starting opens the page once it is ready.
  requestAnimationFrame(
    () =>
      void (async () => {
        try {
          if (!wanted()) return;
          const ready = await api.project.previewRouteReady(NOT_FOUND_ROUTE, getState().snapshot?.revision ?? 0).catch(() => false);
          if (!wanted()) return;
          if (ready === false) {
            toast('The not-found page is still getting ready. Try Preview not-found page again.', 'info');
            return;
          }
          if (!visitAddress(NOT_FOUND_ROUTE, true))
            toast('The preview is starting: the not-found page opens in it once it is ready.', 'info');
        } finally {
          stop();
        }
      })()
  );
}

/** The list with row `from` moved one place up (-1) or down (1), or null when it has nowhere to go. */
function move(list: NotFoundLink[], from: number, by: -1 | 1): NotFoundLink[] | null {
  const to = from + by;
  if (from < 0 || to < 0 || to >= list.length) return null;
  const next = list.slice();
  [next[from], next[to]] = [next[to], next[from]];
  return next;
}

/**
 * The not-found page's ways on, under its wording: a way to see the page in the canvas, its search box, and up to
 * NOT_FOUND_LINKS_MAX more links after its Home link. Each change saves the whole list, as the operation takes it.
 */
export function NotFoundRecoveryFields({
  state,
  onCommit,
  onCommitAt
}: {
  state: ProjectState;
  onCommit: (patch: NotFoundPatch) => unknown;
  /** Saved only onto `revision`. With `replan`, a project that has moved on answers quietly (`ok: false`), to plan again;
   *  null when refused and said why. */
  onCommitAt: (patch: NotFoundPatch, revision: number, replan: boolean) => Promise<{ ok: boolean } | null>;
}) {
  const site = state.site;
  // Read-only (a project open to read only): the links are read, never added, moved, changed or removed.
  const locked = useLockedFields();
  const links = notFoundLinks(site);
  const searchOn = notFoundSearch(site);
  const searchRoute = recoveryOf(state).search;
  const searchPage = searchRoute ? site.pageOrder.map((id) => state.pages[id]).find((p) => p?.route === searchRoute) : undefined;
  const choices = useMemo(() => destinations(state), [state]);
  const byKey = new Map(choices.map((d) => [d.key, d]));
  const change = (i: number, shown: NotFoundLink | null, edit: (current: NotFoundLink[], at: number) => NotFoundLink[] | null) =>
    changeNotFoundLinks(i, shown, edit, onCommitAt);
  /** Move row `i` past the row shown beside it, while that row is still the one beside it: never past one not shown. */
  const swapWith = (i: number, by: -1 | 1) => (current: NotFoundLink[], j: number) => {
    const beside = links[i + by];
    return beside && current[j + by] && keyOf(current[j + by].link) === keyOf(beside.link) ? move(current, j, by) : null;
  };
  const free = choices.filter((d) => d.home !== 'root' && !links.some((l) => keyOf(l.link) === d.key));
  const unused = free.find((d) => !d.home) ?? free[0];
  // With nowhere but Home to go there is no Add link button, so the empty list says what would bring one.
  const nowhere = choices.every((d) => d.home === 'root');
  const searchHint = !searchOn
    ? undefined
    : searchRoute
      ? `Searches open ${searchPage ? `“${searchPage.title}”` : 'the search page'} (${searchRoute}).`
      : 'Left out until a published page shows Site search: add it to one, and the box appears here.';
  // Rows are known by where they go; a second row to the same place (a hand edit) is told apart by its count, and
  // changed by its place in the list.
  const seen = new Map<string, number>();
  return (
    <div className="nf-recovery">
      <SwitchRow
        id="site-not-found-search"
        checked={searchOn}
        onChange={(v) => onCommit({ notFoundSearch: v })}
        label="Search box"
        hint={searchHint}
        info="A box under the Home link that searches your site, so visitors can find a page that has moved."
      />
      <Field
        label="More links"
        hint={
          links.length
            ? undefined
            : nowhere
              ? 'Shown after the Home link. Publish another page to add one here.'
              : 'Shown after the Home link, such as your courses, services or contact page.'
        }
      >
        <ol className="nf-links" aria-label="Links on the not-found page">
          {links.map((row, i) => {
            const key = keyOf(row.link);
            const nth = (seen.get(key) ?? 0) + 1;
            seen.set(key, nth);
            const at = byKey.get(key);
            const n = i + 1;
            return (
              <li key={`${key}#${nth}`} className="nf-link-row">
                <select
                  className="select"
                  aria-label={`Link ${n}: where it goes`}
                  value={key}
                  disabled={locked}
                  onChange={(e) => {
                    const to = byKey.get(e.target.value);
                    if (!to) return;
                    void change(i, row, (current, j) => {
                      // Another row has gone there since the choice was shown: never two rows to one place.
                      if (current.some((l, k) => k !== j && keyOf(l.link) === to.key)) return null;
                      // A label that was the old place's name follows the new one; one of the author's own stays.
                      const named = at && current[j].label === at.label;
                      return current.map((l, k) => (k === j ? { label: named ? to.label : l.label, link: to.link } : l));
                    });
                  }}
                >
                  {!at && <option value={key}>No longer on the website</option>}
                  {choices.map((d) => (
                    <option key={d.key} value={d.key} disabled={d.key !== key && links.some((l) => keyOf(l.link) === d.key)}>
                      {d.name}
                    </option>
                  ))}
                </select>
                <DraftInput
                  ariaLabel={`Link ${n}: label`}
                  limit={NOT_FOUND_LINK_LABEL_MAX}
                  quietCount
                  value={row.label}
                  // The label alone, so it never waits on, or replaces, a change to the other links (an AI turn, a row moved).
                  onCommit={(v) => (notFoundLinkLabel(v) ? onCommit({ notFoundLinkText: { label: v, link: row.link } }) : false)}
                />
                <div className="nf-link-actions">
                  <button
                    type="button"
                    className="btn btn-sm"
                    aria-label={`Move link ${n} up`}
                    disabled={locked || i === 0}
                    onClick={() => void change(i, row, swapWith(i, -1))}
                  >
                    ↑
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    aria-label={`Move link ${n} down`}
                    disabled={locked || i === links.length - 1}
                    onClick={() => void change(i, row, swapWith(i, 1))}
                  >
                    ↓
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    aria-label={`Remove link ${n}, ${row.label}`}
                    disabled={locked}
                    onClick={() => void change(i, row, (current, j) => current.filter((_, k) => k !== j))}
                  >
                    Remove
                  </button>
                </div>
                {!at && (
                  <div className="field-hint">
                    {row.link.type === 'page' ? 'Its page is a draft or gone' : 'Its collection has no index page'}, so the not-found page
                    leaves it out.
                  </div>
                )}
              </li>
            );
          })}
        </ol>
        {links.length < NOT_FOUND_LINKS_MAX && unused && (
          <button
            type="button"
            id="site-not-found-add-link"
            className="btn btn-sm nf-add-link"
            disabled={locked}
            onClick={() =>
              void change(-1, null, (current) =>
                current.length < NOT_FOUND_LINKS_MAX && !current.some((l) => keyOf(l.link) === unused.key)
                  ? [...current, { label: unused.label, link: unused.link }]
                  : null
              )
            }
          >
            Add link
          </button>
        )}
      </Field>
      {/* After every field the page shows, beside the picture of it that follows. */}
      <button type="button" id="site-not-found-preview" className="btn btn-sm" onClick={previewNotFound}>
        Preview not-found page
      </button>
    </div>
  );
}

/** The not-found page's three wordings, in page order: each falls back to the built-in wording when left empty. */
const NOT_FOUND_FIELDS: Array<Wording & { key: NotFoundTextKey; copy: keyof typeof NOT_FOUND_PIECES }> = [
  { key: 'notFoundHeading', copy: 'heading', label: 'Heading', hint: 'The page’s main heading.' },
  { key: 'notFoundMessage', copy: 'message', label: 'Message', hint: 'Under the heading: what happened, and where to go.' },
  { key: 'notFoundLinkLabel', copy: 'linkLabel', label: 'Home link', hint: 'The link at the end of the page, to your home page.' }
];

/** A language as the not-found page's picker names it: "Arabic (ar)", or the code alone when it has no name. */
const pickerName = (code: string) => (languageName(code) !== code ? `${languageName(code)} (${code})` : code);

/**
 * The page visitors see at an address the site does not have: its wording in the site's language and in each language
 * section's (a translated Home's address, under which a missing address shows the page in that Home's language), each
 * the author's own or the wording used without it (shown while the field is empty, and under it once it holds text),
 * and the page as it reads with them.
 */
export function NotFoundFields({
  state,
  onCommit,
  say,
  children
}: {
  state: ProjectState;
  onCommit: (language: string, key: NotFoundTextKey, value: string) => unknown;
  /** Said in the workspace's status region. */ say: (text: string) => void;
  /** The card's other settings, read before the picture that sums them up. */
  children?: ReactNode;
}) {
  const { site } = state;
  const siteCode = siteLanguage(site);
  // The site's language first, for every address outside a section, then each section's language, once.
  const sections = notFoundLanguageSections(state);
  const choices: Array<{ language: string; under: string[]; dir: 'ltr' | 'rtl' }> = [
    { language: siteCode, under: [], dir: siteDirection(site) }
  ];
  for (const s of sections) {
    const known = choices.find((c) => visitorTextLanguage(c.language) === visitorTextLanguage(s.language));
    if (known) known.under.push(s.route);
    else choices.push({ language: s.language, under: [s.route], dir: s.dir });
  }
  const [chosen, setChosen] = useState(siteCode);
  const choice = choices.find((c) => visitorTextLanguage(c.language) === visitorTextLanguage(chosen)) ?? choices[0];
  const { language } = choice;
  const code = visitorTextLanguage(language);
  const isSite = choice === choices[0];
  // The author's wording for the language, and what each field says while it is empty: the wording for the language
  // without the author's own for it (their wording for its primary language, or the built-in wording).
  const own = ownVisitorTextFor(site, code);
  const all = site.visitorText && typeof site.visitorText === 'object' && !Array.isArray(site.visitorText) ? site.visitorText : {};
  const others = { visitorText: Object.fromEntries(Object.entries(all).filter(([k]) => visitorTextLanguage(k) !== code)) };
  const fallback = visitorTextFor(others, language);
  const fallbackEnglish: readonly string[] =
    code.split('-')[0] === 'en' ? NOT_FOUND_FIELDS.map((f) => f.key) : resolveVisitorText(others, language).english;
  const shown = notFoundCopy(site, language);
  // Marked as the website marks it: built-in English reads as English, left to right.
  const english = isSite ? notFoundEnglish(site) : notFoundEnglish(site, language, choice.dir);
  const phrase = (key: keyof typeof shown) => (english[key] ? <span {...NOT_FOUND_ENGLISH}>{shown[key]}</span> : shown[key]);
  const under = (routes: string[]) => routes.map((r) => `${r.replace(/\/$/, '')}/…`).join(', ');
  return (
    <>
      <p className="agents-intro">
        Visitors see this page, with your header and footer, at any address your site doesn’t have. Leave a field empty to use the wording
        shown.
      </p>
      {choices.length > 1 && (
        <Field
          label="Language"
          hint={`At a missing address under a translated Home (${under(sections.map((s) => s.route))}), the page reads in that Home’s language and its link leads there, once it has started in the visitor’s browser. Everywhere else it reads in ${languageName(siteCode)}.`}
        >
          <select className="select" value={language} onChange={(e) => setChosen(e.target.value)}>
            {choices.map((c, i) => (
              <option key={c.language} value={c.language}>
                {pickerName(c.language)} {i === 0 ? 'everywhere else' : `under ${under(c.under)}`}
              </option>
            ))}
          </select>
        </Field>
      )}
      {NOT_FOUND_FIELDS.map((f) => (
        <WordingField
          key={`${code}:${f.key}`}
          f={f}
          limit={NOT_FOUND_LIMITS[f.key]}
          own={own[f.key] ?? ''}
          fallback={fallback[f.key]}
          fallbackEnglish={fallbackEnglish.includes(f.key)}
          lang={language}
          dir={choice.dir}
          onCommit={(v) => {
            const text = clipText(v.trim(), NOT_FOUND_LIMITS[f.key]);
            const saved = onCommit(language, f.key, text);
            // Putting a wording back is said once it has saved: a refused save says nothing.
            if (!text && own[f.key])
              void Promise.resolve(saved).then((ok) => ok !== null && ok !== false && say(`${f.label} is back to “${fallback[f.key]}”.`));
            return saved;
          }}
        />
      ))}
      {children}
      <figure className="nf-preview" aria-label="How the page reads">
        <figcaption className="ss-group-label">How the page reads</figcaption>
        <div className="nf-page" lang={language} dir={choice.dir}>
          <div className="nf-heading">{phrase('heading')}</div>
          <p className="nf-message">{phrase('message')}</p>
          <span className="nf-link">{phrase('linkLabel')}</span>
          <NotFoundCardWays state={state} language={language} />
        </div>
      </figure>
    </>
  );
}
