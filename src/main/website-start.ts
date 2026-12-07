/**
 * Starting a new project from a plain website's folder on Welcome (#4562): a folder chosen with Start from a website
 * folder…, or dropped on Welcome, that Import reads as a plain static website starts a new project, which opens on that
 * folder's import review, as one from a WordPress site does (wordpress-start.ts). The folder is only read: the project
 * is made elsewhere, and nothing in the folder changes. A website SiteOrigin Builder exported (its `_app` folder beside
 * its home page) is never one: it is the finished output of a project, which is opened instead.
 */
import { promises as fs } from 'node:fs';
import { basename, join } from 'node:path';
import type { WebsiteStart } from '@shared/api';
import { decodeHead, identifyImport, readHead, staticSiteIndex, type ImportKind } from './import-kind';
import { xmlText } from './wordpress-start';

/** How much of the home page is read for the site's name: its title is in its head. */
const NAME_BYTES = 64 * 1024;
/** The longest site name suggested for the project. */
const MAX_NAME = 80;

/** The site's name as its home page's title gives it, or null when the start of the page names none. */
export function htmlSiteName(head: string): string | null {
  const text = head.replace(/<!--[^]*?(?:-->|$)/g, '');
  const m = /<title\b[^>]*>([^<]*)<\/title>/i.exec(text);
  if (!m) return null;
  const name = xmlText(m[1])
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return name ? [...name].slice(0, MAX_NAME).join('').trim() : null;
}

/** Whether the folder at `path` holds a website SiteOrigin Builder exported (near-project.ts says so when it is opened). */
async function builderExport(path: string): Promise<boolean> {
  return fs.stat(join(path, '_app')).then(
    (s) => s.isDirectory(),
    () => false
  );
}

/**
 * The folder at `path` as a start for a new project, when Import reads it as a plain static website; null when it reads
 * it as anything else, or it is a website SiteOrigin Builder exported. Throws only when it can't be looked at, with the
 * system's own reason.
 */
export async function websiteStart(path: string, kind?: ImportKind): Promise<WebsiteStart | null> {
  const k = kind ?? (await identifyImport(path));
  if (k.kind !== 'static-site' || (await builderExport(path))) return null;
  const index = await staticSiteIndex(path);
  if (index === null) return null;
  const head = await readHead(join(path, index), NAME_BYTES).then(decodeHead, () => null);
  return { path, folder: basename(path), siteName: head ? htmlSiteName(head) : null };
}
