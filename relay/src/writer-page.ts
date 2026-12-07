import { escapeHtml } from '../../src/shared/status-page';
import { textResponse } from './http';

/**
 * The browser writer's page (relay/writer/): what a contributor's link opens on the mailbox origin, `w.<relay host>`.
 * A writer claims the link on this device, writes the entry its brief asks for, attaches photos and sends the draft,
 * sealed for the site's owner, to the owner's mailbox on this same origin. Nothing on the page comes from anywhere
 * else: its script, its styles and the mark are the Worker's own files (WRITER_FILES), its only requests are to the
 * mailbox API beside it, and its pictures are the writer's own files, shown from blob: addresses.
 *
 * The page is the same for every well-formed mailbox ID, so it never says which mailboxes exist; its script reads the
 * link's secret from the fragment, which the browser never sends here, and takes it out of the address bar first.
 */

/** The writer's own files, by the path its page loads each from on the mailbox origin. */
export const WRITER_FILES: Record<string, string> = {
  '/_writer/writer.js': 'writer.js',
  '/_writer/writer.css': 'writer.css',
  '/_writer/mark.svg': 'mark.svg'
};

/**
 * What the page may do: run its own script and styles, show its own mark and the writer's pictures (blob:), and talk
 * to its own origin, which is the mailbox API. No inline script or style, no frame, no form submission, no other
 * origin; Trusted Types refuses every HTML-from-a-string sink, so nothing a draft holds can become markup.
 */
export const WRITER_CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' blob:",
  "connect-src 'self'",
  "worker-src 'none'",
  "frame-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
  "require-trusted-types-for 'script'",
  "trusted-types 'none'"
].join('; ');

export function writerPage(request: Request, mailboxId: string): Response {
  if (request.method !== 'GET' && request.method !== 'HEAD') return textResponse(405, 'Not allowed.', { allow: 'GET, HEAD' });
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="robots" content="noindex">
<meta name="color-scheme" content="light dark">
<title>Write for a site</title>
<link rel="icon" href="/_writer/mark.svg" type="image/svg+xml">
<link rel="stylesheet" href="/_writer/writer.css">
<script type="module" src="/_writer/writer.js"></script>
</head>
<body>
<main class="app" id="writer" tabindex="-1" data-mailbox-id="${escapeHtml(mailboxId)}">
<noscript><p class="noscript">This page needs JavaScript to open a contributor link.</p></noscript>
</main>
</body>
</html>
`;
  return new Response(request.method === 'HEAD' ? null : html, {
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'content-security-policy': WRITER_CSP,
      'cross-origin-opener-policy': 'same-origin',
      'referrer-policy': 'no-referrer',
      'x-content-type-options': 'nosniff'
    }
  });
}
