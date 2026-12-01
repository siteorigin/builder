/**
 * What the editor puts in front of its page: the SEO view (#700) or the Posts workspace (#578), each over the canvas,
 * which stays loaded underneath. Plain functions over the editor's state, so every reader asks the same question.
 */
import { postWorkspace, type PostRef } from './posts';

/**
 * The workspace held in the centre (#2886), its own state apart from the sidebar: whether the sidebar shows, and which
 * list, never changes it. Opening the SEO or Posts list enters its workspace, another list leaves it, and hiding the
 * sidebar keeps it (store setState).
 */
export type CentreWorkspace = 'seo' | 'posts';

/** The workspace a sidebar list belongs to: SEO's and Posts' own, none for another list. */
export const workspaceFor = (tab: string | null | undefined): CentreWorkspace | null => (tab === 'seo' || tab === 'posts' ? tab : null);

/**
 * seo: the SEO view, over the canvas whatever it shows (a page, a post's preview), whether or not the sidebar shows its list.
 * write / preview: the Posts workspace (see postWorkspace). Null while the editor shows its page.
 */
export type Workspace = 'seo' | 'write' | 'preview' | null;

export function activeWorkspace(s: { workspace: string | null; postView: 'write' | 'preview'; mode: 'edit' | 'preview'; post: PostRef | null }): Workspace {
  return s.workspace === 'seo' ? 'seo' : postWorkspace(s);
}

/**
 * Whether the canvas is out of sight under a workspace: nothing on it is selected, changed, copied or stepped through
 * by a key until it shows again. A post's preview is on the canvas, so it is not.
 */
export const canvasCovered = (w: Workspace): boolean => w === 'seo' || w === 'write';

/**
 * Whether the rail's Site styles button, pressed now, puts Site styles away: only while they show beside the page.
 * Beside a workspace over the canvas, it brings the page back instead (see openSiteStyles).
 */
export const stylesShortcutCloses = (s: Parameters<typeof activeWorkspace>[0] & { dockOpen: boolean; rightTab: string }): boolean =>
  s.dockOpen && s.rightTab === 'styles' && !canvasCovered(activeWorkspace(s));

/** The sidebar panel showing before the SEO view opened, which leaving it brings back. */
let panelBeforeSeo: string = 'pages';
export const rememberPanelBeforeSeo = (from: string) => {
  if (from !== 'seo') panelBeforeSeo = from;
};
export const panelAfterSeo = () => panelBeforeSeo;
