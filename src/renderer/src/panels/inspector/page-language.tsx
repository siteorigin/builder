import { useRef, useEffect, useState } from 'react';
import { Link as LinkIcon, CheckCheck, Languages } from 'lucide-react';
import type { PageDoc, ProjectState } from '@shared/types';
import { isDraftPage } from '@engine/published-state';
import { applyOps, setState, useStore } from '../../store';
import { isRemoteShell } from '../../lib/remote-session';
import { useMenu, type MenuItem, Field, DraftInput } from '../../components/ui';
import { selectPage } from '../../lib/actions';
import {
  siteLanguage,
  translationPeers,
  linkedGroup,
  lookAlikePages,
  linkClash,
  languageKey,
  pageLanguage,
  isLanguageCode
} from '@shared/languages';
import { translationReview } from '@shared/translation-review';
import { languageCodeFor } from '../site-details';
import { LanguageSuggestions } from '../LanguageSuggestions';
import { pageAlive } from '../../lib/page-settings';
import { LEVEL, Section } from './chrome';
import { focusName } from './reveal';
import { listOf } from '../../lib/list-of';

/** The language a page is written in, and the same page in other languages. */
export function PageLanguage({ page, state }: { page: PageDoc; state: ProjectState }) {
  const site = siteLanguage(state.site);
  const peers = translationPeers(state, page);
  const group = linkedGroup(state, page);
  const own = typeof page.language === 'string' ? page.language : '';
  const menu = useMenu();
  // Setting a page's language and linking its translations are the host's (shared/live/capabilities.ts).
  const guest = useStore(isRemoteShell);
  const linkButton = useRef<HTMLButtonElement>(null);
  // Set by Unlink (true) or by linking a page (its ID): once the rows have changed, focus moves on to the button for
  // linking another version, or, when that has gone with the last page it could link, to the page just linked.
  const refocus = useRef<string | boolean>(false);
  useEffect(() => {
    const to = refocus.current;
    if (!to) return;
    refocus.current = false;
    // With nothing left to link (the line said why in its place), the section's own field takes focus.
    const panel = '#dock-panel-inspect';
    (
      linkButton.current ??
      (typeof to === 'string' ? document.querySelector<HTMLElement>(`${panel} [data-translation="${CSS.escape(to)}"]`) : null) ??
      document.querySelector<HTMLElement>(`${panel} [aria-label="Page language"]`)
    )?.focus();
  }, [peers.length]);
  // Two sets of translations are never merged: a page with translations joins only pages without any of their own.
  // A page that can't join is offered refused, with the reason under it: it is in another set, or a language this
  // set already has would be there twice.
  const mine = new Set([page.id, ...peers.map((p) => p.id)]);
  const candidates = state.site.pageOrder
    .map((id) => state.pages[id])
    .filter((p) => p && !mine.has(p.id))
    .map((p) =>
      group && linkedGroup(state, p)
        ? { page: p, reason: 'In another set of translations', direct: null }
        : { page: p, ...clashReason(state, page, p, mine) }
    );
  // A link the project refuses changes no rows: nothing to move focus on from.
  const link = (pageId: string, to: string | null, label: string) =>
    void applyOps([{ type: 'page.update', pageId, linkTranslationTo: to }], label).then((r) => !r && (refocus.current = false));
  // Closed until wanted: its heading says what the page is written in and how many versions it has.
  const name = languageName(own || site);
  // With translations, a long language name gives way before their count does: the count says what opening it shows.
  const summary = peers.length ? (
    <span className="scope-split">
      <span className="scope-lead">{name} </span>
      <span className="scope-tail">
        with {peers.length} translation{peers.length === 1 ? '' : 's'}
      </span>
    </span>
  ) : own ? (
    name
  ) : (
    // Following the site: a long name gives way before the words that say so.
    <span className="scope-split">
      <span className="scope-lead">{name} </span>
      <span className="scope-tail">(site language)</span>
    </span>
  );
  // When nothing can be linked only because every other page is in a language this set has (a site in one language,
  // the usual case), one line says so in place of the button: a menu of refusals would say it once a row.
  const open = candidates.filter((c) => !c.reason);
  const refused = candidates.filter((c) => c.reason);
  const twins = new Set(refused.map((c) => c.direct));
  const n = refused.length;
  const others = n === 1 ? 'The other page is' : n === 2 ? 'Both other pages are' : `All ${n} other pages are`;
  const give = peers.length ? 'Give one a language none of these versions has yet' : 'Give one another language';
  const sameAll =
    open.length || !n || twins.has(null)
      ? null
      : twins.size === 1
        ? `${others} in ${languageName([...twins][0]!)} too. ${give}, then link it here.`
        : `${others} in a language one of these versions already has. ${give}, then link it here.`;
  // A page with versions of its own brings them along: said on its row, before it is chosen.
  const joins = (p: PageDoc) => {
    const theirs = translationPeers(state, p).map((t) => pageLanguageName(state, t));
    return theirs.length ? `, with its ${listOf(theirs)} version${theirs.length === 1 ? '' : 's'}` : '';
  };
  // Two rows that read alike (same title, same language) each add the page's address, so the one meant can be told.
  const alike = lookAlikePages(
    state,
    candidates.map((c) => c.page)
  );
  const at = (p: PageDoc) => (alike.has(p.id) ? ` at ${p.route}` : '');
  // The pages that can be linked first, each with its language; then those that can't, each saying why.
  const items = (): MenuItem[] => {
    return [
      ...(open.length ? [] : [{ info: true, label: 'No page can be linked yet. Each one says why.' }]),
      ...open.map(({ page: p }) => ({
        id: p.id,
        label: p.title,
        description: `${isDraftPage(state, p) ? `Draft in ${pageLanguageName(state, p)}` : pageLanguageName(state, p)}${at(p)}${joins(p)}`,
        onSelect: () => ((refocus.current = p.id), link(page.id, p.id, 'Link translation'))
      })),
      ...(open.length && refused.length ? [{ heading: 'Can’t be linked' }] : []),
      ...refused.map(({ page: p, reason }) => ({
        id: p.id,
        label: p.title,
        // The address leads, so it is read as the candidate's own, never as this page's.
        description: alike.has(p.id) ? `At ${p.route}. ${reason!}` : reason!,
        disabled: true
      }))
    ];
  };
  return (
    <Section title="Language" id="page-language" level={LEVEL} defaultOpen={false} scope={summary}>
      <PageLanguageField page={page} state={state} />
      {/* One line under the field: why there is no Link button when there isn't one, else what linking does. */}
      <Field
        label="Translations"
        hint={
          !candidates.length
            ? peers.length
              ? 'Every other page is already linked'
              : 'No other pages yet'
            : sameAll
              ? peers.length
                ? 'No more translations to link'
                : 'No page in another language yet'
              : undefined
        }
        info={`The same page in another language, so search engines show each visitor theirs. ${!candidates.length && !peers.length ? 'Add a translation to copy this page into another language, linked here.' : (sameAll ?? 'To let visitors switch, link to the other version from the page.')}`}
      >
        {peers.length > 0 && (
          <ul className="insp-translations" aria-label="Translations of this page">
            {peers.map((p) => (
              <li key={p.id}>
                <button
                  className="insp-translation"
                  data-translation={p.id}
                  onClick={() => {
                    selectPage(p.id);
                    focusName();
                  }}
                  aria-label={`Open ${p.title}, ${pageLanguageName(state, p)}${isDraftPage(state, p) ? ', draft' : ''}`}
                >
                  <span className="insp-translation-title">{p.title}</span>
                  <span className="insp-translation-meta">
                    {pageLanguageName(state, p)}
                    {isDraftPage(state, p) && <span className="badge">Draft</span>}
                  </span>
                </button>
                <button
                  className="btn btn-sm btn-ghost"
                  onClick={() => {
                    refocus.current = true;
                    link(p.id, null, 'Unlink translation');
                  }}
                  aria-label={`Unlink ${p.title}`}
                >
                  Unlink
                </button>
              </li>
            ))}
          </ul>
        )}
        {(!guest || (candidates.length > 0 && !sameAll)) && (
          <div className="insp-translation-actions">
            {/* A copy of this page in another language, linked here, in one step (#4164). */}
            {!guest && (
              <button
                className="btn btn-sm"
                data-add-translation
                onClick={() => setState({ modal: { kind: 'add-translation', pageId: page.id } })}
              >
                <Languages aria-hidden="true" /> Add translation
              </button>
            )}
            {candidates.length > 0 && !sameAll ? (
              <button
                ref={linkButton}
                className="btn btn-sm"
                data-link-translation
                {...menu.triggerProps()}
                onClick={(e) => menu.openAt(e.currentTarget, items, 'Link a translation')}
              >
                <LinkIcon aria-hidden="true" /> Link a translation
              </button>
            ) : null}
          </div>
        )}
        {menu.node}
      </Field>
    </Section>
  );
}

