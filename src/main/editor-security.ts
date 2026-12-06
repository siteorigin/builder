/**
 * What the editor window and its session may do beyond showing the editor (#3873): no <webview> is ever attached, no
 * permission is granted or reported as granted but the few the editor needs (editorPermissionAllowed), nothing is
 * downloaded, and every page of the built editor (app://editor) comes with its content security policy as a response
 * header, which a meta tag in the page cannot loosen.
 */
import type { Session, WebContents } from 'electron';
import { editorCsp } from '@shared/editor-csp';
import { isLoopbackHost } from '@shared/local';

/** What asks for a permission: the page's address, and whether it is a window's own page rather than a frame in it. */
export interface PermissionAsker {
  requestingUrl?: string;
  isMainFrame?: boolean;
}

/** The permissions Chromium's Local Network Access asks for before a page reaches this computer's own addresses. */
const LOOPBACK_ACCESS = new Set(['loopback-network', 'local-network-access']);

/** `url` is an address on this computer (the preview server's), or a frame that has loaded nothing yet. */
function loopbackOrBlank(url: string): boolean {
  if (!url || url === 'about:blank') return true;
  try {
    const u = new URL(url);
    return (u.protocol === 'http:' || u.protocol === 'https:') && (u.hostname === 'localhost' || isLoopbackHost(u.hostname));
  } catch {
    return false;
  }
}

/**
 * What the editor's session grants (`isEditor` says which addresses are the editor's):
 * - writing to the clipboard (the many Copy buttons), to the editor's own page alone, never to a frame in it;
 * - reaching this computer's own addresses (Local Network Access), to the editor's page, which shows the preview
 *   server's page, pictures and video, and to a page already on this computer, or a frame not yet on any page (the
 *   preview's, as it starts loading); never to a page from elsewhere, such as a video player in the preview.
 * Nothing else: the local network beyond this computer included.
 */
export function editorPermissionAllowed(permission: string, asker: PermissionAsker, isEditor: (url: string) => boolean): boolean {
  const url = asker.requestingUrl ?? '';
  const editorPage = asker.isMainFrame === true && !!url && isEditor(url);
  if (permission === 'clipboard-sanitized-write') return editorPage;
  if (LOOPBACK_ACCESS.has(permission)) return editorPage || (asker.isMainFrame !== true && loopbackOrBlank(url));
  return false;
}

/** Deny every permission request and check but editorPermissionAllowed's, and every download, in the editor's session. */
export function hardenEditorSession(ses: Pick<Session, 'setPermissionRequestHandler' | 'setPermissionCheckHandler' | 'on'>, isEditor: (url: string) => boolean): void {
  ses.setPermissionRequestHandler((_wc, permission, done, details) => done(editorPermissionAllowed(permission, details, isEditor)));
  ses.setPermissionCheckHandler((_wc, permission, _origin, details) => editorPermissionAllowed(permission, details, isEditor));
  ses.on('will-download', (e) => e.preventDefault());
}

/** No <webview> is attached to `contents`: refused before it attaches, when it still can be. */
export function blockWebviews(contents: Pick<WebContents, 'on'>): void {
  contents.on('will-attach-webview', (e) => e.preventDefault());
}

/**
 * `res`, a file of the built editor at `path`, with the built editor's content security policy as a header when it is
 * a page; any other file is left exactly as it was fetched.
 */
export function withEditorHeaders(res: Response, path: string): Response {
  if (!path.toLowerCase().endsWith('.html')) return res;
  const headers = new Headers(res.headers);
  headers.set('Content-Security-Policy', editorCsp(false));
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}
