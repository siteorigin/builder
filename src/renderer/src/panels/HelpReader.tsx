/**
 * Studio Help (#5809): the topics the installed app came with, and one article at a time, opened at a section when a
 * reference names one. It lists and reads through `api.help`, which needs no project, network, theme or AI, so opening
 * it, reading and going back start nothing.
 *
 * Above the topics is a search of them (#5811): only typing starts one, a moment after the last key and never while an
 * input method is composing, and a search that a newer one, a cleared field, a followed result or closing has made
 * obsolete is given up and its answer, however late, is dropped. A result opens like any link, and Back returns to the
 * query and its results as they were, with no search asked for again.
 *
 * What is shown changes only once the next page has been read, so following a link never flashes an empty dialog, and a
 * reading that a later one has overtaken is dropped. Each page carries the ones behind it as they were read, so Back
 * returns at once to the place and the link it was left from.
 */
import { useCallback, useContext, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { ArrowLeft, CircleHelp, Search, X } from 'lucide-react';
import { parseHelpRef } from '@shared/help-docs/ref';
import {
  HELP_QUERY_MAX,
  HELP_SEARCH_LIMIT,
  type HelpSearchHit,
  type HelpSectionRead,
  type HelpSectionSummary
} from '@shared/help-docs/types';
import { editorDirection, type EditorLocale } from '@shared/i18n/locales';
import { DialogHandoff, Modal, Spinner, dialogOpener, watchDialogs } from '../components/ui';
import { quietFocus, Tooltip } from '../components/Tooltip';
import { DestinationAction } from '../components/DestinationAction';
import { offeredDestination, type DestinationContext, type HelpHere } from '../lib/help-destinations';
import { useI18n } from '../lib/i18n';
import { isImeComposing } from '../lib/ime';
import { api, getState, setState, withdrawConfirm } from '../store';
import { HELP_LINK_QUESTION, HelpLink, HelpMarkdown, type OpenHelp } from './HelpMarkdown';

/** A page left for another: what it was and showed, how far it was scrolled and which of its links was followed. */
interface Left {
  ref: string | null;
  top: number;
  /** Where the link goes, and which of the links there it is: a translation may put its links in another order. */
  link: { to: string; nth: number };
  content: Content;
  locale: EditorLocale;
  /** Left from the topics with something typed: what, and what its search had found. */
  search?: { query: string; found: Found | null };
}

/** A page asked for: the topics (`ref` null) or an article. A new object each time, so the same one can be asked for again. */
interface Page {
  ref: string | null;
  /** The pages behind it, the last one first to go back to. */
  behind: readonly Left[];
  /** Gone back to: where it was left. */
  at?: Left;
}

type Content =
  | { kind: 'topics'; topics: HelpSectionSummary[][] }
  | { kind: 'article'; sections: HelpSectionRead[] }
  | { kind: 'missing' }
  | { kind: 'unavailable' };

/** What is on screen: the content read for `page`, in `locale`. */
type Shown = Content & { page: Page; locale: EditorLocale };

/** A search's answer, for `text` (trimmed) in `locale`: its results, or why it has none. */
interface Found {
  text: string;
  locale: EditorLocale;
  result: { kind: 'hits'; hits: HelpSearchHit[] } | { kind: 'busy' | 'failed' };
}

/** How long typing has to pause before it is searched for. */
export const HELP_SEARCH_DELAY_MS = 200;

/** A search on its way: its pause, then its request. */
interface Attempt {
  timer?: ReturnType<typeof setTimeout>;
  requestId?: string;
}

/** Each search's ID, new for this page, which no other caller sharing the window's line of searches will use. */
const PAGE_KEY = Math.random().toString(36).slice(2, 10);
let searches = 0;

/** Each section once, best first, no more than a search may return. */
const distinct = (hits: readonly HelpSearchHit[]) =>
  hits.filter((hit, i) => hits.findIndex((h) => h.ref === hit.ref) === i).slice(0, HELP_SEARCH_LIMIT);

async function read(ref: string | null, locale: EditorLocale): Promise<Content> {
  const list = await api.help.list(locale);
  if (list.status !== 'ok' || !list.sections.length) return { kind: 'unavailable' };
  if (ref === null) {
    const topics = new Map<string, HelpSectionSummary[]>();
    for (const s of list.sections) topics.set(s.article, [...(topics.get(s.article) ?? []), s]);
    return { kind: 'topics', topics: [...topics.values()] };
  }
  const wanted = parseHelpRef(ref);
  const own = list.sections.filter((s) => s.article === wanted?.article);
  if (!own.length || (wanted?.section && !own.some((s) => s.ref === ref))) return { kind: 'missing' };
  const sections: HelpSectionRead[] = [];
  const answers = await Promise.all(own.map((s) => api.help.read(s.ref, locale)));
  for (const [i, answer] of answers.entries()) {
    if (answer.status !== 'ok') return { kind: answer.status };
    // Where a section can take the person is taken only from the section asked for (#5812).
    sections.push(answer.section.ref === own[i].ref ? answer.section : { ...answer.section, destinations: [] });
  }
  return { kind: 'article', sections };
}

/** The language some of Help's words are in, said when it isn't the editor's: they are in English until translated. */
const wordsIn = (locale: EditorLocale, editor: EditorLocale) => (locale === editor ? {} : { lang: locale, dir: editorDirection(locale) });

/** The language an article's title is in: the editor's when any of the article is translated. */
const titleLocale = (sections: readonly HelpSectionSummary[], editor: EditorLocale): EditorLocale =>
  sections.some((s) => s.locale === editor) ? editor : sections[0].locale;

/** The reader's links, all of them or those that go `to` one place, in order. */
const linksTo = (root: HTMLElement, to?: string) =>
  [...root.querySelectorAll<HTMLElement>('[data-help-link]')].filter((a) => to === undefined || a.dataset.helpLink === to);

/** Says that words on the page are in English, when the editor isn't. */
function untranslated(shown: Shown | null): 'english.all' | 'english.some' | null {
  if (shown?.kind !== 'article') return null;
  const english = shown.sections.filter((s) => s.locale !== shown.locale).length;
  return !english ? null : english === shown.sections.length ? 'english.all' : 'english.some';
}

const close = () => setState({ modal: null });

/**
 * `start`: the reference to open at; the topics when left out. `here`: where Help is open, which says where its sections
 * can take the person (#5812); none without it.
 */
export function HelpReader({ start, here }: { start?: string; here?: HelpHere }) {
  const { t, locale } = useI18n('help');
  // What opened Help, which a place a section takes the person to gives focus back to (#5812), and Help's own dialog,
  // which that place takes the place of only while it is still the one open.
  const handed = useContext(DialogHandoff);
  const [opener] = useState(() => handed ?? dialogOpener());
  const [own] = useState(() => getState().modal);
  const [page, setPage] = useState<Page>(() => ({ ref: start ?? null, behind: [] }));
  const [shown, setShown] = useState<Shown | null>(null);
  const body = useRef<HTMLDivElement>(null);
  const landed = useRef<Page | null>(null);
  /** What is typed in the search field, and the last answer to a search of it: null with nothing found yet. */
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<Found | null>(null);
  /** A search is waiting for typing to pause, or for its answer. */
  const [searching, setSearching] = useState(false);
  const attempt = useRef<Attempt | null>(null);
  const composing = useRef(false);
  const pageRef = useRef(page);
  pageRef.current = page;
  const refocus = useRef(false);
  /** The language what is typed was last looked for in. */
  const searchedIn = useRef(locale);

  /** Gives up the search on its way, if there is one: its answer, whenever it comes, changes nothing. */
  const stopSearch = useCallback(() => {
    const now = attempt.current;
    attempt.current = null;
    setSearching(false);
    if (!now) return;
    clearTimeout(now.timer);
    if (now.requestId) api.help.cancelSearch(now.requestId).catch(() => undefined);
  }, []);

  /**
   * Searches for `text` in `language` once `delay` has passed with nothing newer asked; blank, it shows the topics.
   * Only the topics are searched: typed into while the reader is on its way to an article, nothing is asked. A new
   * answer starts the list from its best result, unless it `refresh`es one already shown in another language.
   */
  const search = useCallback(
    (text: string, language: EditorLocale, delay = HELP_SEARCH_DELAY_MS, refresh = false) => {
      stopSearch();
      const words = text.trim();
      if (!words) return setFound(null);
      const from = pageRef.current;
      if (from.ref !== null) return;
      const mine: Attempt = {};
      attempt.current = mine;
      setSearching(true);
      const settle = (result: Found['result']) => {
        if (attempt.current !== mine || pageRef.current !== from) return;
        attempt.current = null;
        setSearching(false);
        // A result with focus that the language's answer no longer has gives focus back to the field.
        const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        const focusedRef = active?.closest('.help-results') ? active.dataset.helpLink : undefined;
        refocus.current = !!focusedRef && !(result.kind === 'hits' && result.hits.some((h) => h.ref === focusedRef));
        setFound({ text: words, locale: language, result });
        const scroller = body.current?.closest<HTMLElement>('.modal-body');
        if (scroller && !refresh) scroller.scrollTop = 0;
      };
      mine.timer = setTimeout(() => {
        if (attempt.current !== mine) return;
        const requestId = `help-search-${PAGE_KEY}-${++searches}`;
        mine.requestId = requestId;
        api.help.search({ requestId, text: words, locale: language, limit: HELP_SEARCH_LIMIT }).then(
          (answer) =>
            settle(
              answer.status === 'ok'
                ? { kind: 'hits', hits: distinct(answer.hits) }
                : // Not given up here, so given up by Help itself (another page, quitting): asking again may work.
                  { kind: answer.status === 'unavailable' ? 'failed' : 'busy' }
            ),
          () => settle({ kind: 'failed' })
        );
      }, delay);
    },
    [stopSearch]
  );
  // Closed (or closed for a project that has arrived), nothing it asked for is wanted any more.
  useEffect(() => stopSearch, [stopSearch]);
  useLayoutEffect(() => {
    if (!refocus.current) return;
    refocus.current = false;
    // Only when focus went with the result: moved on since, to another result or Close say, it stays where it was taken.
    const active = document.activeElement;
    if (active && active !== document.body) return;
    body.current?.querySelector<HTMLElement>('.help-search input')?.focus();
  }, [found]);

  // A page of its own: the topics come back with what was typed there and what it found, shown as it was so Back lands
  // on the result it left by; an article gives up any search still on its way.
  const queryRef = useRef(query);
  queryRef.current = query;
  useEffect(() => {
    stopSearch();
    if (page.ref !== null) return;
    const saved = page.at?.search;
    // Looked for here in this language, whatever was typed before: the change of language below has nothing to add.
    searchedIn.current = locale;
    setQuery(saved?.query ?? '');
    setFound(saved?.found ?? null);
    // Found in another language meanwhile, or not at all: looked for again in this one, where the list is.
    if (saved && saved.found?.locale !== locale) search(saved.query, locale, 0, true);
    // The language is read here, not followed: a change of it searches again below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page, stopSearch, search]);
  // In another language, what is typed is looked for again in it, where the list is; while it is still being composed,
  // composing's end searches for it.
  useEffect(() => {
    if (searchedIn.current === locale) return;
    searchedIn.current = locale;
    if (!composing.current && queryRef.current.trim()) search(queryRef.current, locale, 0, true);
  }, [locale, search]);

  useEffect(() => {
    const { at } = page;
    if (at?.locale === locale) return setShown({ ...at.content, page, locale });
    let live = true;
    const show = (content: Content) => live && setShown({ ...content, page, locale });
    read(page.ref, locale).then(show, () => show({ kind: 'unavailable' }));
    return () => {
      live = false;
    };
  }, [page, locale]);

  // Each page is landed on once, as it first shows: read again in another language, it stays where the reader is.
  useLayoutEffect(() => {
    const root = body.current;
    const scroller = root?.closest<HTMLElement>('.modal-body');
    if (!root || !scroller || !shown || landed.current === shown.page) return;
    const { ref, at } = shown.page;
    const heading =
      [...root.querySelectorAll<HTMLElement>('[data-help-heading]')].find((h) => h.dataset.helpHeading === ref) ??
      root.querySelector<HTMLElement>('[data-help-heading]');
    const links = linksTo(root, at?.link.to);
    const followed = at && links[at.link.nth];
    if (at) scroller.scrollTop = at.top;
    // An article opened at its start is read from the top: its title is pinned, so it would count as in view anywhere.
    else if (heading && shown.kind === 'article' && parseHelpRef(ref ?? '')?.section) heading.scrollIntoView({ block: 'start' });
    else scroller.scrollTop = 0;
    // On the topics, focus starts in the search field, ready for typing.
    const field = shown.kind === 'topics' ? root.querySelector<HTMLElement>('.help-search input') : null;
    const target = followed || field || heading;
    if (!target) return void (landed.current = shown.page);
    // Read in another language since, the page may be longer or shorter than it was.
    if (at) target.scrollIntoView({ block: 'nearest' });
    const focus = () => {
      landed.current = shown.page;
      quietFocus(target, { preventScroll: true });
    };
    // A question about a link is open over the reader, which takes no focus until it has gone.
    if (!root.closest('[inert]')) return focus();
    const unwatch = watchDialogs(() => {
      if (root.closest('[inert]')) return;
      unwatch();
      focus();
    });
    return () => void unwatch();
  }, [shown]);

  // Closed for it (a project has arrived), it leaves no question about one of its links behind.
  useEffect(() => () => withdrawConfirm(HELP_LINK_QUESTION), []);

  const latest = useRef(shown);
  latest.current = shown;
  // The page asked for last, which may still be on its way while the one before it shows.
  const asked = useRef(page);
  asked.current = page;
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => void (mounted.current = false);
  }, []);
  // As a section's action is pressed: still this dialog, at the page it was pressed on, with no other asked for since.
  const destinationContext = useCallback((): DestinationContext => {
    const at = latest.current?.page;
    return {
      surface: here?.surface ?? 'project',
      opener,
      replacing: own,
      still: () =>
        mounted.current && own?.kind === 'help' && getState().modal === own && !!at && latest.current?.page === at && asked.current === at,
      ...(here?.openWelcomeGuide ? { openWelcomeGuide: here.openWelcomeGuide } : {})
    };
  }, [here, opener, own]);
  const typed = useRef({ query, found });
  typed.current = { query, found };
  const open = useCallback<OpenHelp>(
    (ref, from) => {
      const now = latest.current;
      const root = body.current;
      if (!now || !root) return;
      stopSearch();
      const { page: leaving, locale: readIn, ...content } = now;
      const { ref: here, behind } = leaving;
      const to = from.dataset.helpLink ?? ref;
      // From what is on screen, not from a page still on its way: pressing a link twice goes there once.
      const left: Left = {
        ref: here,
        top: root.closest('.modal-body')?.scrollTop ?? 0,
        link: { to, nth: linksTo(root, to).indexOf(from) },
        content,
        locale: readIn,
        // What the result was found for, so Back shows it again as it was, whatever was typed since.
        ...(here === null && typed.current.query.trim()
          ? { search: { query: typed.current.found?.text ?? typed.current.query, found: typed.current.found } }
          : {})
      };
      // Even to the page it is on (the start of a section scrolled away from): Back returns to the link followed.
      setPage({ ref, behind: [...behind, left] });
    },
    [stopSearch]
  );

  const behind = shown?.page.behind ?? [];
  const last = behind.at(-1);
  const language = untranslated(shown);
  // Opened straight at an article, nothing is behind it: the way on is to all the topics.
  const back = () => setPage(last ? { ref: last.ref, behind: behind.slice(0, -1), at: last } : { ref: null, behind: [] });

  return (
    <Modal
      title={t('title')}
      // In the header, where it shows whichever section the article is opened at.
      subtitle={language && t(language)}
      icon={
        shown && shown.page.ref !== null ? (
          <button type="button" className="btn btn-sm help-back" onClick={back}>
            <ArrowLeft aria-hidden="true" />
            {last ? t('back') : t('allTopics')}
          </button>
        ) : (
          <CircleHelp aria-hidden="true" />
        )
      }
      closeLabel={t('close')}
      onClose={close}
    >
      <div className="help-body" ref={body} aria-busy={shown?.page !== page}>
        {!shown ? (
          <div className="dialog-loading" role="status">
            <Spinner decorative /> {t('loading')}
          </div>
        ) : shown.kind === 'topics' ? (
          <>
            <SearchField
              query={query}
              onType={(text, done) => {
                setQuery(text);
                if (done) search(text, locale);
              }}
              onComposing={(now) => {
                composing.current = now;
                if (now) stopSearch();
              }}
              composing={composing}
            />
            {query.trim() ? (
              <Results
                query={query}
                found={found}
                searching={searching}
                topics={shown.topics}
                locale={shown.locale}
                onOpen={open}
                onRetry={() => search(query, locale, 0)}
              />
            ) : (
              <Topics topics={shown.topics} locale={shown.locale} onOpen={open} />
            )}
          </>
        ) : shown.kind === 'article' ? (
          <Article
            sections={shown.sections}
            at={shown.page.ref}
            locale={shown.locale}
            onOpen={open}
            here={here}
            context={destinationContext}
          />
        ) : shown.kind === 'missing' ? (
          <div className="help-note">
            <h3 data-help-heading="" tabIndex={-1}>
              {t('missing.title')}
            </h3>
            <p>{t('missing.text')}</p>
          </div>
        ) : (
          <div className="help-note">
            <h3 data-help-heading="" tabIndex={-1}>
              {t('unavailable.title')}
            </h3>
            <p>{t('unavailable.text')}</p>
            <button type="button" className="btn btn-sm" onClick={() => setPage({ ...shown.page })}>
              {t('retry')}
            </button>
          </div>
        )}
      </div>
    </Modal>
  );
}

/**
 * The search field. Typing is searched for once composing has finished (`done`); Escape empties it before it closes
 * Help, and Down goes on to the results.
 */
function SearchField({
  query,
  onType,
  onComposing,
  composing
}: {
  query: string;
  onType: (text: string, done: boolean) => void;
  onComposing: (now: boolean) => void;
  composing: { current: boolean };
}) {
  const { t } = useI18n('help');
  const input = useRef<HTMLInputElement>(null);
  const clear = () => {
    onComposing(false);
    onType('', true);
    input.current?.focus();
    const scroller = input.current?.closest<HTMLElement>('.modal-body');
    if (scroller) scroller.scrollTop = 0;
  };
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (isImeComposing(e) || e.altKey || e.metaKey || e.ctrlKey || e.shiftKey) return;
    if (e.key === 'Escape' && query) {
      e.preventDefault();
      clear();
    } else if (e.key === 'ArrowDown') {
      const first = e.currentTarget.closest('.help-body')?.querySelector<HTMLElement>('.help-results [data-help-link]');
      if (!first) return;
      e.preventDefault();
      first.focus({ preventScroll: true });
      first.scrollIntoView({ block: 'nearest' });
    }
  };
  return (
    <div className="help-search" role="search">
      <Search aria-hidden="true" />
      <input
        ref={input}
        className="input"
        type="search"
        dir="auto"
        value={query}
        maxLength={HELP_QUERY_MAX}
        placeholder={t('search.label')}
        aria-label={t('search.label')}
        autoComplete="off"
        spellCheck={false}
        onChange={(e) => onType(e.target.value, !composing.current && !(e.nativeEvent as InputEvent).isComposing)}
        onCompositionStart={() => onComposing(true)}
        onCompositionEnd={(e) => {
          onComposing(false);
          onType(e.currentTarget.value, true);
        }}
        onKeyDown={onKeyDown}
      />
      {query && (
        <Tooltip label={t('search.clear')}>
          <button type="button" className="icon-btn sm help-search-clear" aria-label={t('search.clear')} onClick={clear}>
            <X aria-hidden="true" />
          </button>
        </Tooltip>
      )}
    </div>
  );
}

