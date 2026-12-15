import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { House, FileText, Eye, FileCode2, Palette, ChevronRight, Languages, ArrowLeft } from 'lucide-react';
import type { PageDoc, ProjectState } from '@shared/types';
import { showsPart } from '@shared/page-shell';
import { pageRows, pageParents, routeLeaf, pagesWithin, planRouteMove } from '@shared/page-tree';
import { validateRoute } from '@shared/routes';
import { routeProtectionApplies } from '@shared/route-protection';
import { sitePassword } from '@shared/site-visibility';
import { runsOnNode } from '@shared/deploy-target';
import { isDraftPage } from '@engine/published-state';
import { staticHtmlVerdict, staticPageModule, staticHtmlReason } from '@generator/static-pages';
import { packsGeneration } from '@catalogue/index';
import { useStore, applyOps, renamePage, setState } from '../../store';
import { contentMode } from '../../lib/content-mode';
import { pageContentLanguage } from '../../lib/content-language';
import { CONTENT_MODE_UNLOCK } from '@shared/content-mode';
import { useMenu, type MenuItem, Field, SwitchRow, DraftInput } from '../../components/ui';
import { ltrText } from '../../lib/i18n';
import { structuredSummary, StructuredDataFields } from '../../components/StructuredDataFields';
import { TEXT_LIMITS } from '@shared/text-limits';
import { setMode, openSiteStyles } from '../../lib/actions';
import { openEditorDestination } from '../../lib/open-destination';
import { searchSummary } from '../../lib/sharing';
import type { SeoSubject } from '@shared/seo';
import { useTypedSeo, subjectKey, useDocumentPreview, SeoInlineActions } from '../SeoPreview';
import { PageSearchFields } from '../PageSearchFields';
import { PageAddressField } from '../../components/PageAddressField';
import { type PageUpd, pageUpdater, pageAlive, requestDraft } from '../../lib/page-settings';
import { followsPageOrder } from '@engine/header-order';
import { Header, LEVEL, Scope, Section } from './chrome';
import { focusName } from './reveal';
import { PageLanguage, TranslationReview } from './page-language';
import { languageKey, pageDirection, pageLanguage } from '@shared/languages';
import { reviewRecords } from '@shared/translation-review';
import { languageName } from '../../lib/language-name';

/**
 * Which page this page is inside, chosen from a list: the page moves into that page's folder, keeping the last part
 * of its address ("/kitchens/" inside Lookbook becomes "/lookbook/kitchens/"), with the pages inside it. A page that
 * could not move there (too deep, or onto an address in use) is offered disabled. Where its link sits in the header
 * menu is chosen in the menu itself.
 */
function PageLocation({ page, state }: { page: PageDoc; state: ProjectState }) {
  // The version of the project these choices come from: a move is sent against it, so a page that moved meanwhile
  // asks the author to choose again rather than landing somewhere else.
  const revision = useStore((s) => s.snapshot?.revision);
  const rows = pageRows(state.pages, state.site.pageOrder);
  const parentId = pageParents(Object.values(state.pages)).get(page.id) ?? '';
  const leaf = routeLeaf(page.route);
  const branch = new Set([page.id, ...pagesWithin(state.pages, page.id)]);
  /** Why the page cannot move to `to`, or null. */
  const problem = (to: string) =>
    to === page.route
      ? null
      : (validateRoute(to) ?? (planRouteMove(state, page.id, to, validateRoute) as { error?: string }).error ?? null);
  const choices = rows
    .filter((r) => r.id !== state.site.homePageId && !branch.has(r.id))
    .map((r) => {
      const to = `${state.pages[r.id].route}${leaf}/`;
      return { ...r, to, err: problem(to) };
    });
  const atTop = `/${leaf}/`;
  const topErr = problem(atTop);
  // An address with folders no page uses ("/lookbook/2026/kitchens/") is shown as it is, so its parent (or the top
  // level) can still be chosen to move it straight there.
  const exact = (parentId ? `${state.pages[parentId].route}${leaf}/` : atTop) === page.route;
  const move = (id: string) => {
    const to = id ? choices.find((c) => c.id === id)?.to : atTop;
    if (!to || to === page.route) return;
    void applyOps(
      [{ type: 'page.update', pageId: page.id, route: to }],
      id ? `Move page ${page.title} into ${state.pages[id].title}` : `Move page ${page.title} to the top level`,
      undefined,
      revision
    );
  };
  const menu = useMenu();
  const controlId = useId();
  const place = parentId ? state.pages[parentId].title : 'Top level';
  const current = exact ? place : `${place}, at ${page.route}`;
  // Each choice says the address the page would take there, or, refused, why it can't go there.
  // An address with folders of its own is where it is now, checked first; choosing its parent moves it straight inside.
  const items = (): MenuItem[] => [
    ...(exact
      ? []
      : [
          {
            id: ':here',
            label: `${parentId ? state.pages[parentId].title : 'Top level'}, as it is`,
            description: ltrText(page.route),
            checked: true,
            onSelect: () => {}
          }
        ]),
    {
      id: ':top',
      label: 'Top level',
      description: ltrText(topErr ?? atTop),
      disabled: !!topErr,
      checked: exact && !parentId,
      onSelect: () => move('')
    },
    ...choices.map((c) => ({
      id: c.id,
      label: state.pages[c.id].title,
      description: ltrText(c.err ?? c.to),
      disabled: !!c.err,
      checked: exact && parentId === c.id,
      onSelect: () => move(c.id)
    }))
  ];
  return (
    <Field
      label="Inside"
      controlId={controlId}
      info={`Moves the page’s address inside the page you choose. ${followsPageOrder(state) ? 'Its link stays in the same part of the header menu, in the order the pages are listed.' : 'Its link in the header menu stays where it is.'}`}
    >
      <button
        id={controlId}
        type="button"
        className="select insp-inside"
        aria-label={`Inside page: ${current}`}
        aria-describedby={`${controlId}-info`}
        {...menu.triggerProps()}
        onClick={(e) => menu.openAt(e.currentTarget, items, `Move ${page.title} inside`)}
      >
        {/* The address reads left to right inside the label, whichever way the editor does (#5925). */}
        {exact ? (
          place
        ) : (
          <>
            {place}, at <bdi dir="ltr">{page.route}</bdi>
          </>
        )}
      </button>
      {menu.node}
    </Field>
  );
}

