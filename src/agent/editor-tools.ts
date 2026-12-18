/**
 * The editor's own controls, run for the author: opening things, the preview, History and versions. None edits a document.
 */
import type { z } from 'zod';
import type { ProjectState } from '@shared/types';
import type { EditorOpening, EditorView, LocatedDestination } from '@shared/api';
import { findCollectionToOpen, findComponentToOpen, findEntryToOpen, findLayoutToOpen, findSectionToOpen } from './editor-nav';
import { pageIdFor } from './context';
import { displayName } from '@engine/tree';
import { contentModeOn } from '@pipeline/content-mode';
import { locate } from '@engine/locate';
import { importBlogName } from '@shared/collections';
import { importOffer } from '@pipeline/content-import';
import { applyFailure, toolError, type ResultOutcome, type ToolOutcome } from './result';
import type { TOOL_ARGS } from './tool-args';
import type { ToolHost } from './tool-host';

/**
 * The page the author named to open: by its ID, by its route when it is written as one, by its title (ignoring case),
 * and last by a word that spells its route ("about" for /about/). A title more than one page has names none of them,
 * even when one of those pages has it as its route.
 */
export function findPageToOpen(state: ProjectState, ref: string): { ok: true; pageId: string } | { ok: false; message: string } {
  if (Object.hasOwn(state.pages, ref)) return { ok: true, pageId: ref };
  const route = ref.includes('/') ? pageIdFor(state, ref) : null;
  if (route) return { ok: true, pageId: route };
  const fold = (v: string) => v.normalize('NFKC').trim().toLowerCase();
  const wanted = fold(ref);
  const pages = Object.values(state.pages).filter((p) => !!p);
  const titled = pages.filter((p) => typeof p.title === 'string' && fold(p.title) === wanted);
  if (titled.length === 1) return { ok: true, pageId: titled[0].id };
  const slug = !titled.length && !ref.includes('/') ? pageIdFor(state, ref) : null;
  if (slug) return { ok: true, pageId: slug };
  const list = (ps: typeof pages) =>
    ps
      .slice(0, 20)
      .map((p) => `"${p.title}" (${p.route})`)
      .join(', ') + (ps.length > 20 ? `, and ${ps.length - 20} more` : '');
  if (titled.length > 1)
    return {
      ok: false,
      message: `More than one page is titled "${ref.trim()}": ${list(titled)}. Nothing was opened. Ask the author which one they meant, then open it by its route.`
    };
  return {
    ok: false,
    message: `No page has the ID, route or title "${ref.trim()}". Nothing was opened. Tell the author so${pages.length ? `; the site's pages are ${list(pages)}` : ''}.`
  };
}

/** What each editor view is called on screen, for open_in_editor's answer. */
const VIEW_LABELS: Record<EditorView, string> = {
  site_styles: 'Site styles',
  site_settings: 'Site settings',
  seo: 'the SEO view',
  content: 'the Content panel',
  pages: 'the Pages panel',
  layers: 'the Layers panel',
  insert: 'the Insert panel',
  assets: 'the Assets panel',
  settings: 'Settings',
  project_health: 'Project health',
  history: 'History',
  versions: 'History, Versions',
  project_brief: 'the Project brief',
  export: 'the Publish dialog',
  client_review: 'Client review pages, in Publish › Export files',
  share: 'the Share menu',
  redirects: 'Redirects, in Site settings',
  api_endpoints: 'API endpoints, in Site settings > Deployment and API endpoints',
  code_workspace: 'the code workspace'
};

/** The arguments each open_in_editor view takes beside view; one it does not take is refused, never ignored. */
const OPEN_ARGS: Record<string, readonly ('target' | 'collection' | 'page' | 'query')[]> = {
  entry: ['target', 'collection'],
  section: ['target', 'page'],
  outline: ['page'],
  find_replace: ['query'],
  component_studio: ['target'],
  entry_layout: ['collection'],
  archive_layout: ['collection'],
  page_settings: ['page'],
  page_seo: ['page'],
  source_settings: ['collection'],
  import: ['collection']
};

