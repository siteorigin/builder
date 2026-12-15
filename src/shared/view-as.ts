/**
 * View as (#5206): an author's preview of the editor as someone the site is handed to sees it, on this computer, for
 * this opening of the project only. Client is the editor of a project handed to a client with its design locked (#2403), so its
 * design is protected; Copy editor is a live session's copy editor's (#1318), who changes only the words and pictures the grant
 * names. The preview never changes the project's own setting (ProjectManifest.editingMode), its permissions or any live
 * session: it only holds the editor, and the edits it sends, to that role's rules. Leaving it, closing the project or
 * reloading the window gives the author their own editor back.
 */

/** The roles an author can view the editor as. */
export const VIEW_AS_ROLES = ['content', 'copy-editor'] as const;
export type ViewAsRole = (typeof VIEW_AS_ROLES)[number];

/** Each role's name, as the View as menu and the preview's band say it. */
export const VIEW_AS_LABELS: Readonly<Record<ViewAsRole, string>> = {
  content: 'Client',
  'copy-editor': 'Copy editor'
};

export const isViewAsRole = (value: unknown): value is ViewAsRole => (VIEW_AS_ROLES as readonly unknown[]).includes(value);
