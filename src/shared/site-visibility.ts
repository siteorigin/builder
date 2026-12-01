/**
 * Who can see the site (Site settings › Site visibility, #2616): Public, one of the two holding modes, Coming soon and
 * Maintenance, in which the website holds only its holding page (generator/holding.ts), or Password protected (#2618),
 * in which the whole website is delivered behind a password its server checks (main/password-gate.ts), or Cloudflare
 * checks in front of it (main/password-gate-worker.ts, #2619). The holding
 * page's title and message are the author's, shared by every mode that shows a page in its place (the lock page too),
 * with defaults that suit the mode while they are left empty.
 *
 * Plain data, read alike by the editor, the generator, the export and the AI tools.
 */
import { HOSTING_PROVIDER_LABELS, type HostingProviderId } from './hosting';
import type { SiteDoc } from './types';

/** The two modes in which visitors see only the holding page. */
export const HOLDING_MODES = ['coming-soon', 'maintenance'] as const;
export type HoldingMode = (typeof HOLDING_MODES)[number];
/** Who can see the site, as the section and the site.update operation name it. */
export type SiteVisibilityMode = 'public' | HoldingMode | 'password';
export const SITE_VISIBILITY_MODES: readonly SiteVisibilityMode[] = ['public', ...HOLDING_MODES, 'password'];

/** Each mode's name, as the section, its closed heading and the export's status line say it. */
export const SITE_VISIBILITY_LABELS: Record<SiteVisibilityMode, string> = { public: 'Public', 'coming-soon': 'Coming soon', maintenance: 'Maintenance', password: 'Password protected' };

/** The longest holding page title and message the section and the operation take. */
export const HOLDING_TITLE_MAX = 120;
export const HOLDING_MESSAGE_MAX = 600;

/** The modes that show a page of their own in the site's place: the holding page, or the lock page. */
export type ShownPageMode = HoldingMode | 'password';

/** What the holding page (or the lock page) says while the author has not written its title or message, by mode. */
export const HOLDING_DEFAULTS: Record<ShownPageMode, { title: string; message: string }> = {
  'coming-soon': { title: 'Something new is on the way', message: 'We’re getting the site ready. Please check back soon.' },
  maintenance: { title: 'We’ll be back soon', message: 'The site is down for maintenance. Please check back shortly.' },
  password: { title: 'This site is private', message: 'Enter the password to see it.' }
};

type VisibilityFields = Pick<SiteDoc, 'visibility' | 'holdingPage'>;

/** Who can see the site: Public unless another mode is stored. */
export function siteVisibility(site: Partial<VisibilityFields> | undefined): SiteVisibilityMode {
  const mode = site?.visibility;
  return mode === 'coming-soon' || mode === 'maintenance' || mode === 'password' ? mode : 'public';
}

/** Whether the site is Password protected (#2618): delivered whole, behind the password its server checks. */
export function passwordProtected(site: Partial<VisibilityFields> | undefined): boolean {
  return siteVisibility(site) === 'password';
}

/** The holding mode the site is in, or null while it is Public or Password protected (the whole site is delivered). */
export function holdingMode(site: Partial<VisibilityFields> | undefined): HoldingMode | null {
  const mode = siteVisibility(site);
  return mode === 'public' || mode === 'password' ? null : mode;
}

/** The author's own holding page text ('' while left to the default). */
export function ownHoldingText(site: Partial<VisibilityFields> | undefined): { title: string; message: string } {
  const page = site?.holdingPage;
  return { title: typeof page?.title === 'string' ? page.title : '', message: typeof page?.message === 'string' ? page.message : '' };
}

/**
 * What the holding page says in `mode` (the site's own mode by default; the lock page's in Password protected): the
 * author's words, or the mode's defaults.
 */
export function holdingText(site: Partial<VisibilityFields> | undefined, mode: ShownPageMode = shownPageMode(site) ?? 'coming-soon'): { title: string; message: string } {
  const own = ownHoldingText(site);
  const fallback = HOLDING_DEFAULTS[mode];
  return { title: own.title.trim() || fallback.title, message: own.message.trim() || fallback.message };
}

/** The mode whose page the section's Title and Message fields write (holding or lock page), or null while Public. */
export function shownPageMode(site: Partial<VisibilityFields> | undefined): ShownPageMode | null {
  const mode = siteVisibility(site);
  return mode === 'public' ? null : mode;
}

/**
 * Whether the site, in a holding mode or Password protected, asks search engines not to list it: on unless the author
 * turned it off for those modes (holdingPage.noindex false). The Public setting (SiteDoc.noindex) is kept apart, so
 * returning to Public gives back the site as it was listed.
 */