/**
 * open_in_editor (#1406): what the author asked to open, found in the site the request reads. The editor is asked to
 * show it once the call succeeds (the orchestrator's open-editor event); nothing in the site changes.
 */
export function runOpenInEditor(a: z.infer<(typeof TOOL_ARGS)['open_in_editor']>, state: ProjectState, host: ToolHost): ToolOutcome {
  const takes = OPEN_ARGS[a.view] ?? [];
  const stray = (['target', 'collection', 'page', 'query'] as const).filter((k) => a[k] !== undefined && !takes.includes(k));
  if (stray.length)
    return toolError(
      'INVALID_ARGUMENT',
      `view "${a.view}" takes no ${stray.join(' or ')}. ${takes.length ? `It takes only ${takes.join(' and ')}.` : 'It takes nothing but view.'}`
    );
  const opened = (opening: EditorOpening, shown: Record<string, unknown>, note: string): ToolOutcome => ({
    ok: true,
    openEditor: opening,
    content: { revision: host.revision(), opened: shown, note: `${note} Nothing in the site changed.` }
  });
  const asked = 'The editor has been asked to show it, as its own control does.';
  const developer = host.developerMode?.() ?? false;
  if (a.view === 'outline') {
    const page = a.page ? findPageToOpen(state, a.page) : null;
    if (page && !page.ok) return toolError('INVALID_ARGUMENT', page.message);
    const pageId = page?.ok ? page.pageId : undefined;
    return opened(
      { kind: 'outline', ...(pageId ? { pageId } : {}) },
      { view: 'outline', label: 'the page outline (Layers, Headings)', ...(pageId ? { pageId, page: state.pages[pageId].title } : {}) },
      `${asked} Layers shows ${pageId ? `the ${state.pages[pageId].title} page's` : "the page on screen's"} headings, in its Headings tab.`
    );
  }
  if (a.view === 'find_replace') {
    const query = a.query?.trim();
    return opened(
      { kind: 'find', ...(query ? { query } : {}) },
      { view: 'find_replace', label: 'Find and replace', ...(query ? { query } : {}) },
      `${asked}${query ? ` It looks for "${query}".` : ''} Nothing was replaced: the author replaces there.`
    );
  }
  if (a.view === 'component_studio') {
    if (!a.target?.trim()) return toolError('INVALID_ARGUMENT', 'view "component_studio" needs target: the component\'s ID or name.');
    const found = findComponentToOpen(state, a.target, developer);
    if (!found.ok) return toolError('INVALID_ARGUMENT', found.message);
    const def = state.components[found.value.definitionId];
    return opened(
      { kind: 'component', definitionId: def.id },
      { view: 'component_studio', definitionId: def.id, name: def.name },
      `${asked} ${def.name} is open in Component Studio, where a change reaches everywhere it is placed.`
    );
  }
  if (a.view === 'entry_layout' || a.view === 'archive_layout') {
    if (!a.collection?.trim()) return toolError('INVALID_ARGUMENT', `view "${a.view}" needs collection: the collection's ID or name.`);
    const archive = a.view === 'archive_layout';
    const found = findLayoutToOpen(state, a.collection, archive);
    if (!found.ok) return toolError('INVALID_ARGUMENT', found.message);
    const c = state.collections[found.value.collectionId];
    return opened(
      { kind: 'layout', collectionId: c.settings.id, archive },
      { view: a.view, collection: c.settings.name, collectionId: c.settings.id },
      `${asked} ${c.settings.name}'s ${archive ? 'index layout' : 'entry layout'} is open on the canvas, with its layers.`
    );
  }
  if (a.view === 'page_settings' || a.view === 'page_seo') {
    if (!a.page?.trim()) return toolError('INVALID_ARGUMENT', `view "${a.view}" needs page: the page's ID, route or title.`);
    const page = findPageToOpen(state, a.page);
    if (!page.ok) return toolError('INVALID_ARGUMENT', page.message);
    const seo = a.view === 'page_seo';
    const title = state.pages[page.pageId].title;
    return opened(
      { kind: 'pageSettings', pageId: page.pageId, section: seo ? 'seo' : 'settings' },
      { view: a.view, pageId: page.pageId, page: title },
      `${asked} The ${title} page is selected, with ${seo ? 'its Search & sharing settings' : 'its settings'} open in the Inspector.`
    );
  }
  // The project owner's own controls (#1964): a live-session collaborator's request opens neither, as it reaches no source.
  if ((a.view === 'source_settings' || a.view === 'import') && host.delegated?.())
    return toolError(
      'INVALID_ARGUMENT',
      `${a.view === 'source_settings' ? 'External sources' : 'Imports'} belong to the project's own computer, not a live session. Nothing was opened.`,
      { recoverable: false }
    );
  if (a.view === 'source_settings') {
    if (!a.collection?.trim())
      return toolError('INVALID_ARGUMENT', 'view "source_settings" needs collection: the collection\'s ID or name.');
    const found = findCollectionToOpen(state, a.collection);
    if (!found.ok) return toolError('INVALID_ARGUMENT', found.message);
    const c = state.collections[found.value.collectionId];
    return opened(
      { kind: 'sourceSettings', collectionId: c.settings.id },
      { view: a.view, collection: c.settings.name, collectionId: c.settings.id },
      `${asked} Connect external source is open for ${c.settings.name}: the author enters where its entries come from and the secrets it signs in with there, tests and saves.`
    );
  }
  if (a.view === 'import') {
    // Into the collection named, as its own Import… imports into it; the project's blog otherwise (#4200: Posts, made
    // by the import when there is no collection of articles to take them). What the file is, the editor tells from what
    // it holds once the author drops or chooses it (#3695).
    const into = a.collection?.trim() ? findCollectionToOpen(state, a.collection) : null;
    if (into && !into.ok) return toolError('INVALID_ARGUMENT', into.message);
    const collectionId = into?.ok ? into.value.collectionId : null;
    const offer = importOffer(state, { collectionId });
    if (offer.refused) return toolError('INVALID_ARGUMENT', `${offer.note} Nothing was opened: tell the author so.`);
    const name = collectionId ? state.collections[collectionId].settings.name : importBlogName(state);
    const what = offer.formats.includes('records')
      ? 'a spreadsheet (.csv) or JSON file of records'
      : offer.formats.includes('markdown')
        ? 'a WordPress export, database dump or backup (Duplicator, or All-in-One WP Migration’s .wpress), or a folder of Markdown posts'
        : 'a WordPress export or backup, for its pages';
    return opened(
      { kind: 'import', ...(collectionId ? { collectionId } : {}) },
      { view: a.view, collection: name },
      `${asked} Import is open for ${name}: the author drops or chooses ${what}, which the editor recognizes from what it holds, and sees what it would import before anything is: nothing has been imported. Tell them so.`
    );
  }
  if (a.view === 'entry' || a.view === 'section') {
    if (!a.target?.trim())
      return toolError(
        'INVALID_ARGUMENT',
        `view "${a.view}" needs target: the ${a.view === 'entry' ? "entry's ID, address or title" : "section's node ID or name"}.`
      );
    if (a.view === 'entry') {
      const found = findEntryToOpen(state, a.target, a.collection);
      if (!found.ok) return toolError('INVALID_ARGUMENT', found.message);
      const c = state.collections[found.value.collectionId];
      const entry = c.entries[found.value.entryId];
      return opened(
        { kind: 'entry', ...found.value },
        { collection: c.settings.name, entryId: entry.id, title: entry.title },
        `${asked} It opens in Content's writer, unless the entry open there now has text the author has not saved: the editor tells them so.`
      );
    }
    const page = a.page ? findPageToOpen(state, a.page) : null;
    if (page && !page.ok) return toolError('INVALID_ARGUMENT', page.message);
    const shown = host.shownPageId?.() ?? state.site.homePageId;
    // Asked for on the page the author is on, it is looked for there, whatever page the call names.
    const onlyShown = !!host.onlyShownPage?.();
    const found = findSectionToOpen(state, a.target, shown, page?.ok && !onlyShown ? { pageId: page.pageId } : undefined, onlyShown);
    if (!found.ok) return toolError('INVALID_ARGUMENT', found.message);
    const tree =
      found.value.ref.owner.kind === 'page'
        ? state.pages[found.value.ref.owner.id]
        : state.site.shell[found.value.ref.owner.id as 'header' | 'footer'];
    const node = tree.nodes[found.value.ref.nodeId];
    return opened(
      { kind: 'section', ...found.value },
      {
        pageId: found.value.pageId,
        page: state.pages[found.value.pageId].title,
        nodeId: found.value.ref.nodeId,
        name: displayName(state, node)
      },
      `${asked} It is selected on its page and scrolled into view.`
    );
  }
  const view = a.view;
  // Content mode protects the site's own settings: Site settings then opens with only its Project group (#2897), and
  // Redirects, one of the site's own (#2896), does not open.
  if (view === 'site_settings' && contentModeOn(state))
    return opened(
      { kind: 'view', view },
      { view, label: VIEW_LABELS[view] },
      `${asked} Content mode protects the site’s design, so only its Project group shows: the site’s own settings come back once the author unlocks design editing.`
    );
  if (view === 'redirects' && contentModeOn(state))
    return toolError(
      'INVALID_ARGUMENT',
      'Redirects are closed while Content mode protects the site’s design. Nothing was opened: tell the author they can unlock design editing to change them.'
    );
  // The site's own server code and the values it reads (#3062): the project owner's, with Developer mode on, as the panel is.
  if (view === 'api_endpoints') {
    if (!developer)
      return toolError(
        'INVALID_ARGUMENT',
        'API endpoints show only with Developer mode on. Nothing was opened: tell the author they can turn it on in Settings > General (you cannot).'
      );
    if (host.delegated?.())
      return toolError(
        'INVALID_ARGUMENT',
        "API endpoints and their variables belong to the project's own computer, not a live session. Nothing was opened.",
        { recoverable: false }
      );
    if (contentModeOn(state))
      return toolError(
        'INVALID_ARGUMENT',
        'API endpoints are closed while Content mode protects the site’s design. Nothing was opened: tell the author they can unlock design editing to reach them.'
      );
    return opened(
      { kind: 'view', view },
      { view, label: VIEW_LABELS[view] },
      `${asked} Its API endpoints are open, with the environment variables: the author types each local value there. You never see values.`
    );
  }
  if (view === 'code_workspace' && !developer)
    return toolError(
      'INVALID_ARGUMENT',
      'The code workspace opens only with Developer mode on. Nothing was opened: tell the author they can turn it on in Settings > General (you cannot).'
    );
  const only =
    view === 'export'
      ? ' Nothing was exported: the author chooses where it goes and starts it there.'
      : view === 'client_review'
        ? ' Nothing was captured: the author makes the pages there.'
        : view === 'share'
          ? ' Nothing was shared: the author starts sharing there.'
          : '';
  return opened({ kind: 'view', view }, { view, label: VIEW_LABELS[view] }, `${asked}${only}`);
}

