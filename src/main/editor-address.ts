/** Where the editor window loads from when there is no dev server: the packaged editor. */
export const PACKAGED_EDITOR_URL = 'app://editor/index.html';

/**
 * The dev server the editor comes from, or undefined when it comes from the build: only in unpackaged builds, and
 * only when `ELECTRON_RENDERER_URL` names one. An empty value (as the live publish check sets) means no dev server.
 */
export function devServerUrl(packaged: boolean, rendererUrl: string | undefined): string | undefined {
  return !packaged && rendererUrl ? rendererUrl : undefined;
}

/** The editor's address: the dev server in development, otherwise the packaged editor. */
export function editorAddress(devUrl: string | undefined): string {
  return devUrl || PACKAGED_EDITOR_URL;
}
