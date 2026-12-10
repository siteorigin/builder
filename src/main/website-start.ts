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
import { decodeEntities } from '@shared/html-entities';

/** How much of the home page is read for the site's name: its title is in its head. */
const NAME_BYTES = 64 * 1024;
/** The longest site name suggested for the project. */
const MAX_NAME = 80;

/** What a home page's title calls the page itself, beside the site's name: never part of that name. */
const HOME_WORDS = String.raw`(?:home(?:\s*page)?|front\s*page|main\s*page|index|welcome)`;
/** Those a title starts with before the site's name (`Index: Architecture Studio` names its studio Index). */
const HOME_FIRST = String.raw`(?:home(?:\s*page)?|front\s*page|main\s*page|welcome)`;
/** The most of a title read for the page's own word: past a name's length, and short enough that no title stalls the match. */
const TITLE_READ = 400;
/**
 * What a title puts between the site's name and the page's: a bar, a colon, a dot or a chevron, or a dash of any length
 * or a slash with a space on the name's side (a dash inside a name, as in `Smart-Home`, joins words of the name).
 */
const MARKS = String.raw`[|:\u00b7\u2022\u00bb\u203a]`;
const DASHES = String.raw`[-\u2010-\u2015~/]`;
const HOME_AFTER = new RegExp(String.raw`(?:\s*${MARKS}|\s+${DASHES})+\s*${HOME_WORDS}\s*$`, 'i');
const HOME_BEFORE = new RegExp(String.raw`^\s*${HOME_FIRST}(?:\s*${MARKS}|\s*${DASHES}(?=\s))+\s*`, 'i');

/**
 * The site's name in a home page's title (#5311): the title without what it says of the page itself, at its end
 * (`Northwind Plumbing - Home`, `Northwind | Home page`) or its start (`Home | Northwind`), so the name doesn't carry the
 * page's own word into every page title. A title that is nothing but such a word stays as it is.
 */
export function siteNameOfTitle(whole: string): string {
  const title = [...whole].slice(0, TITLE_READ).join('');
  const name = title.replace(HOME_AFTER, '').trim();
  if (name && name !== title) return name;
  return title.replace(HOME_BEFORE, '').trim() || title;
}

/** The site's name as its home page's title gives it, or null when the start of the page names none. */
export function htmlSiteName(head: string): string | null {
  const text = head.replace(/<!--[^]*?(?:-->|$)/g, '');
  const m = /<title\b[^>]*>([^<]*)<\/title>/i.exec(text);
  if (!m) return null;
  const name = decodeEntities(m[1])
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return name ? [...siteNameOfTitle(name)].slice(0, MAX_NAME).join('').trim() : null;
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
  // A website in a ZIP file (#5391) is imported into a project, never started from.
  if (k.kind !== 'static-site' || k.zip || (await builderExport(path))) return null;
  const index = await staticSiteIndex(path);
  if (index === null) return null;
  const head = await readHead(join(path, index), NAME_BYTES).then(decodeHead, () => null);
  return { path, folder: basename(path), siteName: head ? htmlSiteName(head) : null };
}