/** set_preview: what the editor shows after, and what it could not change. A call that changes nothing it asked fails. */
export async function runSetPreview(
  a: z.infer<(typeof TOOL_ARGS)['set_preview']>,
  state: ProjectState,
  host: ToolHost
): Promise<ToolOutcome> {
  if (!host.controlPreview)
    return toolError(
      'SCOPE_MISMATCH',
      "The editor's preview controls cannot be changed from this request. The author can change them in the toolbar.",
      { recoverable: false }
    );
  const studio = a.studio && (a.studio.sample !== undefined || a.studio.variants || a.studio.states) ? a.studio : undefined;
  if (
    a.viewport === undefined &&
    a.width === undefined &&
    a.scheme === undefined &&
    a.mode === undefined &&
    !studio &&
    a.page === undefined
  )
    return toolError('INVALID_ARGUMENT', 'Name at least one of viewport, width, scheme, mode, studio or page.');
  if (a.viewport !== undefined && a.width !== undefined) return toolError('INVALID_ARGUMENT', 'Give viewport or width, not both.');
  // Opening a page puts Component Studio away, so the two in one call would change a bar that is no longer there.
  if (studio && a.page !== undefined)
    return toolError('INVALID_ARGUMENT', 'Give studio or page, not both: opening a page closes Component Studio.');
  // The page is found in the site the request reads before anything changes: one not found leaves the editor as it is.
  const page = a.page !== undefined ? findPageToOpen(state, a.page) : null;
  if (page && !page.ok) return toolError('INVALID_ARGUMENT', page.message);
  // A request about a component changes only that component's studio, never another the author has opened since.
  const about = host.definitionTarget?.()?.definitionId;
  const r = await host.controlPreview({
    ...(a.viewport ? { viewport: a.viewport } : {}),
    ...(a.width !== undefined ? { width: a.width } : {}),
    ...(a.scheme ? { scheme: a.scheme } : {}),
    ...(a.mode ? { mode: a.mode } : {}),
    ...(studio ? { studio: { ...(about ? { definitionId: about } : {}), ...studio } } : {}),
    ...(page?.ok ? { pageId: page.pageId } : {})
  });
  if ('error' in r) return toolError('CONFLICT', `The preview controls could not be changed: ${r.error}`, { recoverable: false });
  if (
    !r.now ||
    typeof r.now.width !== 'number' ||
    !Array.isArray(r.changed) ||
    !Array.isArray(r.refused) ||
    !r.refused.every((x) => typeof x?.reason === 'string')
  )
    return toolError('CONFLICT', 'The preview controls could not be changed: the editor gave no answer.', { recoverable: false });
  const asked = [
    ...(['viewport', 'width', 'scheme', 'mode', 'page'] as const).filter((k) => a[k] !== undefined),
    ...(studio ? ['studio'] : [])
  ];
  // Every setting asked for refused: nothing the user wanted happened, which the reply must say.
  if (r.refused.length && r.refused.length >= asked.length)
    return toolError('CONFLICT', r.refused.map((x) => x.reason).join(' '), { recoverable: false, details: { now: r.now } });
  return {
    ok: true,
    content: { revision: host.revision(), now: r.now, changed: r.changed, ...(r.refused.length ? { refused: r.refused } : {}) }
  };
}