export function holdingNoindex(site: Partial<VisibilityFields> | undefined): boolean {
  return site?.holdingPage?.noindex !== false;
}

/**
 * Hide from search engines as the section shows and sets it: the other modes' own setting while the site is held or
 * Password protected, else Public's (SiteDoc.noindex, shared/seo.ts siteNoindex).
 */
export function visibilityNoindex(site: Partial<Pick<SiteDoc, 'noindex' | 'visibility' | 'holdingPage'>> | undefined): boolean {
  return shownPageMode(site) ? holdingNoindex(site) : site?.noindex === true;
}

/**
 * The status line the Export and Publish tabs show while the site is not Public. A Password protected static website
 * written for another host than Cloudflare says what Site visibility says: its files check no password (#2620); one
 * written for Cloudflare carries the check Pages runs (#2619).
 */
export function holdingStatus(site: Partial<VisibilityFields & Pick<SiteDoc, 'deployTarget' | 'redirectHost'>> | undefined): string | null {
  const mode = siteVisibility(site);
  if (mode === 'password') return `${SITE_VISIBILITY_LABELS.password} is on${passwordLeftToHost(site) ? `. ${STATIC_PASSWORD_NOTE}` : ': visitors need the password to see the site.'}`;
  return mode === 'public' ? null : `${SITE_VISIBILITY_LABELS[mode]} is on: visitors see one page.`;
}

/**
 * Where a held website is answered (#2617): a Node.js server (an export, `node`), a full site on a host's own server
 * code (`vercel`, `netlify` or `cloudflare`, a Worker there), or plain files (`static`, any static host).
 */
export type HoldingServer = 'static' | 'node' | 'vercel' | 'netlify' | 'cloudflare';

/** Where a site published straight to `provider` is answered: the author's own web server serves plain files (#2659). */
export const holdingServerOf = (provider: 'vercel' | 'netlify' | 'cloudflare' | 'web-server'): HoldingServer => (provider === 'web-server' ? 'static' : provider);

/** How long a site in Maintenance asks search engines to wait before they come back (Retry-After, in seconds). */
export const MAINTENANCE_RETRY_AFTER = 3600;

/**
 * Whether the website, answered by `server`, tells search engines it is coming back (HTTP 503 with Retry-After, #2617):
 * only in Maintenance, and only where code runs in front of the site's files: a Node.js server, and a full site on a
 * Cloudflare Worker, which runs before its assets. Static hosts and Cloudflare Pages serve files as they are, Vercel's
 * and Netlify's full sites serve their files before any function runs, and Netlify's redirect rules are not shown to
 * send a 503: there visitors see the holding page, and search engines a page like any other.
 */
export function answersUnavailable(site: Partial<VisibilityFields> | undefined, server: HoldingServer): boolean {
  return holdingMode(site) === 'maintenance' && (server === 'node' || server === 'cloudflare');
}

/**
 * What Site visibility says about search engines in Maintenance (#2617), by how the site is built
 * (SiteDoc.deployTarget, `node` for a full site): whether its host can tell them the site is coming back. Null while
 * the site is not in Maintenance.
 */
export function maintenanceSignalNote(site: Partial<VisibilityFields & Pick<SiteDoc, 'deployTarget'>> | undefined): string | null {
  if (holdingMode(site) !== 'maintenance') return null;
  if (site?.deployTarget !== 'node')
    return 'Visitors see the holding page, but search engines get no “come back later” signal: a static site can’t answer HTTP 503, so they see the holding page as the site. Choose Site with server under Deployment and export it as a Node.js server, or publish it to Cloudflare Workers, to send one.';
  return 'Exported as a Node.js server or published to Cloudflare Workers, every address answers HTTP 503 with Retry-After, which asks search engines to come back later rather than drop the site’s listings. Published to Vercel or Netlify, visitors see the holding page, but search engines get no “come back later” signal.';
}

/**
 * The site's password while it is Password protected (#2618), as the project keeps it: never the password itself, only
 * a salted PBKDF2-SHA256 hash of it (base64url, no padding). The iteration count stays within what a Cloudflare Worker's
 * WebCrypto derives (#2619), so every host that checks it reads the same record.
 */
export interface SitePassword {
  iterations: number;
  salt: string;
  hash: string;
}

/** How a new password is hashed: PBKDF2-SHA256 over a random salt. */
export const PASSWORD_ITERATIONS = 100_000;
export const PASSWORD_SALT_BYTES = 16;
export const PASSWORD_HASH_BYTES = 32;
/** The shortest and longest password the section takes. */
export const PASSWORD_MIN = 8;
export const PASSWORD_MAX = 200;

