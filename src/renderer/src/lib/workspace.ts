/**
 * What the editor puts in front of its page: the SEO view (#700), Site settings (#2894) or the Posts workspace (#578),
 * each over the canvas, which stays loaded underneath. Plain functions over the editor's state, so every reader asks the same question.
 */
import { postWorkspace, type PostRef } from './post-view';

/**
 * The workspace held in the centre (#2886), its own state apart from the sidebar: whether the sidebar shows, and which
 * list, never changes it. Opening the SEO or Posts list enters its workspace, another list leaves it, and hiding the
 * sidebar keeps it (store setState).
 */
export type CentreWorkspace = 'seo' | 'site' | 'posts';

/** The workspace a sidebar list belongs to: SEO's, Site settings' and Posts' own, none for another list. */
export const workspaceFor = (tab: string | null | undefined): CentreWorkspace | null =>
  tab === 'seo' || tab === 'site' || tab === 'posts' ? tab : null;

/**
 * seo: the SEO view, over the canvas whatever it shows (a page, a post's preview), whether or not the sidebar shows its list.
 * site: Site settings (#2894), over the canvas the same way. write / preview: the Posts workspace (see postWorkspace).
 * Null while the editor shows its page.
 */
export type Workspace = 'seo' | 'site' | 'write' | 'preview' | null;

export function activeWorkspace(s: {
  workspace: string | null;
  postView: 'write' | 'preview';
  mode: 'edit' | 'preview';
  post: PostRef | null;
}): Workspace {
  return s.workspace === 'seo' || s.workspace === 'site' ? s.workspace : postWorkspace(s);
}

/**
 * Whether the canvas is out of sight under a workspace: nothing on it is selected, changed, copied or stepped through
 * by a key until it shows again. A post's preview is on the canvas, so it is not.
 */
export const canvasCovered = (w: Workspace): boolean => w === 'seo' || w === 'site' || w === 'write';

/**
 * Whether the dock steps aside for a workspace (#2899): the SEO view and Site settings, which have nothing for it to
 * inspect. The post writer's details are in it (#5309), so it stays for the writer.
 */
export const dockStepsAsideFor = (w: Workspace): boolean => w === 'seo' || w === 'site';

type RailState = Parameters<typeof activeWorkspace>[0] & { leftTab: string | null };

/**
 * The rail's one selected item (#2893): the workspace that fills the centre, whether or not its list shows (a post's
 * preview is Content's; SEO and Site settings are their own), else the view whose list is open.
 */
export function railSelection(s: RailState): string | null {
  const centre = activeWorkspace(s);
  return centre === 'seo' || centre === 'site' ? centre : centre ? 'posts' : s.leftTab;
}

/** What ends a post's preview: it stays on the canvas past its list, so leaving it has to be said. */
const previewEnded = (s: RailState): { postView?: 'write' } => (postWorkspace(s) === 'preview' ? { postView: 'write' } : {});

/**
 * Choosing a sidebar view by name. A page tool brings the page back from any workspace: the store lets the held one go
 * (see CentreWorkspace), and a post's preview, on the canvas or under the SEO view, ends here.
 */
export const viewChoice = <T extends string>(s: RailState, id: T) => ({ leftTab: id, ...(workspaceFor(id) ? {} : previewEnded(s)) });

/**
 * What pressing a view's rail button changes: its open list is hidden, leaving the workspace it belongs to; otherwise
 * the view is chosen. A page tool with a workspace still in front of it is chosen, never hidden.
 */
export function railPress<T extends string>(s: RailState, id: T): { leftTab: T | null; workspace?: null; postView?: 'write' } {
  const own = workspaceFor(id);
  if (s.leftTab !== id || (!own && activeWorkspace(s))) return viewChoice(s, id);
  return { leftTab: null, ...(own ? { workspace: null } : {}), ...(own === 'posts' ? previewEnded(s) : {}) };
}

/** The sidebar panel showing before the SEO view or Site settings opened, which leaving it brings back. */
const panelBefore: Record<'seo' | 'site', string> = { seo: 'pages', site: 'pages' };
/**
 * Remember where leaving `w` goes back to: the panel it was opened from. Coming back to it from the other one, which was
 * opened from `w`, keeps what it had, so leaving each in turn never sends the author back and forth between the two.
 */
export const rememberPanelBefore = (w: 'seo' | 'site', from: string) => {
  const other = w === 'seo' ? 'site' : 'seo';
  if (from === w || (from === other && panelBefore[other] === w)) return;
  panelBefore[w] = from;
};
export const panelAfter = (w: 'seo' | 'site') => panelBefore[w];
export const panelAfterSeo = () => panelAfter('seo');

const WORKSPACE_NAMES: Record<CentreWorkspace, string> = { seo: 'SEO', site: 'Site settings', posts: 'Content' };
/**
 * Where leaving `w` returns to, as its Close says it: the workspace it was opened from (Site settings opened from the
 * SEO view goes back to SEO), else the page.
 */
export function closeDestination(w: 'seo' | 'site'): string {
  return `Back to ${closeTarget(w)}`;
}

/** What leaving `w` returns to, by name ("SEO", "the page"), for what says where its Close or Escape goes. */
export function closeTarget(w: 'seo' | 'site'): string {
  const to = workspaceFor(panelAfter(w));
  return to && to !== w ? WORKSPACE_NAMES[to] : 'the page';
}

/**
 * Whether the sidebar gives its width to the Table view (#5308): while Content's main area shows a collection's entries
 * as a table, the sidebar's list of the same entries is put away, still mounted and as it was, and comes back with List,
 * an entry opened, Content's collections, another sidebar view or another workspace. Asked for again (its rail button,
 * the sidebar's shortcut), it shows beside the table until the table is next shown (sidebarBesideTable).
 */
export function entryTableTakesSidebar(s: {
  entryTableShown: string | null;
  snapshot: { workspaceKey: string } | null;
  leftTab: string | null;
  post: PostRef | null;
  contentIndex: boolean;
  workspace: string | null;
  postView: 'write' | 'preview';
  mode: 'edit' | 'preview';
}): boolean {
  return (
    !!s.snapshot &&
    s.entryTableShown === s.snapshot.workspaceKey &&
    s.leftTab === 'posts' &&
    !s.post &&
    !s.contentIndex &&
    activeWorkspace(s) === 'write'
  );
}

/** The sidebar asked for while the Table view has put it away: it shows again beside the table, until that is next shown. */
export const sidebarBesideTable = { entryTableShown: null };