/** Prebuilding the page and running SvelteKit in the browser are independent decisions. */
function PageStaticHtml({ page, state, upd }: { page: PageDoc; state: ProjectState; upd: PageUpd }) {
  const mode = page.preferStaticHtml === undefined ? 'auto' : page.preferStaticHtml ? 'plain' : 'always';
  // A newly installed theme may change which code has been checked.
  const packs = packsGeneration();
  const verdict = useMemo(() => (mode === 'always' ? null : staticHtmlVerdict(state, page.id)), [mode, state, page.id, packs]);
  const kept = useStore((s) => !!s.snapshot?.keptPageModules?.includes(staticPageModule(page)));
  const hint = kept ? (
    'The project’s own route files, hooks or edited code decide which scripts run.'
  ) : !verdict ? (
    'The page loads SvelteKit even when nothing on it needs JavaScript.'
  ) : verdict.static ? (
    'The website serves this page without SvelteKit’s scripts.'
  ) : (
    <>
      {staticHtmlReason(verdict)}
      {verdict.part && ` Hide the shared ${verdict.part} here to leave it out.`}
    </>
  );
  const result = kept ? 'Project code' : verdict?.static ? 'Plain HTML' : verdict?.blocker === 'draft' ? 'Draft' : 'Loads scripts';
  return (
    <Section title="Performance" id="page-performance" level={LEVEL} defaultOpen={false} scope={result}>
      <Field
        label="Page scripts"
        hint={hint}
        info="SiteOrigin Studio prebuilds pages by default. Automatic keeps your site’s entrance effects and loads SvelteKit only for features that need it. Prefer plain HTML also skips site-wide entrances when possible. Your own head code and integrations still load. The editor preview always runs scripts."
      >
        <select
          className="select"
          value={mode}
          onChange={({ target: { value } }) =>
            upd({ preferStaticHtml: value === 'auto' ? 'auto' : value === 'plain' }, 'Change page scripts')
          }
        >
          <option value="auto">Automatic</option>
          <option value="plain">Prefer plain HTML</option>
          <option value="always">Always load scripts</option>
        </select>
      </Field>
    </Section>
  );
}

/** Which shared parts a page shows, for its closed section's heading. */
const shellSummary = (header: boolean, footer: boolean) =>
  header && footer ? 'Both shown' : header ? 'Header only' : footer ? 'Footer only' : 'Both hidden';

/**
 * A page's Search & sharing settings, under Open in SEO view, where its previews are (#708), with Write or Improve
 * with AI on its search title and description (#3109). The title and description meters, and those actions, follow
 * what is typed before it is saved. Its own component, so typing re-renders only this.
 */
export function PageSearchSettings({ page, state, draft, upd }: { page: PageDoc; state: ProjectState; draft: boolean; upd: PageUpd }) {
  const subject = useMemo<SeoSubject>(() => ({ kind: 'page', pageId: page.id }), [page.id]);
  const { typed, on: typedOn } = useTypedSeo(subjectKey(subject));
  const { doc: seoDoc } = useDocumentPreview(state, subject, typed);
  const ai = useMemo(() => ({ typed, from: 'inline' as const }), [typed]);
  return (
    <>
      <SeoInlineActions subject={subject} />
      <PageSearchFields page={page} state={state} draft={draft} upd={upd} on={typedOn} doc={seoDoc} ai={ai} />
    </>
  );
}