/**
 * Why `other` can't join `page`'s translations, or no reason: a language would be there twice. Named from where the author
 * stands: "English, like this page", or, when the clash is with a page `other` is already linked to, "Its English
 * version, Home, would clash with About".
 */
function clashReason(
  state: ProjectState,
  page: PageDoc,
  other: PageDoc,
  mine: Set<string>
): { reason: string | null; direct: string | null } {
  const clash = linkClash(state, page, other);
  if (!clash) return { reason: null, direct: null };
  const lang = languageName(clash.language);
  const ours = mine.has(clash.a.id) ? clash.a : clash.b;
  const theirs = ours === clash.a ? clash.b : clash.a;
  const here = ours.id === page.id ? 'this page' : ours.title;
  // `direct`: the page itself is in a language this set has, the one refusal a single line can speak for.
  if (theirs.id === other.id) return { reason: `${lang}, like ${here}`, direct: languageKey(clash.language) };
  if (!mine.has(theirs.id)) return { reason: `Its ${lang} version, ${theirs.title}, would clash with ${here}`, direct: null };
  return { reason: `${lang} twice already: ${clash.a.title} and ${clash.b.title}`, direct: null };
}

/**
 * The versions in other languages that changed since this page was last brought up to date (#2127): each one opens,
 * and the page is marked up to date once it has been checked against them. Shown only while there is something to
 * review, and in Content mode too, where the Language section is not: keeping words in step is content work.
 */
