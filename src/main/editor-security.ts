/**
 * What the editor window and its session may do beyond showing the editor (#3873): no <webview> is ever attached, no
 * permission is granted or reported as granted but writing to the clipboard, nothing is downloaded, and every page
 * of the built editor (app://editor) comes with its content security policy as a response header, which a meta tag
 * in the page cannot loosen.
 */
import type { Session, WebContents } from 'electron';
import { editorCsp } from '@shared/editor-csp';

/** The one permission the editor's session grants: writing to the clipboard (the many Copy buttons). */
export function editorPermissionAllowed(permission: string): boolean {
  return permission === 'clipboard-sanitized-write';
}

/** Deny every permission request and check but the clipboard write, and every download, in the editor's session. */
export function hardenEditorSession(ses: Pick<Session, 'setPermissionRequestHandler' | 'setPermissionCheckHandler' | 'on'>): void {
  ses.setPermissionRequestHandler((_wc, permission, done) => done(editorPermissionAllowed(permission)));
  ses.setPermissionCheckHandler((_wc, permission) => editorPermissionAllowed(permission));
  ses.on('will-download', (e) => e.preventDefault());
}

/** No <webview> is attached to `contents`: refused before it attaches, when it still can be. */
export function blockWebviews(contents: Pick<WebContents, 'on'>): void {
  contents.on('will-attach-webview', (e) => e.preventDefault());
}

/** `res`, a file of the built editor, with the built editor's content security policy as a header. */
export function withEditorHeaders(res: Response): Response {
  const headers = new Headers(res.headers);
  headers.set('Content-Security-Policy', editorCsp(false));
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}
