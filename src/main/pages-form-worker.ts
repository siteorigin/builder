/**
 * A static website's built-in forms on Cloudflare Pages (#5509): the site's form handler (generator/builtin-forms.ts) as
 * the website's `_worker.js`, with a `_routes.json` that has Pages run it for the handler's address alone. Written into
 * the built website once its pages are checked, when it is published to a Pages project or exported for one, and only
 * while the website places a built-in form. With Password protected on, the password check is the worker instead, with
 * the handler inside it (password-gate-worker.ts protectPagesSite), and there is no `_routes.json`: Pages runs the check
 * for every request.
 */
import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import { builtinFormPath, pagesFormRoutesJson, pagesFormWorkerJs } from '@generator/builtin-forms';
import { BUILTIN_FORM_ROUTE } from '@shared/form-contract';
import { PAGES_GATE_FILE, PAGES_SERVER_FILES } from './password-gate-worker';

/** The file at the root of a static website that tells Cloudflare Pages which addresses run its `_worker.js`. */
export const PAGES_ROUTES_FILE = '_routes.json';

/** The longest address Cloudflare Pages takes in a `_routes.json` rule. */
const ROUTE_MAX = 100;

/** Why the form handler could not be added: said to the author, and nothing is delivered. */
export class PagesFormsBuildError extends Error {}

/**
 * Throws PagesFormsBuildError when the static website built in `out` has a page or file of its own at the handler's
 * address, which the handler would take the place of on Cloudflare Pages.
 */
export async function checkPagesFormsAddress(out: string): Promise<void> {
  const at = join(out, ...BUILTIN_FORM_ROUTE.split('/').filter(Boolean));
  // A folder there is no page of its own (its files, at addresses below, are served as ever), unless it has an index.
  for (const file of [at, `${at}.html`, join(at, 'index.html')])
    if (!((await fs.lstat(file).catch(() => null))?.isDirectory() ?? true))
      throw new PagesFormsBuildError(
        `The website has a page or file of its own at ${BUILTIN_FORM_ROUTE}, the address its forms send to on Cloudflare Pages, so nothing was delivered. Move it to another address, then try again.`
      );
}

/**
 * Put the site's form handler in front of its address in the static website built in `out` (its pages at its root),
 * for a website published under `base`. Throws PagesFormsBuildError when the website already has a file Pages would run
 * or route by in its place, a page or file at the handler's address, or an address too long for Pages to route.
 */
export async function addPagesForms(out: string, base: string): Promise<void> {
  for (const name of PAGES_SERVER_FILES)
    if (await fs.lstat(join(out, name)).catch(() => null))
      throw new PagesFormsBuildError(
        `The website has its own ${name} (in static/), which Cloudflare Pages would run or route by in place of the site’s form handler, so nothing was delivered. Remove it from static/, then try again.`
      );
  await checkPagesFormsAddress(out);
  if (builtinFormPath(base).length > ROUTE_MAX)
    throw new PagesFormsBuildError(
      `The website’s address under its Public URL is too long for Cloudflare Pages to run its form handler there, so nothing was delivered. Publish it at a shorter address, then try again.`
    );
  await fs.writeFile(join(out, PAGES_GATE_FILE), pagesFormWorkerJs(base));
  await fs.writeFile(join(out, PAGES_ROUTES_FILE), pagesFormRoutesJson(base));
}