/** locate_field: where a field is in the editor, as the path the author follows. */
export function locateField(
  { target }: z.infer<(typeof TOOL_ARGS)['locate_field']>,
  state: ProjectState,
  host: ToolHost
): ToolOutcome | ResultOutcome {
  // A page is named by its ID or its route, as the other page tools take it.
  const destination = (
    target.kind === 'pageSeo' ? { ...target, pageId: pageIdFor(state, target.pageId) ?? target.pageId } : target
  ) as LocatedDestination;
  if (target.kind === 'prop' && target.owner.kind === 'shell' && target.owner.id !== 'header' && target.owner.id !== 'footer')
    return toolError(
      'INVALID_ARGUMENT',
      'For a shared field use owner {"kind":"shell","id":"header"} or {"kind":"shell","id":"footer"}. Give its placement nodeId separately.'
    );
  const found = locate(state, destination);
  if (!found.ok) return toolError('INVALID_ARGUMENT', [found.message, found.hint].filter(Boolean).join(' '));
  const path = found.path.join(' → ');
  return {
    ok: true,
    location: { destination, path: found.path },
    content: {
      revision: host.revision(),
      path,
      value: found.value,
      // A choice is stored by its value; the Inspector shows its label.
      ...(found.shown !== undefined ? { shownAs: found.shown } : {}),
      // What the field does, which its label alone can mislead about (a notice's end date takes nothing down).
      ...(found.description ? { description: found.description } : {}),
      note: host.pageEvidence
        ? target.kind === 'pageSeo' && target.field === 'pageTitle'
          ? 'This is the page title in the editor. For text on the page use read_page and check the section heading and headingTags.'
          : 'Answer the question now if the value or page already shows it. For editor directions give this exact path. The chat shows a button to open it.'
        : 'Give the author this path exactly as written. The chat shows a button that opens it.'
    }
  };
}

