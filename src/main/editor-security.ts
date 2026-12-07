/**
 * What the editor window and its session may do beyond showing the editor (#3873): no <webview> is ever attached, no
 * permission is granted or reported as granted but the few the editor needs (editorPermissionAllowed), nothing is
 * downloaded, and every page of the built editor (app://editor) comes with its content security policy as a response
 * header, which a meta tag in the page cannot loosen.
 */
import type { Session, WebContents } from 'electron';
import { editorCsp } from '@shared/editor-csp';
import { isEditorWorkerScript } from '@shared/editor-workers';

/**
 * What asks for a permission: the page's address, and whether it is a window's own page rather than a frame in it. For
 * the microphone or camera, what it asks for: `mediaTypes` in a request, `mediaType` in a check.
 */
export interface PermissionAsker {
  requestingUrl?: string;
  isMainFrame?: boolean;
  mediaTypes?: readonly string[];
  mediaType?: string;
}

/** Whether `asker` asks for the microphone alone: never the camera, the screen, or media it does not name. */
const audioOnly = (asker: PermissionAsker) =>
  asker.mediaTypes ? asker.mediaTypes.length > 0 && asker.mediaTypes.every((t) => t === 'audio') : asker.mediaType === 'audio';

/**
 * What the editor's session grants (`isEditor` says which addresses are the editor's), to the editor's own page alone:
 * - writing to the clipboard (the many Copy buttons);
 * - reaching this computer's own addresses (Chromium's Local Network Access): the editor shows the preview server's
 *   page, pictures and video from 127.0.0.1, and the preview frame's first load is the editor's request;
 * - the microphone, alone, while a dictation holds it (`dictating`, #4535): on-device dictation hears it and nothing
 *   else does, so a capture that starts after its dictation was stopped is refused.
 * Nothing else, and nothing to anything else: not to a frame in the editor (a video player in the preview), not to a
 * worker, and not to anything asking with no page to name (a service worker), whose check would otherwise be granted.
 */
export function editorPermissionAllowed(
  permission: string,
  asker: PermissionAsker,
  isEditor: (url: string) => boolean,
  dictating: () => boolean = () => false
): boolean {
  if (permission === 'media') {
    if (!audioOnly(asker) || !dictating()) return false;
  } else if (permission !== 'clipboard-sanitized-write' && permission !== 'loopback-network') return false;
  return asker.isMainFrame === true && !!asker.requestingUrl && isEditor(asker.requestingUrl);
}

/** Deny every permission request and check but editorPermissionAllowed's, and every download, in the editor's session. */
export function hardenEditorSession(
  ses: Pick<Session, 'setPermissionRequestHandler' | 'setPermissionCheckHandler' | 'on'>,
  isEditor: (url: string) => boolean,
  dictating?: () => boolean
): void {
  ses.setPermissionRequestHandler((_wc, permission, done, details) =>
    done(editorPermissionAllowed(permission, details as PermissionAsker, isEditor, dictating))
  );
  ses.setPermissionCheckHandler((_wc, permission, _origin, details) =>
    editorPermissionAllowed(permission, details as PermissionAsker, isEditor, dictating)
  );
  ses.on('will-download', (e) => e.preventDefault());
}

/** No <webview> is attached to `contents`: refused before it attaches, when it still can be. */
export function blockWebviews(contents: Pick<WebContents, 'on'>): void {
  contents.on('will-attach-webview', (e) => e.preventDefault());
}

/**
 * `res`, a file of the built editor at `path`, with the built editor's content security policy as a header when it is
 * a page or a worker's script (a worker runs under the policy its own script comes with, not its page's: #4277); any
 * other file is left exactly as it was fetched.
 */
export function withEditorHeaders(res: Response, path: string): Response {
  if (!/\.html?$/i.test(path) && !isEditorWorkerScript(path)) return res;
  const headers = new Headers(res.headers);
  headers.set('Content-Security-Policy', editorCsp(false));
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}
