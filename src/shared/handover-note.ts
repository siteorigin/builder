/**
 * The client handover note (#2406): `siteorigin/handover.json`, a note the author leaves for whoever the project is
 * handed to (what to edit, how to connect AI, how to publish). Unlike the private brief it travels with the project:
 * the folder, Duplicate project, saved versions and editable project exports all carry it. It never reaches the
 * website. Its recipient sees it once, as a welcome card when the project first opens on their computer, and it stays
 * in Site settings' Project group (#2897). Absent while it is empty.
 */
import {
  HOSTING_KIND_LABELS,
  HOSTING_PROVIDER_KINDS,
  HOSTING_PROVIDER_LABELS,
  isHostingProvider,
  isHostingTargetKind,
  type HostingSite
} from './hosting';
import type { HandoverPublication, ProjectHandoverDoc } from './types';

/** Where the note is kept, relative to the project folder. */
export const HANDOVER_FILE = 'siteorigin/handover.json';

/** The note's text: '' for a project without one, or a document that holds no text. */
export function handoverNote(doc: Partial<ProjectHandoverDoc> | null | undefined): string {
  return typeof doc?.note === 'string' ? doc.note : '';
}

/** A public HTTPS address with nothing signed into it: no login, query or fragment. */
function publicAddress(v: unknown): v is string {
  // eslint-disable-next-line no-control-regex
  if (typeof v !== 'string' || v.length > 2048 || /[\u0000-\u0020\u007f]/.test(v)) return false;
  try {
    const u = new URL(v);
    return u.protocol === 'https:' && !u.username && !u.password && !!u.hostname && !u.search && !u.hash;
  } catch {
    return false;
  }
}

const isText = (v: unknown, max = 256): v is string =>
  typeof v === 'string' && v.length > 0 && v.length <= max && !/[\u0000-\u001f\u007f]/.test(v);

/** `v` as a handover note's record of where the site is published (#2655), or null when it is not one. Only its own fields. */
export function handoverPublicationOf(v: unknown): HandoverPublication | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const p = v as Record<string, unknown>;
  if (
    !isHostingProvider(p.provider) ||
    !isHostingTargetKind(p.kind) ||
    !HOSTING_PROVIDER_KINDS[p.provider].includes(p.kind) ||
    !isText(p.siteName)
  )
    return null;
  if (p.accountName !== undefined && !isText(p.accountName)) return null;
  if (p.url !== undefined && !publicAddress(p.url)) return null;
  if (p.deployIds !== undefined && (!Array.isArray(p.deployIds) || p.deployIds.length > 8 || !p.deployIds.every((id) => isText(id))))
    return null;
  const deployIds = [...new Set((p.deployIds ?? []) as string[])];
  return {
    provider: p.provider,
    kind: p.kind,
    siteName: p.siteName,
    ...(p.accountName ? { accountName: p.accountName as string } : {}),
    ...(p.url ? { url: p.url as string } : {}),
    ...(deployIds.length ? { deployIds } : {})
  };
}

/** Where the note says the site is published, or null. */
export function handoverPublication(doc: Partial<ProjectHandoverDoc> | null | undefined): HandoverPublication | null {
  return handoverPublicationOf(doc?.published);
}

/** One line for where the site is published: "Netlify, account Harbour Team, site harbour-pottery (https://…)". */
export function publicationSummary(p: HandoverPublication): string {
  const site = p.kind === 'site' ? 'site' : HOSTING_KIND_LABELS[p.kind];
  return `${HOSTING_PROVIDER_LABELS[p.provider]}${p.accountName ? `, account ${p.accountName}` : ''}, ${site} ${p.siteName}${p.url ? ` (${p.url})` : ''}`;
}

/**
 * The site `published` names among a host's `sites`, or null: by its kind and name, and by its account's name too when
 * both are known (`accountNames`: each account's name by ID). Names stand in for IDs, which a handover never carries.
 */
export function publishedSiteIn(
  published: HandoverPublication | null,
  provider: HandoverPublication['provider'],
  sites: readonly HostingSite[],
  accountNames: ReadonlyMap<string, string>
): HostingSite | null {
  if (!published || published.provider !== provider) return null;
  const named = sites.filter(
    (s) =>
      s.kind === published.kind &&
      s.name === published.siteName &&
      (!published.accountName || accountNames.get(s.accountId) === published.accountName)
  );
  const host = (url: string | null | undefined) => {
    try {
      return url ? new URL(url).host : '';
    } catch {
      return '';
    }
  };
  // One match of a name alone, with a live address on another host: another site of that name, so none is marked.
  if (named.length === 1)
    return !published.accountName && host(named[0].url) && host(published.url) && host(named[0].url) !== host(published.url)
      ? null
      : named[0];
  if (named.length === 0) return null;
  // The same name in several accounts, and no account named: the live address tells them apart, or none is marked.
  const same = named.filter((s) => !!host(s.url) && host(s.url) === host(published.url));
  return same.length === 1 ? same[0] : null;
}

/** Text that stands for the note and where it says the site is published, so a change to either is a different note. */
export function handoverSeenText(doc: Partial<ProjectHandoverDoc> | null | undefined): string {
  const p = handoverPublication(doc);
  return p ? `${handoverNote(doc)}\u0000${p.provider}|${p.kind}|${p.accountName ?? ''}|${p.siteName}|${p.url ?? ''}` : handoverNote(doc);
}

/** cyrb53: a 53-bit hash of `text`, from `seed`. Fast and well mixed; not for security. */
function cyrb53(text: string, seed: number): number {
  let h1 = 0xdeadbeef ^ seed;
  let h2 = 0x41c6ce57 ^ seed;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return 4294967296 * (2097151 & h2) + (h1 >>> 0);
}

/**
 * What a note is known by on this computer once it has been seen (written here, or shown as the welcome card): a hash
 * of its text, so the same note in a copy of the project (a ZIP unpacked again, Duplicate project) is not shown again,
 * and a note rewritten since is. Never the text itself, which stays in the project. Two 53-bit hashes from different
 * seeds, so two different notes are as good as never taken for one.
 */
export function handoverNoteKey(note: string): string {
  return `${cyrb53(note, 0).toString(16).padStart(14, '0')}${cyrb53(note, 0x9e3779b9).toString(16).padStart(14, '0')}`;
}