const B64URL_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
/** The length of `bytes` bytes written as unpadded base64url. */
const b64Length = (bytes: number) => Math.ceil((bytes * 4) / 3);
/**
 * Whether `v` is `bytes` bytes written as unpadded base64url, exactly as an encoder writes them: the bits past the last
 * byte are zero, so it decodes and encodes back to itself (as the server reads it, main/password-gate.ts).
 */
const canonicalB64 = (v: unknown, bytes: number): boolean => {
  if (typeof v !== 'string' || v.length !== b64Length(bytes) || [...v].some((c) => !B64URL_ALPHABET.includes(c))) return false;
  const spare = (v.length * 6) % 8;
  return spare === 0 || (B64URL_ALPHABET.indexOf(v[v.length - 1]) & ((1 << spare) - 1)) === 0;
};

/** Whether `value` is a password record a server can check (its salt and hash the sizes a new one has). */
export function isSitePassword(value: unknown): value is SitePassword {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>;
  return (
    Object.keys(v).length === 3 &&
    Number.isInteger(v.iterations) &&
    (v.iterations as number) >= 10_000 &&
    (v.iterations as number) <= PASSWORD_ITERATIONS &&
    canonicalB64(v.salt, PASSWORD_SALT_BYTES) &&
    canonicalB64(v.hash, PASSWORD_HASH_BYTES)
  );
}

/** The site's password record, or null while none is set (or what is stored is not one). */
export function sitePassword(site: Partial<Pick<SiteDoc, 'password'>> | undefined): SitePassword | null {
  return isSitePassword(site?.password) ? site!.password! : null;
}

const toB64Url = (bytes: Uint8Array) => {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};

/**
 * Hash `password` as the project keeps it, with WebCrypto (the editor and the main process alike). The password itself
 * goes nowhere else.
 */
export async function hashSitePassword(password: string, salt: Uint8Array = crypto.getRandomValues(new Uint8Array(PASSWORD_SALT_BYTES))): Promise<SitePassword> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: new Uint8Array(salt), iterations: PASSWORD_ITERATIONS }, key, PASSWORD_HASH_BYTES * 8);
  return { iterations: PASSWORD_ITERATIONS, salt: toB64Url(salt), hash: toB64Url(new Uint8Array(bits)) };
}

/** What a password-protected site's lock page is known by: the export, the server's checks and the host's smoke check. */
export const LOCK_PAGE_CLASS = 'so-lock';

/** A host SiteOrigin Builder publishes to that checks the password itself, with its own protection (#2620). */
export type PasswordHost = 'vercel' | 'netlify';

/** How the author turns each such host's own protection on: short steps, and the host's page about it. */
export const PASSWORD_HOST_GUIDES: Record<PasswordHost, { label: string; steps: string; url: string }> = {
  vercel: {
    label: 'Vercel',
    steps: 'In the project’s Settings, open Deployment Protection. Turn on Password Protection (one password for visitors) or Vercel Authentication (only people with access through Vercel), and set it to cover All Deployments: Standard Protection leaves the production address open. What it costs depends on your plan.',
    url: 'https://vercel.com/docs/deployment-protection'
  },
  netlify: {
    label: 'Netlify',
    steps: 'In the project’s configuration, under General › Visitor access, turn on password protection for production as well as previews: protecting previews alone leaves the live site open. It needs a paid plan.',
    url: 'https://docs.netlify.com/manage/security/secure-access-to-sites/password-protection/'
  }
};

export const isPasswordHost = (host: unknown): host is PasswordHost => host === 'vercel' || host === 'netlify';

/**
 * Whether the website exported as static files leaves the password to its host (#2620): Password protected, built as a
 * static website, and written (SiteDoc.redirectHost) for a host other than Cloudflare, whose Pages would check it in
 * front of the files (#2619). Its files hold no gate.
 */
export function passwordLeftToHost(site: Partial<Pick<SiteDoc, 'visibility' | 'deployTarget' | 'redirectHost'>> | undefined): boolean {
  return passwordProtected(site) && site?.deployTarget !== 'node' && !passwordOnCloudflare(site);
}

/** Whether a static website export is written for Cloudflare Pages, which checks the password in front of it (#2619). */
function passwordOnCloudflare(site: Partial<Pick<SiteDoc, 'redirectHost'>> | undefined): boolean {
  const host = site?.redirectHost;
  return host !== 'netlify' && host !== 'vercel' && host !== 'apache';
}

/** That a static website checks no password, and what does, as Site visibility and Export say it. */
export const STATIC_PASSWORD_NOTE = 'A static website is plain files, so it can’t check a password. Turn on password protection at your host, or build the site as a Node.js server.';

/** What it costs to check the password on Cloudflare (#2619), said wherever it is offered there. */
export const CLOUDFLARE_PASSWORD_COST = 'Every visit to a page or file runs the password check, which counts against Cloudflare’s free 100,000 requests a day, shared with the account’s other Workers. Past that, visitors get an error page until the next day, unless the account is on Workers Paid.';

