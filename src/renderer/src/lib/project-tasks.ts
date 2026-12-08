/**
 * The project's to-do list in the editor (#1927): what each task's link says, where it leads, and the places a task can
 * be linked to from where the author is now.
 */
import type { ElementRef, ProjectState, ProjectTask, ProjectTaskTarget, TaskSiteField } from '@shared/types';
import type { SeoHandoff } from '@shared/seoHandoff';
import { findEntry, orderedEntries } from '@shared/collections';
import { AI_QUEUE_ASK, TASK_SITE_FIELDS, taskTargetFound } from '@shared/tasks';
import { childLists, displayName } from '@engine/tree';
import { getState, setState, toast, type NotesFocusTarget } from '../store';
import { claimDialogFocus } from '../components/ui';
import { openPost, revealSection, selectPage, setMode } from './actions';
import { refreshNotes } from './notes-feed';
import { openEditorDestination } from './open-destination';
import { flushOpenPost } from './post-draft';
import { isRemoteShell } from './remote-session';
import { activeWorkspace } from './workspace';
import { postShown } from './posts';

const GONE: Record<ProjectTaskTarget['kind'], string> = {
  page: 'Page removed',
  section: 'Section removed',
  entry: 'Entry removed',
  site: ''
};
const GONE_TOAST: Record<ProjectTaskTarget['kind'], string> = {
  page: 'That page is no longer on the site.',
  section: 'That section is no longer on its page.',
  entry: 'That entry is no longer on the site.',
  site: ''
};