export function TranslationReview({ page, state }: { page: PageDoc; state: ProjectState }) {
  const revision = useStore((s) => s.snapshot?.revision);
  const entries = translationReview(state, page);
  if (!entries.length) return null;
  const pending = entries.filter((e) => e.state === 'pending').map((e) => e.page.title);
  const names = listOf;
  return (
    <Section title="Translation review" id="page-translation-review" level={LEVEL} scope={pending.length ? 'Needs review' : 'Edited since'}>
      <p className="muted insp-note">
        {pending.length
          ? `${names(pending)} changed since this version was last updated. Check that this page still says the same, then mark it up to date.`
          : `This page has been edited since ${names(entries.map((e) => e.page.title))} changed. Mark it up to date once it says the same.`}
      </p>
      <ul className="insp-translations" aria-label="Versions changed since this page was updated">
        {entries.map(({ page: p, state: at }) => (
          <li key={p.id}>
            <button
              className="insp-translation"
              data-translation-review={p.id}
              data-review-state={at}
              onClick={() => {
                selectPage(p.id);
                focusName();
              }}
              aria-label={`Open ${p.title}, ${pageLanguageName(state, p)}, ${at === 'pending' ? 'changed since this page was updated' : 'this page edited since'}`}
            >
              <span className="insp-translation-title">{p.title}</span>
              <span className="insp-translation-meta">
                {pageLanguageName(state, p)}
                <span className={at === 'pending' ? 'badge amber' : 'badge'}>{at === 'pending' ? 'Changed' : 'Edited since'}</span>
              </span>
            </button>
          </li>
        ))}
      </ul>
      <button
        id="page-translation-up-to-date"
        className="btn btn-sm insp-inline-btn"
        onClick={() =>
          void applyOps(
            [{ type: 'page.update', pageId: page.id, translationUpToDate: true }],
            `Mark ${page.title} up to date`,
            undefined,
            revision
          )
        }
      >
        <CheckCheck aria-hidden="true" /> Mark up to date
      </button>
    </Section>
  );
}

/** A page's language by name ("French"), its own or the site's. */
const pageLanguageName = (state: ProjectState, p: PageDoc) => languageName(pageLanguage(state.site, p));

/** The longest language code a page can save, as the site's. */
const PAGE_LANGUAGE_MAX = 20;

/**
 * The page's own language, typed as a language's name ("French") or a code ("fr-CA") and saved as the code, as the
 * site's Language field takes it. Empty uses the site language, named in the hint.
 */
function PageLanguageField({ page, state }: { page: PageDoc; state: ProjectState }) {
  const site = siteLanguage(state.site);
  const peers = translationPeers(state, page);
  const own = typeof page.language === 'string' ? page.language : '';
  const [error, setError] = useState<string | null>(null);
  const shown = languageName(own || site);
  return (
    <Field
      label="Page language"
      error={error}
      hint={
        own ? (
          <>
            <strong className="insp-lang-name">{shown}</strong> for this page. Clear the field to use the site language.
          </>
        ) : undefined
      }
    >
      <DraftInput
        value={own}
        placeholder={languageName(site)}
        list={`${page.id}-language-suggestions`}
        keep={`page:${page.id}:language`}
        keepWhile={pageAlive(page.id)}
        check={(v) => {
          const code = languageCodeFor(v) ?? v.trim();
          if (code && !isLanguageCode(code)) return { message: 'Type a language, such as French, or a code, such as fr-CA.' };
          if (code.length > PAGE_LANGUAGE_MAX) return { message: `A language code can be at most ${PAGE_LANGUAGE_MAX} characters.` };
          // A language one of its translations already has (or, cleared, the site's) would be there twice.
          const twin = peers.find((p) => languageKey(pageLanguage(state.site, p)) === languageKey(code || site));
          return twin
            ? {
                message: `${twin.title} is already the ${languageName(code || site)} version. Give it another language first, or unlink it.`
              }
            : null;
        }}
        onProblem={(p) => setError(p?.message ?? null)}
        onCommit={(v) =>
          void applyOps(
            [{ type: 'page.update', pageId: page.id, language: languageCodeFor(v) ?? v.trim() }],
            `Change page language (${page.title})`
          )
        }
        ariaLabel="Page language"
      />
      <LanguageSuggestions id={`${page.id}-language-suggestions`} />
    </Field>
  );
}

/** A language code by name ("fr" → "French"), or the code itself when it isn't one the system knows. */
function languageName(code: string): string {
  try {
    const name = new Intl.DisplayNames(['en'], { type: 'language' }).of(code);
    return name && name !== code ? name : code;
  } catch {
    return code;
  }
}
