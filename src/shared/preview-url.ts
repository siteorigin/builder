/** Pure helper for Open in browser (#3775), shared so the unit tests reach it without the renderer. */
/** The preview's address in a browser: the server's origin and the page shown, or null while the preview is not running. */
export function previewBrowserUrl(runtimeUrl: string | null, shown: string): string | null {
  if (!runtimeUrl) return null;
  return runtimeUrl.replace(/\/+$/, '') + (shown.startsWith('/') ? shown : '/' + shown);
}