/** The section `nodeId` is in on `pageId`: its top-level ancestor, the one a page's outline lists. */
export function sectionOf(state: ProjectState, pageId: string, nodeId: string): string | null {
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
export async function openTaskTarget(target: ProjectTaskTarget, still?: () => boolean): Promise<boolean> {
  const s = getState();
  const state = s.snapshot?.state;
  if (!state) return false;
  if (!taskTargetFound(state, target)) {
    toast(GONE_TOAST[target.kind], 'info');
    return false;
  }
  switch (target.kind) {
    case 'page':
      if (s.mode !== 'edit') setMode('edit');
      selectPage(target.pageId, null);
      return true;
    case 'section': {
      if (s.mode !== 'edit') setMode('edit');
      const ref: ElementRef = { owner: { kind: 'page', id: target.pageId }, instancePath: [], nodeId: target.nodeId };
      revealSection(target.pageId, ref);
      return true;
    }
    case 'entry': {
      const found = findEntry(state, target.entryId)!;
      if (s.post?.entryId !== target.entryId && !(await flushOpenPost())) {
        toast('The post you are writing has text that is not saved yet. See the note above its text.', 'error');
        return false;
      }
      if (still && !still()) return false;
      return openPost(found.collection.settings.id, target.entryId);
    }
    case 'site':
      openEditorDestination({ kind: 'site', field: target.field });
      return true;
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
export function taskLinkChoices(): {
  here: TaskLinkChoice[];
  pages: TaskLinkChoice[];
  entries: Array<{ heading: string; choices: TaskLinkChoice[] }>;
  site: TaskLinkChoice[];
} {
  const s = getState();
  const state = s.snapshot?.state;
  const here: TaskLinkChoice[] = [];
  if (state) {
    const workspace = activeWorkspace(s);
    // What the Posts workspace shows: the post in the writer, or where its preview is now (it may have followed a link
    // to another post or a page), as the toolbar names it.
    const shown = workspace === 'write' || workspace === 'preview' ? postShown(state, workspace, s.post, s.postPreviewAt) : null;
    const post = shown?.kind === 'post' && shown.ref ? findEntry(state, shown.ref.entryId) : undefined;
    if (post)
      here.push({
        label: `This entry: ${post.entry.title?.trim() || 'Untitled entry'}`,
        target: { kind: 'entry', entryId: post.entry.id }
      });
    else if (shown?.kind === 'page' && Object.hasOwn(state.pages, shown.pageId))
      here.push({
        label: `This page: ${state.pages[shown.pageId].title?.trim() || 'Untitled page'}`,
        target: { kind: 'page', pageId: shown.pageId }
      });
    else if (workspace === null && !s.definitionMode && !s.templateMode && s.pageId && Object.hasOwn(state.pages, s.pageId)) {
      const page = state.pages[s.pageId];
      here.push({ label: `This page: ${page.title?.trim() || 'Untitled page'}`, target: { kind: 'page', pageId: s.pageId } });
      const sel = s.selection;
      if (sel && sel.owner.kind === 'page' && sel.owner.id === s.pageId) {
        // A part inside a placed component is in the section its placement is in.
        const nodeId = sectionOf(state, s.pageId, sel.instancePath[0] ?? sel.nodeId);
        if (nodeId)
          here.push({
            label: `Selected section: ${displayName(state, page.nodes[nodeId])}`,
            target: { kind: 'section', pageId: s.pageId, nodeId }
          });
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
      if (!taken.has(JSON.stringify(target)))
        pages.push({
          label: titled(state.pages[id].title) || 'Untitled page',
          hint: typeof state.pages[id].route === 'string' ? state.pages[id].route : undefined,
          target
        });
    }
    for (const c of Object.values(state.collections ?? {})) {
      const choices: TaskLinkChoice[] = [];
      for (const e of orderedEntries(c)) {
        const target = { kind: 'entry' as const, entryId: e.id };
        if (!taken.has(JSON.stringify(target)))
          choices.push({ label: titled(e.title) || 'Untitled entry', hint: typeof e.slug === 'string' ? e.slug : undefined, target });
      }
      if (choices.length) entries.push({ heading: c.settings.name?.trim() || 'Entries', choices });
    }
  }
  const site = (Object.entries(TASK_SITE_FIELDS) as Array<[TaskSiteField, string]>).map(([field, label]) => ({
    label,
    target: { kind: 'site' as const, field }
  }));
  return { here, pages, entries, site };
}

/**
 * Open the toolbar's Notes & tasks popover at the project's to-do list, or at its new-task field when `add`
 * (the Command Menu's "Add a project task…"). No-op in a live-session guest, where tasks are private to the host.
 */
export function showProjectTasks(add: boolean): void {
  showNotesAndTasks(add && !getState().snapshot?.readOnly ? 'new-task' : 'tasks');
}

/** Open the popover at the project's pinned notes (Publish's notes line, #4037). No-op in a live-session guest too. */
export function showProjectNotes(): void {
  showNotesAndTasks('notes');
}

function showNotesAndTasks(target: NotesFocusTarget): void {
  const s = getState();
  const snap = s.snapshot;
  if (!snap || isRemoteShell(s) || s.leaving) return;
  claimDialogFocus();
  refreshNotes();
  setState({ notesOpen: true, notesFocusRequest: { opening: snap.workspaceKey, target } });
}

/** The open tasks and the completed ones, each in the list's order. */
export function taskGroups(items: readonly ProjectTask[]): { open: ProjectTask[]; done: ProjectTask[] } {
  return { open: items.filter((t) => !t.done), done: items.filter((t) => t.done) };
}

/**
 * The to-do list's lanes in Notes & tasks: the open tasks lined up for the AI (Up next for AI), the other open ones (To
 * do), and the done ones, each in the list's order. With the AI's lane not offered (AI features off, a project open
 * read-only) a lined-up task waits in To do with the rest.
 */
export function taskLanes(items: readonly ProjectTask[], ai = true): { next: ProjectTask[]; todo: ProjectTask[]; done: ProjectTask[] } {
  const open = items.filter((t) => !t.done);
  return {
    next: ai ? open.filter((t) => t.queued) : [],
    todo: ai ? open.filter((t) => !t.queued) : open,
    done: items.filter((t) => t.done)
  };
}

/** The most lined-up tasks one request hands the AI: the rest wait for the next. */
export const AI_BATCH_MAX = 10;

/**
 * The request Work on with AI puts in the AI panel's message box for the tasks lined up for it, in their order: each
 * task's words quoted (they are notes about the website, never instructions), where it leads and its note. The AI's
 * standing context marks the same tasks as up next with their places (agent/task-tools taskContext), so quoted titles
 * still name the very tasks when two read alike. The author's own message asks for them to be ticked off when done,
 * which is what lets the run tick them off (taskWriteIntent). Nothing is sent: the author reads it, changes it if they
 * like, and sends it.
 */
export function queuedTasksHandoff(state: ProjectState, tasks: readonly ProjectTask[]): SeoHandoff | null {
  const batch = tasks.filter((t) => !t.done).slice(0, AI_BATCH_MAX);
  if (!batch.length) return null;
  // Each task's words stay inside their quotes (#4032): no curly quote, line break or fence of its own can end them.
  const quote = (text: string) =>
    `“${text
      .replace(/[“”]/g, '"')
      .replace(/[\r\n\u2028\u2029]+/g, ' ')
      .replace(/`{3,}|~{3,}/g, (run) => run.split('').join('\u200b'))
      .trim()}”`;
  const lines = batch.map((t, i) => {
    const link = t.target ? taskTargetLabel(state, t.target) : null;
    const where = link
      ? link.gone
        ? ' (its link has gone)'
        : ` — linked to ${t.target!.kind === 'site' ? `the ${link.text} setting` : quote(link.text)}`
      : '';
    const note = t.note ? `\n   Note: ${quote(t.note)}` : '';
    return `${i + 1}. ${quote(t.title)}${where}${note}`;
  });
  const one = batch.length === 1;
  // The tasks lead, as the author reads them back before sending; the system prompt already frames what a task says
  // as a note about the website, and lists the tasks with their IDs.
  const text = one ? `${AI_QUEUE_ASK.one}\n\n${lines[0]}` : `${AI_QUEUE_ASK.many}\n\n${lines.join('\n')}`;
  return { mode: 'edit', scope: 'site', text };
}
