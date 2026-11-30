/**
 * The project's to-do list in the editor (#1927): what each task's link says, where it leads, and the places a task can
 * be linked to from where the author is now.
 */
import type { ElementRef, ProjectState, ProjectTask, ProjectTaskTarget, TaskSiteField } from '@shared/types';
import { findEntry, orderedEntries } from '@shared/collections';
import { TASK_SITE_FIELDS, taskTargetFound } from '@shared/tasks';
import { childLists, displayName } from '@engine/tree';
import { getState, setState, toast } from '../store';
import { openPost, revealSection, selectPage, setMode } from './actions';
import { openEditorDestination } from './open-destination';
import { activeWorkspace } from './workspace';
import { postShown } from './posts';

const GONE: Record<ProjectTaskTarget['kind'], string> = { page: 'Page removed', section: 'Section removed', entry: 'Entry removed', site: '' };
const GONE_TOAST: Record<ProjectTaskTarget['kind'], string> = {
  page: 'That page is no longer on the site.',
  section: 'That section is no longer on its page.',
  entry: 'That entry is no longer on the site.',
  site: ''
};

/** The section `nodeId` is in on `pageId`: its top-level ancestor, the one a page's outline lists. */
function sectionOf(state: ProjectState, pageId: string, nodeId: string): string | null {
  const page = Object.hasOwn(state.pages, pageId) ? state.pages[pageId] : undefined;
  if (!page || !Object.hasOwn(page.nodes, nodeId)) return null;
  const parent = new Map<string, string>();
  for (const n of Object.values(page.nodes)) for (const cl of childLists(n)) for (const c of cl.ids) parent.set(c, n.id);
  let cur = nodeId;
  for (let guard = 0; parent.has(cur) && guard < 200; guard++) cur = parent.get(cur)!;
  return page.rootIds.includes(cur) ? cur : nodeId;
}

/** What a task's link says: the page, section, entry or setting it leads to, or that the place has gone. */
export function taskTargetLabel(state: ProjectState, target: ProjectTaskTarget): { text: string; gone: boolean } {
  if (!taskTargetFound(state, target)) return { text: GONE[target.kind], gone: true };
  switch (target.kind) {
    case 'page':
      return { text: state.pages[target.pageId].title?.trim() || 'Untitled page', gone: false };
    case 'section': {
      const page = state.pages[target.pageId];
      return { text: `${displayName(state, page.nodes[target.nodeId])} on ${page.title?.trim() || 'Untitled page'}`, gone: false };
    }
    case 'entry':
      return { text: findEntry(state, target.entryId)!.entry.title?.trim() || 'Untitled entry', gone: false };
    case 'site':
      return { text: TASK_SITE_FIELDS[target.field], gone: false };
  }
}

/** Open where a task leads, as the editor's own controls for it do; a place that has gone since is said, and nothing moves. */
export function openTaskTarget(target: ProjectTaskTarget): void {
  const s = getState();
  const state = s.snapshot?.state;
  if (!state) return;
  if (!taskTargetFound(state, target)) return toast(GONE_TOAST[target.kind], 'info');
  switch (target.kind) {
    case 'page':
      if (s.mode !== 'edit') setMode('edit');
      return selectPage(target.pageId, null);
    case 'section': {
      if (s.mode !== 'edit') setMode('edit');
      const ref: ElementRef = { owner: { kind: 'page', id: target.pageId }, instancePath: [], nodeId: target.nodeId };
      return revealSection(target.pageId, ref);
    }
    case 'entry': {
      const found = findEntry(state, target.entryId)!;
      return void openPost(found.collection.settings.id, target.entryId);
    }
    case 'site':
      return openEditorDestination({ kind: 'site', field: target.field });
  }
}

/** A title as text: a hand-edited document may hold anything, and one bad title must not stop the menu opening. */
const titled = (title: unknown): string => (typeof title === 'string' ? title.trim() : '');

/** A place a task can be linked to from where the author is now, and what the choice is called. */
export interface TaskLinkChoice {
  label: string;
  /** Tells two places with one title apart: a page's address, an entry's slug. */
  hint?: string;
  target: ProjectTaskTarget;
}

/**
 * The places a task can be linked to from where the author is: the post open in the writer, else the page in view (never
 * one under the writer, the SEO view, a post's preview, a collection's layout or Component Studio) and the section the
 * selection is in on it; then every other page and collection entry of the project, and each site setting a task can
 * lead to. These need no open page, so a task is linked from the Content list, the SEO view or Component Studio too.
 */
