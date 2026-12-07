import type { DocumentPageBrief, DocumentPageDraft } from '../../src/shared/editorial/briefs';
import type { EditorialRichText } from '../../src/shared/editorial/content';
import { TEXT_LIMITS } from '../../src/shared/text-limits';
import type { MailboxClient } from './api';
import type { GrantRecord } from './db';
import { h, uid } from './dom';
import type { DraftIssue } from './drafts';
import { changedRegions, documentIssues, documentStart, regionStart, suggestedRoute } from './page-rules';
import { RichTextEditor, type RichTextOptions } from './richtext';
import { briefHeader, labelled, openSession, type WriterView } from './session';

/**
 * The prose page writer: a privacy policy, terms, an announcement. A new page is drafted from the brief's template, with
 * its title, the address the writer suggests for it, its text and its search text; an assigned page is revised in the
 * parts of its text the owner chose, with its title and search text, its address shown but the owner's. Its text
 * takes what a page's text holds (page-rules.ts), so the editor offers nothing else: no photos, code, tables or
 * dividers, and section headings only on a new page, where each starts a section.
 */

/** What a part of a page's text offers: paragraphs, headings, quotes and lists, with links and emphasis. */
const proseOptions = (create: boolean): RichTextOptions => ({
  types: create ? ['p', 'h2', 'h3', 'h4', 'blockquote', 'ul', 'ol'] : ['p', 'h3', 'h4', 'blockquote', 'ul', 'ol'],
  code: false,
  photos: false,
  tables: false,
  rules: false,
  nesting: false
});

export async function documentPageWriter(client: MailboxClient, grant: GrantRecord, brief: DocumentPageBrief): Promise<WriterView> {
  const session = await openSession<DocumentPageDraft>(client, grant, brief, () => documentStart(brief), 'page');
  const start = session.start;
  const changed = session.changed;
  const create = brief.mode === 'create';

  const title = h('input', {
    class: 'input title-input',
    type: 'text',
    maxLength: TEXT_LIMITS.pageTitle,
    value: start.title,
    placeholder: 'Page title',
    on: { input: changed }
  }) as HTMLInputElement;
  const titleField = labelled('Page title', title, create ? undefined : 'Left blank, the page keeps the title it has.');

  // A new page's address is the writer's suggestion, tidied as the owner's Builder would write it; an assigned page's
  // is shown, not changed.
  const route = h('input', {
    class: 'input',
    type: 'text',
    value: start.routeHint === '/' ? '' : start.routeHint,
    placeholder: '/privacy-policy/',
    spellcheck: false,
    on: {
      input: changed,
      change: () => {
        const tidied = suggestedRoute(route.value);
        route.value = tidied === '/' ? '' : tidied;
        changed();
      }
    }
  }) as HTMLInputElement;
  const routeField = create
    ? labelled('Suggested address', route, 'Where the page could live on the site. The site owner chooses the address it gets.')
    : null;
  // A brief names a page's address only where it is plain letters, digits and hyphens, and `/` otherwise (an address
  // in another script), so `/` says nothing about where the page is.
  const routeShown = create
    ? null
    : brief.snapshot.routeHint === '/'
      ? h('p', { class: 'muted page-address' }, 'The page keeps its address.')
      : h('p', { class: 'muted page-address' }, 'The page’s address: ', h('code', {}, brief.snapshot.routeHint));

  const written = regionStart(brief, start);
  const regions = brief.snapshot.regions.map((r) => {
    const labelId = uid('region-label');
    const editor = new RichTextEditor(written.get(r.regionId) ?? [], session.pictures, changed, r.label, proseOptions(create));
    const error = h('p', { class: 'field-error', role: 'alert', hidden: true });
    const element = h(
      'div',
      { class: 'field', 'data-region': r.regionId, role: 'group', 'aria-labelledby': labelId },
      h('span', { class: 'label', id: labelId }, r.label),
      editor.element,
      error
    );
    return {
      regionId: r.regionId,
      editor,
      element,
      setError(message: string | null) {
        error.textContent = message ?? '';
        error.hidden = !message;
        element.classList.toggle('invalid', !!message);
      }
    };
  });

  const seoTitle = h('input', {
    class: 'input',
    type: 'text',
    maxLength: TEXT_LIMITS.seoTitle,
    value: start.seo.title,
    on: { input: changed }
  }) as HTMLInputElement;
  const seoDescription = h('textarea', {
    class: 'input',
    rows: 2,
    maxLength: TEXT_LIMITS.pageDescription,
    value: start.seo.description,
    on: { input: changed }
  }) as HTMLTextAreaElement;
  const seoTitleField = labelled('Search title', seoTitle, 'Shown in search results in place of the page title. Optional.');
  const seoDescriptionField = labelled('Search description', seoDescription, 'A sentence or two search results show. Optional.');

  function collect(): DocumentPageDraft {
    return {
      title: title.value,
      routeHint: create ? suggestedRoute(route.value) : brief.snapshot.routeHint,
      seo: { title: seoTitle.value, description: seoDescription.value },
      regions: changedRegions(brief, new Map<string, EditorialRichText>(regions.map((r) => [r.regionId, r.editor.value()])))
    };
  }

  /** Mark what stops the saved draft from going: the page's own rules, then the protocol's. */
  function check(saved: DocumentPageDraft, issues: readonly DraftIssue[]): { blocking: boolean; general: string[] } {
    const marks = new Map<string, { setError(message: string | null): void }>([
      ['title', titleField],
      ['seoTitle', seoTitleField],
      ['description', seoDescriptionField],
      ...(routeField ? ([['route', routeField]] as const) : []),
      ...regions.map((r) => [r.regionId, r] as const)
    ]);
    marks.forEach((m) => m.setError(null));
    const own = documentIssues(brief, saved);
    for (const issue of own) marks.get(issue.at)?.setError(issue.message);
    const general: string[] = [];
    for (const issue of issues) {
      const [where, what, which] = issue.path;
      const at =
        where !== 'draft'
          ? null
          : what === 'title'
            ? 'title'
            : what === 'routeHint'
              ? 'route'
              : what === 'seo'
                ? which === 'title'
                  ? 'seoTitle'
                  : 'description'
                : what === 'regions' && typeof which === 'number'
                  ? (saved.regions[which]?.regionId ?? null)
                  : null;
      const mark = at ? marks.get(at) : undefined;
      if (mark) mark.setError(issue.message);
      else general.push(issue.message);
    }
    return { blocking: own.length > 0, general };
  }

  const form = h(
    'div',
    { class: 'entry-fields' },
    titleField.element,
    routeField?.element ?? routeShown,
    ...regions.map((r) => r.element),
    h(
      'details',
      { class: 'form-section', open: !!(start.seo.title || start.seo.description) },
      h('summary', { class: 'section-title' }, 'Search engines'),
      seoTitleField.element,
      seoDescriptionField.element
    )
  );

  return session.mount(briefHeader(brief, create ? 'A new page' : `Revising the page “${brief.snapshot.title}”`), {
    element: form,
    collect,
    // A page's text holds no photos.
    placed: () => new Set(),
    check
  });
}