/**
 * Why the website can't be delivered as asked while it is Password protected (#2618, #2619), or null when it can: where
 * SiteOrigin Builder's own check runs, a Node.js server or Cloudflare (a static website's `_worker.js` on Pages, a full
 * site's Worker), and only once one is set. A static website written for another host leaves it to that host
 * (passwordLeftToHost, #2620). `how`: a static website export (written for the host Redirects names, which is Cloudflare
 * unless another is chosen), a Node.js server export, a publish to `host`, or a publication to a Git repository a host
 * builds from.
 */
export function passwordDeliveryStop(site: Partial<Pick<SiteDoc, 'visibility' | 'password' | 'deployTarget' | 'redirectHost'>> | undefined, how: 'static' | 'node' | 'host' | 'git', host?: HostingProviderId): string | null {
  if (!passwordProtected(site)) return null;
  if (how === 'static' && !passwordOnCloudflare(site))
    return passwordLeftToHost(site) ? null : 'Password protected is on, but a static website is plain files, so it can’t check a password on the host chosen under Redirects, and it wasn’t exported. Choose Cloudflare Pages under Redirects in Site settings, export a site with a server as a Node.js server, or make the site Public under Site visibility.';
  if (how === 'host' && host !== 'cloudflare')
    return `Password protected is on, but SiteOrigin Builder can’t check a password on ${host ? HOSTING_PROVIDER_LABELS[host] : 'this host'} yet, so nothing was published. Publish to Cloudflare, export the site as a Node.js server, or make the site Public under Site visibility.`;
  if (how === 'git') return 'Password protected is on, but a host that builds the site from its repository can’t check a password, so it wasn’t published. Publish it to Cloudflare from SiteOrigin Builder, export it as a Node.js server, or make the site Public under Site visibility.';
  if (sitePassword(site)) return null;
  return how === 'host' ? 'Password protected is on, but no password is set, so nothing was published. Set one under Site visibility, then publish again.' : 'Password protected is on, but no password is set, so the site wasn’t exported. Set one under Site visibility, then export again.';
}

/**
 * Why a Password protected site can't be published to `provider`, or null when it can: Cloudflare checks the password
 * SiteOrigin Builder builds into the website (#2619), once one is set; Vercel and Netlify check it with their own
 * protection (#2620), so only once the author has confirmed it is on (`confirmed`). Any other host would put it live open.
 */
export function passwordPublishStop(site: Partial<Pick<SiteDoc, 'visibility' | 'password'>> | undefined, provider: HostingProviderId, label: string, confirmed: boolean): string | null {
  if (!passwordProtected(site)) return null;
  if (!isPasswordHost(provider)) return passwordDeliveryStop(site, 'host', provider);
  return confirmed ? null : `Password protected is on, and only ${label}’s own protection can check a password for this website, so nothing was published. Turn it on at ${label}, confirm that under Publish to web, then publish again.`;
}

/** What an export of a Password protected static website says with its files (#2620). */
export const HOST_PASSWORD_EXPORT_NOTE = `Password protected is on, but these files check no password: anyone who can reach them can open the site. ${STATIC_PASSWORD_NOTE}`;

/**
 * What Site visibility says about where a password is checked, by how the site is built (SiteDoc.deployTarget) and,
 * for a static website, the host its files are written for (SiteDoc.redirectHost).
 */
export function passwordHostNote(site: Partial<VisibilityFields & Pick<SiteDoc, 'deployTarget' | 'redirectHost'>> | undefined): string | null {
  if (!passwordProtected(site)) return null;
  if (site?.deployTarget === 'node')
    return `Exported as a Node.js server, or published to a Cloudflare Worker, the website asks for the password before it sends any page, file or API endpoint. Published to Vercel or Netlify, only the host’s own protection can check one: turn it on, then confirm that as you publish. On Cloudflare: ${CLOUDFLARE_PASSWORD_COST}`;
  if (!passwordOnCloudflare(site))
    return 'A static website is plain files, so it can’t check a password on the host chosen under Redirects. Turn on password protection at your host, publish to Cloudflare Pages from SiteOrigin Builder (or choose it under Redirects to export for it), or build the site as a Node.js server.';
  return `Published to Cloudflare Pages, or exported and uploaded there, the website asks for the password before it sends any page or file: its _worker.js checks every visit. ${CLOUDFLARE_PASSWORD_COST} Publishing from SiteOrigin Builder sets the Pages project to Fail closed, so its files stay locked then too; set it yourself for a project you upload to by hand. Earlier deployments keep their own addresses at Cloudflare: delete them there to take them down.`;
}
