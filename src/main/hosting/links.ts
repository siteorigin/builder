/**
 * The hosting links a project folder already holds (#4561): `.vercel/project.json` (Vercel's `vercel link`),
 * `.netlify/state.json` (Netlify's `netlify link`) and `wrangler.toml`/`.json`/`.jsonc` (Cloudflare's Wrangler). Publish
 * offers each as a target to choose, checked against the accounts connected here first: a file is only ever a hint,
 * and the site chosen is the one the host lists, chosen the way any listed site is (so what it serves is asked about).
 *
 * Each file is read from the project's root alone, never through a link and never past a small size, and only the few
 * fields that name a target are taken from it: a file that can't be read or doesn't name one is passed over.
 */
import type {
  HostingAccount,
  HostingLinkFile,
  HostingLinkHint,
  HostingPublishMode,
  HostingSite,
  HostingTarget,
  HostingTargetKind
} from '@shared/hosting';
import { HOSTING_LINK_FILES, hostingKindTakes, type HostingDetectedLink, type HostingLinkState } from '@shared/hosting';
import { promises as fs } from 'node:fs';
import { dirname } from 'node:path';
import { parse as parseToml } from 'smol-toml';
import { safeJoin } from '../project/fsutil';
import { readRegularBytes } from '../regular-file';
import { opaqueOk } from '../remote/binding';

/** The most a link file is read to: the command lines write a few lines, and a Wrangler file is rarely more than a page. */
export const HOSTING_LINK_MAX_BYTES = 256 * 1024;

/** A field that names something at a host: text on one line, of a sensible length. */
const named = (v: unknown): string | undefined => (opaqueOk(v) && v.trim() === v ? v : undefined);

/**
 * JSON with comments and trailing commas (JSONC, as Wrangler reads `wrangler.json` and `wrangler.jsonc`), parsed. Its
 * comments, and a comma before a closing bracket, are taken out wherever they are outside a string, then the rest is
 * parsed as JSON: a comment never closed, like any JSON that doesn't parse, throws.
 */
export function parseJsonc(text: string): unknown {
  let out = '';
  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '"') {
      // A string, as it is: up to its closing quote, past escaped ones.
      let j = i + 1;
      while (j < text.length && text[j] !== '"') j += text[j] === '\\' ? 2 : 1;
      out += text.slice(i, j + 1);
      i = j + 1;
    } else if (ch === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++;
    } else if (ch === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      if (end < 0) throw new SyntaxError('A comment is never closed.');
      i = end + 2;
      out += ' ';
    } else if (ch === ',' && /^\s*[}\]]/.test(trailing(text, i + 1))) {
      // A trailing comma: dropped, comments after it included.
      i++;
    } else {
      out += ch;
      i++;
    }
  }
  return JSON.parse(out);
}

/** What follows position `i` of JSONC text, its comments taken out: enough to tell whether a comma before it trails. */
function trailing(text: string, i: number): string {
  for (;;) {
    while (i < text.length && /\s/.test(text[i]!)) i++;
    if (text.startsWith('//', i)) {
      const end = text.indexOf('\n', i);
      i = end < 0 ? text.length : end;
    } else if (text.startsWith('/*', i)) {
      const end = text.indexOf('*/', i + 2);
      i = end < 0 ? text.length : end + 2;
    } else return text.slice(i, i + 1);
  }
}

/** What one link file's text names, or null when it names no target. */
export function linkHintOf(file: HostingLinkFile, text: string): HostingLinkHint | null {
  let data: Record<string, unknown>;
  try {
    // TOML parsed whole, so only its top level's keys are read, never an environment's (`[env.staging]`) or a string's lines.
    const parsed = file === 'wrangler.toml' ? parseToml(text) : file.startsWith('wrangler.') ? parseJsonc(text) : JSON.parse(text);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    data = parsed as Record<string, unknown>;
  } catch {
    return null;
  }
  if (file === '.vercel/project.json') {
    const siteId = named(data.projectId);
    if (!siteId) return null;
    const siteName = named(data.projectName);
    const accountId = named(data.orgId);
    return { provider: 'vercel', file, kind: 'site', siteId, ...(siteName ? { siteName } : {}), ...(accountId ? { accountId } : {}) };
  }
  if (file === '.netlify/state.json') {
    const siteId = named(data.siteId);
    return siteId ? { provider: 'netlify', file, kind: 'site', siteId } : null;
  }
  // Wrangler: a Pages project when it says where its built files are, a Worker otherwise. Cloudflare's ID for either is its name.
  const siteName = named(data.name);
  if (!siteName) return null;
  const accountId = named(data.account_id);
  const pages = typeof data.pages_build_output_dir === 'string';
  return {
    provider: 'cloudflare',
    file,
    kind: pages ? 'pages' : 'worker',
    siteId: siteName,
    siteName,
    ...(accountId ? { accountId } : {})
  };
}