/**
 * What a search found: each section with its article and the start of its words, or why there is nothing to show. The
 * results are links, and Up and Down move between them and back to the field.
 */
function Results({
  query,
  found,
  searching,
  topics,
  locale,
  onOpen,
  onRetry
}: {
  query: string;
  found: Found | null;
  searching: boolean;
  topics: HelpSectionSummary[][];
  locale: EditorLocale;
  onOpen: OpenHelp;
  onRetry: () => void;
}) {
  const { t } = useI18n('help');
  const id = useId();
  // What was found is shown until a newer answer replaces it, so typing on never empties the list.
  const result = found?.result;
  const hits = result?.kind === 'hits' ? result.hits : [];
  const status = searching
    ? t('search.searching')
    : !result
      ? ''
      : result.kind === 'hits'
        ? hits.length
          ? t('search.count', { count: hits.length })
          : t('search.none', { query: query.trim() })
        : t(result.kind === 'busy' ? 'search.busy' : 'search.failed');
  const move = (e: KeyboardEvent<HTMLUListElement>) => {
    if ((e.key !== 'ArrowDown' && e.key !== 'ArrowUp') || e.altKey || e.metaKey || e.ctrlKey || e.shiftKey) return;
    const links = [...e.currentTarget.querySelectorAll<HTMLElement>('[data-help-link]')];
    const at = links.indexOf(e.target as HTMLElement);
    if (at < 0) return;
    const field = e.currentTarget.closest('.help-body')?.querySelector<HTMLElement>('.help-search input');
    const next = e.key === 'ArrowDown' ? links[at + 1] : at === 0 ? field : links[at - 1];
    if (!next) return;
    e.preventDefault();
    // Clear of the search field over the top of the list (scroll-padding in HelpReader.css).
    next.focus({ preventScroll: true });
    next.scrollIntoView({ block: 'nearest' });
  };
  return (
    <>
      <div className="help-search-status">
        <p role="status" className={searching ? 'is-searching' : undefined}>
          {searching && <Spinner decorative />}
          {status}
        </p>
        {!searching && (result?.kind === 'busy' || result?.kind === 'failed') && (
          <button type="button" className="btn btn-sm" onClick={onRetry}>
            {t('retry')}
          </button>
        )}
      </div>
      {hits.length > 0 && (
        <ul className="help-results" aria-busy={searching} onKeyDown={move}>
          {hits.map((hit, i) => {
            const article = topics.find((sections) => sections[0].article === hit.article);
            const titleIn = article ? titleLocale(article, locale) : hit.locale;
            return (
              <li key={hit.ref}>
                <HelpLink
                  to={hit.ref}
                  onOpen={onOpen}
                  aria-describedby={
                    [hit.anchor !== null && `${id}-${i}-a`, hit.excerpt && `${id}-${i}-e`].filter(Boolean).join(' ') || undefined
                  }
                  {...wordsIn(hit.locale, locale)}
                >
                  {hit.anchor === null ? hit.articleTitle : hit.heading}
                </HelpLink>
                {hit.anchor !== null && (
                  <span className="help-result-article" id={`${id}-${i}-a`} {...wordsIn(titleIn, locale)}>
                    {hit.articleTitle}
                  </span>
                )}
                {hit.excerpt && (
                  <p className="help-result-excerpt" id={`${id}-${i}-e`} {...wordsIn(hit.locale, locale)}>
                    {hit.excerpt}
                  </p>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}

/**
 * Every article, and under it the sections a person can go straight to: one row each. An article's own row opens it at
 * its start, and says so beside its title, so reading a whole guide is a choice as visible as going to one answer.
 */
function Topics({ topics, locale, onOpen }: { topics: HelpSectionSummary[][]; locale: EditorLocale; onOpen: OpenHelp }) {
  const { t } = useI18n('help');
  return (
    <>
      <h3 className="sr-only" data-help-heading="" tabIndex={-1}>
        {t('topics')}
      </h3>
      <ul className="help-topics">
        {topics.map((sections) => (
          <li key={sections[0].article}>
            <HelpLink to={sections[0].article} onOpen={onOpen} {...wordsIn(titleLocale(sections, locale), locale)}>
              <span className="help-topic-title">{sections[0].articleTitle}</span>
              {/* Seen, not said: the link's name stays the article's title, which is where it goes. */}
              <span className="help-topic-cue" aria-hidden="true" {...wordsIn(locale, titleLocale(sections, locale))}>
                {t('readGuide')}
              </span>
            </HelpLink>
            <ul>
              {sections
                .filter((s) => s.anchor !== null)
                .map((s) => (
                  <li key={s.ref}>
                    <HelpLink to={s.ref} onOpen={onOpen} {...wordsIn(s.locale, locale)}>
                      {s.heading}
                    </HelpLink>
                  </li>
                ))}
            </ul>
          </li>
        ))}
      </ul>
    </>
  );
}

/**
 * A whole article, its sections in order, each heading somewhere a reference can land, and under a section the one place
 * it can take the person from `here`, when it names one (#6109: the whole guide stays what is read, landed at the answer).
 *
 * Its title stays pinned at the top of the page as it scrolls, so the guide an answer belongs to is always in view, and
 * the page keeps clear of it wherever it lands (its height, measured, is the page's scroll padding: `--help-head`). Opened
 * at a section (`at`), that section is marked as the one asked for, and it and the sections after it take at least a
 * page's height between them, so its heading reaches the top however short the rest of the guide is: two sections never
 * open on the same view. Opened at its start, the article takes only its own height.
 */
function Article({
  sections,
  at,
  locale,
  onOpen,
  here,
  context
}: {
  sections: HelpSectionRead[];
  at: string | null;
  locale: EditorLocale;
  onOpen: OpenHelp;
  here?: HelpHere;
  context: () => DestinationContext;
}) {
  const head = useRef<HTMLDivElement>(null);
  // Before the reader lands (a parent's layout effect runs after this one), again for another guide's title (the reader
  // may land on it before an observer would say), and whenever the title wraps anew.
  useLayoutEffect(() => {
    const band = head.current;
    const scroller = band?.closest<HTMLElement>('.modal-body');
    if (!band || !scroller) return;
    const measure = () => scroller.style.setProperty('--help-head', `${band.offsetHeight}px`);
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(band);
    return () => {
      watch.disconnect();
      scroller.style.removeProperty('--help-head');
    };
  }, [sections[0].article, locale]);
  const asked = sections.findIndex((s) => s.anchor !== null && s.ref === at);
  const section = (s: HelpSectionRead) => (
    <section key={s.ref} {...wordsIn(s.locale, locale)} {...(s.ref === at && s.anchor !== null ? { 'data-help-asked': '' } : {})}>
      {s.anchor !== null && (
        <h4 data-help-heading={s.ref} tabIndex={-1}>
          {s.heading}
        </h4>
      )}
      <HelpMarkdown source={s.markdown} onOpen={onOpen} />
      <SectionAction section={s} locale={locale} here={here} context={context} />
    </section>
  );
  return (
    <article className="help-article">
      <div className="help-guide-head" ref={head}>
        <div className="help-guide-bar">
          <h3 data-help-heading={sections[0].article} tabIndex={-1} {...wordsIn(titleLocale(sections, locale), locale)}>
            {sections[0].articleTitle}
          </h3>
        </div>
      </div>
      {asked < 0 ? (
        sections.map(section)
      ) : (
        <>
          {sections.slice(0, asked).map(section)}
          <div className="help-from-here">{sections.slice(asked).map(section)}</div>
        </>
      )}
    </article>
  );
}

/** The place a section can take the person from where Help is open, in the editor's language whatever the article's. */
function SectionAction({
  section,
  locale,
  here,
  context
}: {
  section: HelpSectionRead;
  locale: EditorLocale;
  here?: HelpHere;
  context: () => DestinationContext;
}) {
  const to = here ? offeredDestination(section.destinations, here.surface) : null;
  if (!here || !to) return null;
  return (
    <DestinationAction
      destination={to}
      surface={here.surface}
      context={context}
      {...(section.locale === locale ? {} : { lang: locale, dir: editorDirection(locale) })}
    />
  );
}