/** step_history: Undo or Redo, as the toolbar runs it. */
export async function stepHistory(a: z.infer<(typeof TOOL_ARGS)['step_history']>, host: ToolHost): Promise<ToolOutcome | ResultOutcome> {
  if (!host.stepHistory)
    return toolError('SCOPE_MISMATCH', 'Undo and Redo cannot be run from this request. The author can use Undo and Redo in the toolbar.', {
      recoverable: false
    });
  const steps = a.steps ?? 1;
  const r = await host.stepHistory(a.direction, steps);
  if (!r.ok)
    return applyFailure({
      revision: r.revision,
      error: r.error ?? { code: 'CONFLICT', message: `Could not ${a.direction}.`, recoverable: false }
    });
  const did = a.direction === 'undo' ? 'Undid' : 'Redid';
  // It changed the project, as the toolbar's step does, but no operation of the run's: History holds the step.
  return {
    ok: true,
    mutated: true,
    ops: [],
    content: {
      revision: r.revision,
      direction: a.direction,
      steps,
      ...(r.label ? { label: r.label } : {}),
      note: `${did} ${r.label ? `"${r.label}"` : `${steps} changes`}. Tell the user what was ${a.direction === 'undo' ? 'undone' : 'redone'}. If they asked for more changes after it, make them in your next step against revision ${r.revision}, reading again whatever the step changed first; otherwise you are finished, and ${a.direction === 'undo' ? 'Redo puts it back' : 'Undo takes it back again'}.`
    }
  };
}