export function PageSettings({ page, state }: { page: PageDoc; state: ProjectState }) {
  const previewing = useStore((s) => s.mode === 'preview');
  const dev = useStore((s) => !!s.settings?.developerMode);
  // Content mode (#2403) keeps how the site is arranged: a page's address, its place and whether it is published stay.
  const content = useStore((s) => contentMode(s.snapshot));
  const [titleError, setTitleError] = useState<string | null>(null);
  const compare = useStore((s) => s.translationCompare);
  const back = useRef<HTMLButtonElement>(null);
  // Arriving to compare, focus starts on the way back, which says what the comparison is for (#5927); only on arrival,
  // so these settings shown again later (after an element was selected) leave focus where it is.
  useEffect(() => {
    if (!compare?.arriving || page?.id !== compare.source) return;
    back.current?.focus({ preventScroll: true });
    setState({ translationCompare: { from: compare.from, source: compare.source, list: compare.list } });
  }, [compare, page?.id]);
  const compareId = useId();
  if (!page) return null;
  // History says which page each setting was changed on: "Change browser title (About)".
  const upd = pageUpdater(page);
  const isHome = page.id === state.site.homePageId;
  const draft = isDraftPage(state, page);
  // On a site in more than one language, which language this version is in leads what it is (#5927).
  const lang = pageLanguage(state.site, page);
  const multilingual = Object.values(state.pages).some((p) => p && languageKey(pageLanguage(state.site, p)) !== languageKey(lang));
  const what = isHome ? 'home page' : draft ? 'draft page' : 'page';
  const kindWords = multilingual ? `${languageName(lang)} ${what}` : what[0].toUpperCase() + what.slice(1);
  // Opened from another version's Translation review to compare: the way back to that review (#5927).
  const from = compare && compare.source === page.id && Object.hasOwn(state.pages, compare.from) ? state.pages[compare.from] : undefined;
  const record = from ? reviewRecords(from)[page.id] : undefined;
  const comparing = record ? from : undefined;
  return (
    <div className="panel-body insp">
      <Header
        title={page.title}
        titleLanguage={pageContentLanguage(state.site, page)}
        kind={
          <>
            {kindWords} at{' '}
            <span className="insp-kind-route" dir="ltr">
              {isHome ? '/' : page.route}
            </span>
          </>
        }
        icon={isHome ? <House /> : <FileText />}
      >
        {comparing ? (
          <Scope
            tone="local"
            icon={<Languages />}
            aside={
              <span className="insp-mini-row">
                <button
                  ref={back}
                  className="insp-mini"
                  aria-describedby={compareId}
                  data-back-to-review={comparing.id}
                  onClick={() => {
                    setState({ translationCompare: null });
                    openEditorDestination({ kind: 'pageSeo', pageId: comparing.id, field: 'translationReview' }, undefined, {
                      version: page.id,
                      list: compare!.list
                    });
                  }}
                >
                  <ArrowLeft aria-hidden="true" /> Back to review
                </button>
              </span>
            }
          >
            <span id={compareId}>
              <strong>Comparing.</strong>{' '}
              <span lang={pageLanguage(state.site, comparing)} dir={pageDirection(state.site, comparing)}>
                {comparing.title}
              </span>{' '}
              ({languageName(pageLanguage(state.site, comparing))}){' '}
              {record === 'pending' ? 'is waiting for review against this page.' : 'has been edited since this page changed.'}
            </span>
          </Scope>
        ) : null}
        {previewing ? (
          <Scope
            tone="local"
            icon={<Eye />}
            aside={
              // The button goes with Preview, so focus moves on to the page's name.
              <span className="insp-mini-row">
                <button
                  className="insp-mini"
                  onClick={() => {
                    setMode('edit');
                    focusName();
                  }}
                >
                  Back to Edit
                </button>
              </span>
            }
          >
            <strong>Previewing.</strong> Page settings stay editable.
          </Scope>
        ) : null}
      </Header>
      <Section title="Page" id="page-basic" level={LEVEL} scope={!isHome && draft ? 'Draft' : undefined}>
        {/* Reached by name from a finding about the title (openEditorDestination). */}
        <div data-seo-field="pageTitle">
          <Field label="Title" error={titleError}>
            {/* An empty title is refused as Address refuses an address: the field stays empty with the reason beside
                it until a title is typed (or Escape brings the saved one back). */}
            <DraftInput
              prose
              value={page.title}
              limit={TEXT_LIMITS.pageTitle}
              keep={`page:${page.id}:title`}
              keepWhile={pageAlive(page.id)}
              // An emptied title kept for the page once another one is selected is gone back to on the page's own settings.
              reopen={() => openEditorDestination({ kind: 'pageSeo', pageId: page.id, field: 'pageTitle' })}
              check={(v) => (v.trim() ? null : { message: `A page needs a title. The saved title is still “${page.title}”.` })}
              onProblem={(p) => setTitleError(p?.message ?? null)}
              // The labels that still say the old title are offered alongside once the rename is saved.
              onCommit={(v) => void renamePage(page.id, page.title, v.trim())}
            />
          </Field>
        </div>
        <PageAddressField
          page={page}
          state={state}
          upd={upd}
          lockedBecause={content ? `A page’s address is part of how the site is arranged. ${CONTENT_MODE_UNLOCK}` : undefined}
        />
        {!isHome && !content && <PageLocation page={page} state={state} />}
        {/* The Home page is the website's front door: it is always published. */}
        {!isHome && !content && (
          <SwitchRow
            id="page-draft"
            checked={draft}
            onChange={(v) => (v ? requestDraft(page.id, `Keep page as draft (${page.title})`) : upd({ draft: false }, 'Publish page'))}
            label="Keep as draft"
            hint={draft ? 'Left out of the export' : undefined}
          />
        )}
        {/* A page only some visitors may see (#5515): never Home, which the lock page leads back to. */}
        {!isHome && !content && (
          <SwitchRow
            id="page-password"
            checked={page.passwordProtected === true}
            onChange={(v) => upd({ passwordProtected: v }, v ? 'Require a password for page' : 'Make page public')}
            label="Require a password"
            hint={page.passwordProtected === true ? protectedPageHint(state) : undefined}
          />
        )}
      </Section>
      {/* Settings most pages leave alone sit closed, each heading saying where it stands, so Search & sharing is in reach. */}
      <TranslationReview page={page} state={state} />
      <PageLanguage page={page} state={state} />
      <Section
        title="Header & footer"
        id="page-shell"
        level={LEVEL}
        defaultOpen={false}
        scope={shellSummary(showsPart(page, 'header'), showsPart(page, 'footer'))}
      >
        <div className="insp-shell" role="group" aria-label="Shared header and footer on this page">
          <SwitchRow
            id="page-show-header"
            checked={showsPart(page, 'header')}
            onChange={(v) => upd({ showHeader: v }, v ? 'Show shared header on page' : 'Hide shared header on page')}
            label="Show shared header"
          />
          <SwitchRow
            id="page-show-footer"
            checked={showsPart(page, 'footer')}
            onChange={(v) => upd({ showFooter: v }, v ? 'Show shared footer on page' : 'Hide shared footer on page')}
            label="Show shared footer"
          />
        </div>
      </Section>
      <PageStaticHtml page={page} state={state} upd={upd} />
      <Section title="Search & sharing" id="page-seo" level={LEVEL} defaultOpen={false} scope={searchSummary(page)}>
        <PageSearchSettings page={page} state={state} draft={draft} upd={upd} />
      </Section>
      {/* What the page is for search engines: a service, product or event of the publisher's, with its facts. */}
      <Section
        title="Structured data"
        id="page-structured-data"
        level={LEVEL}
        defaultOpen={false}
        keepMounted
        scope={structuredSummary(page)}
      >
        <StructuredDataFields page={page} upd={upd} />
      </Section>
      {dev && (
        <Section title="Advanced" id="page-adv" defaultOpen={false} level={LEVEL}>
          <button className="btn btn-sm insp-inline-btn" onClick={() => setState({ modal: { kind: 'page-source', pageId: page.id } })}>
            <FileCode2 aria-hidden="true" /> View generated source
          </button>
          <p className="muted insp-note">
            Page ID <span className="mono insp-page-id">{page.id}</span>
          </p>
        </Section>
      )}
      {/* Content mode leaves Site styles closed: nothing offers the way there. */}
      {!content && (
        <button className="insp-goto" onClick={() => openSiteStyles()}>
          <span className="insp-kind local" aria-hidden="true">
            <Palette />
          </span>
          <span className="grow">
            <strong>Site styles</strong>
            <span>Colors, fonts and spacing</span>
          </span>
          <ChevronRight aria-hidden="true" className="chev" />
        </button>
      )}
    </div>
  );
}

/**
 * What a password protected page's switch says (#5515): where the password is set, while none is, and where it is
 * checked, by how the site is built. While the whole site is behind its password, or held, the page is as the site is.
 */
function protectedPageHint(state: ProjectState): string {
  if (!routeProtectionApplies(state.site)) return 'The whole site’s Site visibility applies for now';
  if (!sitePassword(state.site)) return 'Set the password under Site visibility';
  return runsOnNode(state.site) ? 'Visitors need the site’s password' : 'Only a Node.js server export checks the password';
}