export function taskLinkChoices(): { here: TaskLinkChoice[]; pages: TaskLinkChoice[]; entries: Array<{ heading: string; choices: TaskLinkChoice[] }>; site: TaskLinkChoice[] } {
  const s = getState();
  const state = s.snapshot?.state;
  const here: TaskLinkChoice[] = [];
  if (state) {
    const workspace = activeWorkspace(s);
    // What the Posts workspace shows: the post in the writer, or where its preview is now (it may have followed a link
    // to another post or a page), as the toolbar names it.
    const shown = workspace === 'write' || workspace === 'preview' ? postShown(state, workspace, s.post, s.postPreviewAt) : null;
    const post = shown?.kind === 'post' && shown.ref ? findEntry(state, shown.ref.entryId) : undefined;
    if (post) here.push({ label: `This entry: ${post.entry.title?.trim() || 'Untitled entry'}`, target: { kind: 'entry', entryId: post.entry.id } });
    else if (shown?.kind === 'page' && Object.hasOwn(state.pages, shown.pageId)) here.push({ label: `This page: ${state.pages[shown.pageId].title?.trim() || 'Untitled page'}`, target: { kind: 'page', pageId: shown.pageId } });
    else if (workspace === null && !s.definitionMode && !s.templateMode && s.pageId && Object.hasOwn(state.pages, s.pageId)) {
      const page = state.pages[s.pageId];
      here.push({ label: `This page: ${page.title?.trim() || 'Untitled page'}`, target: { kind: 'page', pageId: s.pageId } });
      const sel = s.selection;
      if (sel && sel.owner.kind === 'page' && sel.owner.id === s.pageId) {
        // A part inside a placed component is in the section its placement is in.
        const nodeId = sectionOf(state, s.pageId, sel.instancePath[0] ?? sel.nodeId);
        if (nodeId) here.push({ label: `Selected section: ${displayName(state, page.nodes[nodeId])}`, target: { kind: 'section', pageId: s.pageId, nodeId } });
      }
    }
  }
  const taken = new Set(here.map((c) => JSON.stringify(c.target)));
  const pages: TaskLinkChoice[] = [];
  const entries: Array<{ heading: string; choices: TaskLinkChoice[] }> = [];
  if (state) {
    for (const id of state.site.pageOrder) {
      if (!Object.hasOwn(state.pages, id)) continue;
      const target = { kind: 'page' as const, pageId: id };
      if (!taken.has(JSON.stringify(target))) pages.push({ label: titled(state.pages[id].title) || 'Untitled page', hint: typeof state.pages[id].route === 'string' ? state.pages[id].route : undefined, target });
    }
    for (const c of Object.values(state.collections ?? {})) {
      const choices: TaskLinkChoice[] = [];
      for (const e of orderedEntries(c)) {
        const target = { kind: 'entry' as const, entryId: e.id };
        if (!taken.has(JSON.stringify(target))) choices.push({ label: titled(e.title) || 'Untitled entry', hint: typeof e.slug === 'string' ? e.slug : undefined, target });
      }
      if (choices.length) entries.push({ heading: c.settings.name?.trim() || 'Entries', choices });
    }
  }
  const site = (Object.entries(TASK_SITE_FIELDS) as Array<[TaskSiteField, string]>).map(([field, label]) => ({ label, target: { kind: 'site' as const, field } }));
  return { here, pages, entries, site };
}

/** The id of the field a new task is typed in. */
export const TASK_COMPOSER_ID = 'project-task-new';

/**
 * Show the to-do list in the Project tab, with the field a task is typed in focused when `add` (the Command Menu's
 * "Add a project task"). The panel shows once the dock has switched to it, and focus is taken once a dialog closing
 * meanwhile has given the window back, so it is tried for a few frames.
 */
export function showProjectTasks(add: boolean): void {
  setState({ rightTab: 'project', dockOpen: true });
  let tries = 0;
  const go = () => {
    const list = document.querySelector<HTMLElement>('[data-tasks]');
    const field = add ? document.getElementById(TASK_COMPOSER_ID) : null;
    if (list && (!add || field)) {
      (field ?? list).scrollIntoView({ block: 'nearest' });
      if (!field) return;
      // Refused while a closing dialog still holds the window: tried again next frame, and never again once it lands.
      field.focus();
      if (document.activeElement === field) return;
    }
    if (++tries < 12) requestAnimationFrame(go);
  };
  requestAnimationFrame(go);
}

/** The open tasks and the completed ones, each in the list's order. */
export function taskGroups(items: readonly ProjectTask[]): { open: ProjectTask[]; done: ProjectTask[] } {
  return { open: items.filter((t) => !t.done), done: items.filter((t) => t.done) };
}