/** open_page: a page shown in the editor. */
export function openPage(a: z.infer<(typeof TOOL_ARGS)['open_page']>, state: ProjectState, host: ToolHost): ToolOutcome | ResultOutcome {
  const found = findPageToOpen(state, a.page);
  if (!found.ok) return toolError('INVALID_ARGUMENT', found.message);
  const page = state.pages[found.pageId];
  return {
    ok: true,
    openPage: found.pageId,
    content: {
      revision: host.revision(),
      opened: { pageId: page.id, title: page.title, route: page.route },
      note: 'The editor now shows this page. Nothing in the site changed.'
    }
  };
}

/** save_version: a named version saved now, or once the request’s changes are kept. */
export async function saveVersion(a: z.infer<(typeof TOOL_ARGS)['save_version']>, host: ToolHost): Promise<ToolOutcome | ResultOutcome> {
  if (!host.saveVersion)
    return toolError('SCOPE_MISMATCH', 'A version cannot be saved from this request. The author can save one from History, Versions.', {
      recoverable: false
    });
  if (!a.name.trim()) return toolError('INVALID_ARGUMENT', 'Give the version a name: ask the author what to call it.');
  const r = await host.saveVersion(a.name, a.when);
  if (!r.ok) return toolError('CONFLICT', `The version was not saved: ${r.message ?? 'it could not be saved.'}`, { recoverable: false });
  if (r.queued)
    return {
      ok: true,
      content: {
        revision: host.revision(),
        queued: { name: r.name ?? a.name, when: 'after_changes' },
        note: `The version "${r.name ?? a.name}" will be saved once this request's changes are checked and kept, holding the site as they leave it. Make the changes, then say it will be saved once they are kept; never say it was saved. If the request does not finish, it is not saved.`
      }
    };
  const missing = r.missing?.length
    ? ` ${r.missing.length} image ${r.missing.length === 1 ? 'file it names is' : 'files it names are'} missing from the project folder, so the version records ${r.missing.length === 1 ? 'it' : 'them'} as missing: tell the author.`
    : '';
  return {
    ok: true,
    content: {
      revision: host.revision(),
      saved: { name: r.name ?? a.name, id: r.id },
      note: `Saved the version "${r.name ?? a.name}". It is listed in History, Versions; nothing in the site changed, and there is nothing to undo.${missing}`
    }
  };
}