/** The link files in the project folder `dir`, each as what it names, in HOSTING_LINK_FILES's order. */
export async function readHostingLinks(dir: string): Promise<HostingLinkHint[]> {
  const hints: HostingLinkHint[] = [];
  for (const file of HOSTING_LINK_FILES) {
    let text: string;
    try {
      // Within the project, never through a link (nor a folder that is one: `.vercel` linked to another package's), and
      // never more than a link file holds.
      const abs = safeJoin(dir, file);
      if (dirname(file) !== '.' && (await fs.lstat(dirname(abs))).isSymbolicLink()) continue;
      text = (await readRegularBytes(abs, HOSTING_LINK_MAX_BYTES)).toString('utf8').replace(/^\uFEFF/, '');
    } catch {
      continue;
    }
    const hint = linkHintOf(file, text);
    if (hint) hints.push(hint);
  }
  return hints;
}

/** One connection's listing at a provider, as hostingListSites gave it, or null when it could not be read. */
export interface HostingLinkListing {
  connectionId: string;
  accounts: HostingAccount[];
  sites: HostingSite[];
  partial?: boolean;
  /**
   * The kinds of target its sign-in could not list, for want of a permission (a Cloudflare sign-in that allows Pages
   * alone). An account's own refusal is in `accounts[].denied`, and counts for that account alone.
   */
  denied?: HostingTargetKind[];
}

/**
 * What a link comes to for a site published the way `mode` says, given every listing of its provider's connections
 * (`listings`, a null for one that failed): the sites it names, as targets to choose, and whether the file settles which.
 */
export function matchHostingLink(
  hint: HostingLinkHint,
  mode: HostingPublishMode,
  listings: (HostingLinkListing | null)[]
): HostingDetectedLink {
  const none = (state: HostingLinkState): HostingDetectedLink => ({ hint, state, targets: [] });
  if (!hostingKindTakes(hint.provider, hint.kind, mode)) return none('other-mode');
  if (!listings.length) return none('not-connected');
  const targets: HostingTarget[] = [];
  for (const listing of listings) {
    if (!listing) continue;
    for (const site of listing.sites) {
      if (site.kind !== hint.kind) continue;
      if (hint.siteId !== undefined ? site.id !== hint.siteId : site.name !== hint.siteName) continue;
      if (hint.accountId !== undefined && site.accountId !== hint.accountId) continue;
      const accountName = listing.accounts.find((a) => a.id === site.accountId)?.name;
      targets.push({
        provider: hint.provider,
        accountId: site.accountId,
        ...(accountName ? { accountName } : {}),
        kind: site.kind,
        siteId: site.id,
        siteName: site.name,
        mode,
        connectionId: listing.connectionId
      });
    }
  }
  // A listing that failed or was cut short may have the site unseen: checked again, it may be found. Else one that may
  // not list this kind (the sign-in's, or the account the file names) is said so: allowing it at the host finds it.
  // Only then is the site said to be missing.
  const denies = (l: HostingLinkListing): boolean =>
    !!l.denied?.includes(hint.kind) ||
    l.accounts.some((a) => a.denied?.includes(hint.kind) && (hint.accountId === undefined || a.id === hint.accountId));
  if (!targets.length)
    return none(!listings.every((l) => l && !l.partial) ? 'unchecked' : listings.some((l) => l && denies(l)) ? 'permission' : 'not-found');
  // One site, through one connection, in the account the file names (Netlify's site ID names its account): imported
  // as it is. Otherwise the author says which, or confirms the one found without the account the file left out.
  const settled = targets.length === 1 && (hint.provider === 'netlify' || hint.accountId !== undefined);
  return { hint, state: settled ? 'ready' : 'confirm', targets };
}
