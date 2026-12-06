/**
 * The editor's content security policy. A built editor (app://editor) gets it as a response header from the main
 * process (main/editor-security.ts) and as a meta tag in its index.html; the development server's editor gets only the
 * meta tag, with the dev server's own hot-reload connection allowed (#3873).
 */
const DIRECTIVES: ReadonlyArray<readonly [string, string]> = [
  ['default-src', "'self'"],
  ['script-src', "'self'"],
  ['style-src', "'self' 'unsafe-inline'"],
  ['img-src', "'self' data: blob: http://127.0.0.1:* https://cdn.shopify.com"],
  ['media-src', 'http://127.0.0.1:*'],
  ['frame-src', 'http://127.0.0.1:*'],
  ['connect-src', "'self'"],
  ['font-src', "'self' data:"]
];

/** What only the development server's editor may reach: Vite's hot reload, on localhost. */
const DEV_CONNECT = 'ws://localhost:* http://localhost:*';

/** The editor's policy: a built editor's when `dev` is false, the development server's when it is true. */
export function editorCsp(dev: boolean): string {
  return DIRECTIVES.map(([name, value]) => `${name} ${name === 'connect-src' && dev ? `${value} ${DEV_CONNECT}` : value}`).join('; ');
}

/** `html` with the editor's policy as the first thing in its head, before anything it could govern. */
export function withEditorCsp(html: string, dev: boolean): string {
  const meta = `<meta http-equiv="Content-Security-Policy" content="${editorCsp(dev)}" />`;
  if (!/<head[^>]*>/i.test(html)) throw new Error('The editor page has no <head> for its content security policy');
  return html.replace(/<head[^>]*>/i, (head) => `${head}\n    ${meta}`);
}

/**
 * The Vite plugin that puts the policy at the top of the editor's page (electron.vite.config.ts): the built editor's
 * policy in a build, which has no dev server to reach, and the development server's in development.
 */
export function editorCspPlugin() {
  return {
    name: 'siteorigin-editor-csp',
    transformIndexHtml: { order: 'pre' as const, handler: (html: string, ctx: { server?: unknown }) => withEditorCsp(html, !!ctx.server) }
  };
}
