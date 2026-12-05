/**
 * Integrations (#1485, #1946): services the website works with that Builder sets up from a setting or two, rather
 * than the author pasting their code. Each is stored under its own key of `site.integrations` while it is added, with
 * only what the author chose, and the generator writes its code into the published website's <head> (never the
 * editor's preview, so the author's own editing is never counted).
 *
 * Every one is described once, in INTEGRATIONS: the settings it asks for (each with its own reading and check), the
 * tags it writes, and where its code is served from. Site settings, the edit operation, the diagnostics, the AI's
 * summary and the generator all read that table, so a new integration is one entry here and its schema in ops.ts.
 *
 * - Fathom Analytics: its script with the site's ID, following page changes made without a reload
 *   (`data-spa="auto"`), as https://usefathom.com/docs/script/script-advanced describes.
 * - Plausible Analytics: its script with the site's domain as Plausible knows it (`data-domain`), from plausible.io,
 *   or from the author's own address (a self-hosted Community Edition, or a proxy on their own domain), as
 *   https://plausible.io/docs/plausible-script describes. It follows page changes made without a reload itself.
 * - Umami: its script with the website's ID, from Umami Cloud or the author's own Umami, as
 *   https://docs.umami.is/docs/tracker-configuration describes.
 * - Cloudflare Web Analytics: its beacon with the site's token, as
 *   https://developers.cloudflare.com/web-analytics/get-started/ describes.
 * - Microsoft Clarity: its tag with the project ID, as https://learn.microsoft.com/en-us/clarity/setup-and-installation/clarity-setup
 *   describes. It records sessions and sets cookies, so it waits for the visitor's consent while the site asks for it,
 *   and then hears the visitor's yes through Clarity's Consent API v2 (`consentv2`), as
 *   https://learn.microsoft.com/en-us/clarity/setup-and-installation/clarity-consent-api-v2 describes; a withdrawal
 *   tells it no (generator/privacy-consent.ts). It follows page changes made without a reload itself.
 * - Google Analytics: gtag.js with the measurement ID, as https://developers.google.com/tag-platform/gtagjs/install
 *   describes. It sets cookies, so it waits for the visitor's consent while the site asks for it.
 */
import type { SiteDoc, SiteIntegrations } from './types';

/** The integrations' keys under `site.integrations`, in the order Site settings lists them. */
export const INTEGRATION_IDS = ['fathom', 'plausible', 'umami', 'cloudflare', 'clarity', 'googleAnalytics'] as const;
export type IntegrationId = (typeof INTEGRATION_IDS)[number];

/** One setting an integration asks for, as Site settings shows it and the site keeps it. */
export interface IntegrationField {
  /** Its key in the integration's settings. */
  key: string;
  label: string;
  /** Where the author finds it, behind the field's info button. */
  info: string;
  placeholder: string;
  /** The longest value kept, in characters. */
  max: number;
  /** The integration works without it: absent, or "", it is left out. */
  optional?: true;
  /** What a required one says while it is empty. */
  missing?: string;
  /** It may be the site's own domain, which Site settings suggests. */
  siteDomain?: true;
  /** The value as it is kept: without the space around it, in the form the service uses. */
  text(v: unknown): string;
  /** Why a value (as `text` keeps it, and not empty) cannot be used, or null when it can. */
  problem(v: string): string | null;
}

export interface Integration {
  id: IntegrationId;
  name: string;
  /** What it does, as the list says before it is added. */
  summary: string;
  /** What it does once added and working. */
  working: string;
  fields: readonly IntegrationField[];
  /** It sets cookies: while the site asks visitors for consent, it waits for theirs. */
  cookies?: true;
  /** What the handover README adds about it, after who holds its data. */
  handover?: string;
  /** Its tags for the website's <head>, from settings `integrationSettings` found usable. */
  tags(settings: Readonly<Record<string, string>>): string;
  /**
   * What follows its tags while the site asks visitors for consent: it waits with them, so it runs only once the
   * visitor agrees, and tells the service so.
   */
  granted?: string;
  /** Where its code is served from and reports to, when it is the service's own (not the author's own address). */
  origins: readonly string[];
  /** Its script's and reports' addresses at the author's own address (a self-hosted one), without their queries. */
  ownRequests?(settings: Readonly<Record<string, string>>): string[];
}

/** Text typed for a setting, without the space around it. */
const trimmed = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

/**
 * A host name as a service matches it: lower case (an international one in its ASCII form), without a scheme, port,
 * path or trailing dot the author pasted with it. What cannot be read as one is kept as typed, for its check to say why.
 */
function hostText(v: unknown): string {
  const t = trimmed(v);
  if (!t) return '';
  try {
    return new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(t) ? t : `https://${t}`).hostname.replace(/\.$/, '');
  } catch {
    return t.toLowerCase();
  }
}
const HOST = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/** The longest own address kept. */
const ADDRESS_MAX = 200;
/**
 * The address a service of the author's own is served from, as kept: its origin alone (https:// added when it was left
 * out, the trailing slash dropped), so the service's own paths follow it. Anything else (a path, a query, a user name,
 * an address that cannot be read) is kept as typed, for its check to say why.
 */
function addressText(v: unknown): string {
  const t = trimmed(v);
  if (!t) return '';
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(t) ? t : `https://${t}`);
    return url.username || url.password || url.search || url.hash || url.pathname !== '/' ? t : url.origin;
  } catch {
    return t;
  }
}
/** Why an own address cannot be used: it must be an https origin, which needs no escaping in a tag. */
function addressProblem(v: string, service: string): string | null {
  const problem = `Enter the https:// address your own ${service} is served from, such as https://${service.toLowerCase()}.example.com, without a path, or leave it empty.`;
  try {
    const url = new URL(v);
    return url.protocol === 'https:' && url.origin === v && HOST.test(url.hostname) ? null : problem;
  } catch {
    return problem;
  }
}

/** Where Fathom's script is served from. */
export const FATHOM_SCRIPT = 'https://cdn.usefathom.com/script.js';
/** The longest site ID kept. Fathom's are eight letters (its dashboard's "Site ID"). */
export const FATHOM_ID_MAX = 16;
/** Plausible's own service. */
export const PLAUSIBLE_HOST = 'https://plausible.io';
/** Umami Cloud's script, and where it reports visits. */
export const UMAMI_HOST = 'https://cloud.umami.is';
const UMAMI_REPORTS = ['https://gateway.umami.is', 'https://api-gateway.umami.dev'];
/** Cloudflare's beacon, and where it reports visits. */
export const CLOUDFLARE_BEACON = 'https://static.cloudflareinsights.com/beacon.min.js';
const CLOUDFLARE_REPORTS = 'https://cloudflareinsights.com';
/** Where Clarity's tag is served from (with the project ID after it), and the addresses it loads from and reports to. */
export const CLARITY_TAG = 'https://www.clarity.ms/tag/';
const CLARITY_REPORTS = ['https://scripts.clarity.ms', ...'abcdefghijklmnopqrstuvwxyz'.split('').map((l) => `https://${l}.clarity.ms`), 'https://c.bing.com'];
/** A Clarity project ID: letters and digits, ten lower-case ones in the projects made today. */
const CLARITY_ID = /^[A-Za-z0-9]{6,16}$/;
/**
 * What is typed for Clarity's project, as kept: an address pasted for it (its tag's, or the project's own in Clarity's
 * dashboard) reduced to the ID in it, which keeps its case.
 */
function clarityIdText(v: unknown): string {
  const t = trimmed(v);
  const id = /^(?:https:\/\/)?(?:www\.clarity\.ms\/tag\/|clarity\.microsoft\.com\/projects\/view\/)([A-Za-z0-9]+)(?:[/?#]|$)/i.exec(t)?.[1];
  return id ?? t;
}
/** gtag.js, and where Google Analytics reports visits. */
export const GTAG_SCRIPT = 'https://www.googletagmanager.com/gtag/js';
const GOOGLE_ANALYTICS_REPORTS = ['https://www.google-analytics.com', 'https://region1.google-analytics.com', 'https://analytics.google.com', 'https://region1.analytics.google.com', 'https://stats.g.doubleclick.net'];

/** A Plausible script ID: its site's own script is …/js/pa-<id>.js. Opaque, so its case is kept. */
const PLAUSIBLE_ID = /^pa-[A-Za-z0-9_-]{6,64}$/;
/**
 * What is typed for Plausible's site, as kept: a script ID as it is (one pasted as its script's address reduced to the
 * ID), anything else a domain (hostText).
 */
function plausibleSiteText(v: unknown): string {
  const t = trimmed(v);
  if (PLAUSIBLE_ID.test(t)) return t;
  if (/^https?:\/\//i.test(t)) {
    try {
      const id = /^\/js\/(pa-[A-Za-z0-9_-]+)(?:\.js)?$/.exec(new URL(t).pathname)?.[1];
      if (id) return id;
    } catch {
      // Not an address: read as a domain below.
    }
  }
  return hostText(t);
}

/** The integrations Builder offers, in the order Site settings lists them. */
export const INTEGRATIONS: readonly Integration[] = [
  {
    id: 'fathom',
    name: 'Fathom Analytics',
    summary: 'Privacy-first visit counts, without cookies.',
    working: 'Added. Counts visits to the published website, never the editor’s preview.',
    fields: [
      {
        key: 'siteId',
        label: 'Site ID',
        info: 'The code in your Fathom site’s settings, also in its embed code as data-site.',
        placeholder: 'ABCDEFGH',
        max: FATHOM_ID_MAX,
        missing: 'Enter the site ID from Fathom’s site settings.',
        text: trimmed,
        problem: (v) => (!/^[A-Za-z0-9]{4,}$/.test(v) ? 'A Fathom site ID is a short code of letters and digits, such as ABCDEFGH.' : null)
      }
    ],
    // The ID is letters and digits alone, so it needs no escaping.
    tags: (s) => `<script src="${FATHOM_SCRIPT}" data-site="${s.siteId}" data-spa="auto" defer></script>`,
    origins: [new URL(FATHOM_SCRIPT).origin]
  },
  {
    id: 'plausible',
    name: 'Plausible Analytics',
    summary: 'Simple, open-source visit counts, without cookies.',
    working: 'Added. Counts visits to the published website, never the editor’s preview.',
    fields: [
      {
        key: 'site',
        label: 'Domain or script ID',
        siteDomain: true,
        info: 'The site’s domain as you added it in Plausible (example.com), or the script ID in its Site installation snippet (pa-…, from …/js/pa-….js).',
        placeholder: 'example.com',
        max: 253,
        missing: 'Enter the site’s domain as you added it in Plausible, or the script ID from its snippet.',
        text: plausibleSiteText,
        problem: (v) => (PLAUSIBLE_ID.test(v) || (HOST.test(v) && v.includes('.')) ? null : 'Enter the domain as Plausible knows the site (example.com), or the script ID from its snippet (pa-…).')
      },
      {
        key: 'host',
        label: 'Custom domain',
        info: 'Only for Plausible you host yourself, or serve from your own domain: the address it is served from, such as https://plausible.example.com. Leave it empty for plausible.io.',
        placeholder: PLAUSIBLE_HOST,
        max: ADDRESS_MAX,
        optional: true,
        text: addressText,
        problem: (v) => addressProblem(v, 'Plausible')
      }
    ],
    // A domain and a script ID are letters, digits, dots and dashes, and an address an origin: none needs escaping.
    tags: (s) => {
      const host = s.host || PLAUSIBLE_HOST;
      if (!PLAUSIBLE_ID.test(s.site)) return `<script defer data-domain="${s.site}" src="${host}/js/script.js"></script>`;
      // The site's own script, and the queue its snippet sets up, sending its events to the author's own address.
      const options = s.host ? `{ endpoint: ${JSON.stringify(`${s.host}/api/event`)} }` : '';
      return `<script async src="${host}/js/${s.site}.js"></script>\n<script>window.plausible = window.plausible || function () { (plausible.q = plausible.q || []).push(arguments); };\nplausible.init = plausible.init || function (i) { plausible.o = i || {}; };\nplausible.init(${options});</script>`;
    },
    origins: [PLAUSIBLE_HOST],
    ownRequests: (s) => (s.host ? [`${s.host}/js/${PLAUSIBLE_ID.test(s.site) ? s.site : 'script'}.js`, `${s.host}/api/event`] : [])
  },
  {
    id: 'umami',
    name: 'Umami',
    summary: 'Open-source visit counts and events, without cookies.',
    working: 'Added. Counts visits to the published website, never the editor’s preview.',
    fields: [
      {
        key: 'websiteId',
        label: 'Website ID',
        info: 'The ID in your Umami website’s settings, also in its tracking code as data-website-id.',
        placeholder: '94db1cb1-74f4-4a40-ad6c-962362670409',
        max: 36,
        missing: 'Enter the website ID from your Umami website’s settings.',
        text: (v) => trimmed(v).toLowerCase(),
        problem: (v) => (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(v) ? null : 'An Umami website ID looks like 94db1cb1-74f4-4a40-ad6c-962362670409.')
      },
      {
        key: 'host',
        label: 'Custom domain',
        info: 'Only for Umami you host yourself: the address it is served from, such as https://umami.example.com. Leave it empty for Umami Cloud.',
        placeholder: UMAMI_HOST,
        max: ADDRESS_MAX,
        optional: true,
        text: addressText,
        problem: (v) => addressProblem(v, 'Umami')
      }
    ],
    tags: (s) => `<script defer src="${s.host || UMAMI_HOST}/script.js" data-website-id="${s.websiteId}"></script>`,
    origins: [UMAMI_HOST, ...UMAMI_REPORTS],
    ownRequests: (s) => (s.host ? [`${s.host}/script.js`, `${s.host}/api/send`] : [])
  },
  {
    id: 'cloudflare',
    name: 'Cloudflare Web Analytics',
    summary: 'Free, privacy-first visit counts and page speed, without cookies.',
    working: 'Added. Counts visits to the published website, never the editor’s preview.',
    fields: [
      {
        key: 'token',
        label: 'Token',
        info: 'The token in your site’s JS snippet in Cloudflare Web Analytics, after "token":.',
        placeholder: '0123456789abcdef0123456789abcdef',
        max: 32,
        missing: 'Enter the token from your site’s JS snippet in Cloudflare Web Analytics.',
        text: (v) => trimmed(v).toLowerCase(),
        problem: (v) => (/^[0-9a-f]{32}$/.test(v) ? null : 'A Cloudflare Web Analytics token is 32 letters and digits, from your site’s JS snippet.')
      }
    ],
    // The token is hex alone, so the attribute's JSON needs no escaping.
    tags: (s) => `<script defer src="${CLOUDFLARE_BEACON}" data-cf-beacon='{"token": "${s.token}"}'></script>`,
    origins: [new URL(CLOUDFLARE_BEACON).origin, CLOUDFLARE_REPORTS]
  },
  {
    id: 'clarity',
    name: 'Microsoft Clarity',
    summary: 'Heatmaps and recordings of visitors’ sessions. Sets cookies.',
    working: 'Added. Records visitors’ sessions on the published website and sets cookies, never in the editor’s preview.',
    cookies: true,
    handover: 'it records visitors’ sessions and sets cookies',
    fields: [
      {
        key: 'projectId',
        label: 'Project ID',
        info: 'The ID in your Clarity project’s Settings > Overview, also at the end of its tracking code’s clarity.ms/tag/ address.',
        placeholder: 'abcde12345',
        // Room for an address pasted for it, which is kept as the ID alone; the ID itself is at most 16 (CLARITY_ID).
        max: ADDRESS_MAX,
        missing: 'Enter the project ID from your Clarity project’s settings.',
        text: clarityIdText,
        problem: (v) => (CLARITY_ID.test(v) ? null : 'A Clarity project ID is a short code of letters and digits, such as abcde12345.')
      }
    ],
    // The ID is letters and digits alone, so it needs no escaping. Clarity's queue first, so a call made before its tag
    // has loaded (the consent signal) waits for it, as Microsoft's own snippet sets it up.
    tags: (s) =>
      `<script>window.clarity = window.clarity || function () { (clarity.q = clarity.q || []).push(arguments); };</script>\n<script async src="${CLARITY_TAG}${s.projectId}"></script>`,
    // Builder's banner asks about analytics alone: advertising storage stays denied.
    granted: `<script>clarity('consentv2', { ad_Storage: 'denied', analytics_Storage: 'granted' });</script>`,
    origins: [new URL(CLARITY_TAG).origin, ...CLARITY_REPORTS]
  },
  {
    id: 'googleAnalytics',
    name: 'Google Analytics',
    summary: 'Visits and how they use the site, in Google Analytics 4. Sets cookies.',
    working: 'Added. Counts visits to the published website, never the editor’s preview.',
    cookies: true,
    fields: [
      {
        key: 'measurementId',
        label: 'Measurement ID',
        info: 'The ID of your web data stream in Google Analytics (Admin > Data streams), starting G-.',
        placeholder: 'G-XXXXXXXXXX',
        max: 24,
        missing: 'Enter the measurement ID of your web data stream.',
        text: (v) => trimmed(v).toUpperCase(),
        problem: (v) => (/^G-[A-Z0-9]{4,22}$/.test(v) ? null : 'A Google Analytics measurement ID starts G-, such as G-XXXXXXXXXX.')
      }
    ],
    // The ID is G- and letters and digits alone, so it needs no escaping, in the address or the script.
    tags: (s) =>
      `<script async src="${GTAG_SCRIPT}?id=${s.measurementId}"></script>\n<script>window.dataLayer = window.dataLayer || [];\nfunction gtag() { dataLayer.push(arguments); }\ngtag('js', new Date());\ngtag('config', '${s.measurementId}');</script>`,
    origins: [new URL(GTAG_SCRIPT).origin, ...GOOGLE_ANALYTICS_REPORTS]
  }
];

/** An integration by its key. */
export const integration = (id: IntegrationId): Integration => INTEGRATIONS.find((i) => i.id === id)!;

export const isIntegrationId = (v: unknown): v is IntegrationId => typeof v === 'string' && (INTEGRATION_IDS as readonly string[]).includes(v);

/** The site's integrations as stored, or none when a hand edit left them something other than a set of settings. */
function ownIntegrations(site: Pick<SiteDoc, 'integrations'>): Record<string, unknown> {
  const own: unknown = site.integrations;
  return own && typeof own === 'object' && !Array.isArray(own) ? (own as Record<string, unknown>) : {};
}

/** The first key of stored settings that is none of the integration's own, or null. */
const unknownSetting = (id: IntegrationId, settings: object): string | null => Object.keys(settings).find((k) => !integration(id).fields.some((f) => f.key === k)) ?? null;

/** The keys under `site.integrations` (a hand edit) that are no integration Builder has. */
export const unknownIntegrations = (site: Pick<SiteDoc, 'integrations'>): string[] => Object.keys(ownIntegrations(site)).filter((k) => !isIntegrationId(k));

/**
 * Whether the website asks each visitor before analytics and marketing load (SiteDoc.privacyConsent): on, or anything a
 * hand edit left there but off, so a typo never loads trackers unasked.
 */
export const asksConsent = (site: Pick<SiteDoc, 'privacyConsent'>): boolean => site.privacyConsent !== undefined && (site.privacyConsent as unknown) !== false;

/** Why a setting's value (as typed) cannot be used, or null when it can, empty included for an optional one. */
export function integrationFieldProblem(field: IntegrationField, value: unknown): string | null {
  const v = field.text(value);
  if (!v) return field.optional ? null : (field.missing ?? `Enter the ${field.label}.`);
  if (v.length > field.max) return `${field.label} is at most ${field.max} characters.`;
  return field.problem(v);
}

/**
 * An integration's settings as the website uses them: none while it is not added, or one of its settings (a hand edit)
 * cannot be used.
 */
export function integrationSettings(site: Pick<SiteDoc, 'integrations'>, id: IntegrationId): Record<string, string> | null {
  const own = ownIntegrations(site)[id];
  if (!own || typeof own !== 'object' || Array.isArray(own) || unknownSetting(id, own)) return null;
  const out: Record<string, string> = {};
  for (const field of integration(id).fields) {
    const value = (own as Record<string, unknown>)[field.key];
    if (value !== undefined && typeof value !== 'string') return null;
    if (integrationFieldProblem(field, value)) return null;
    const v = field.text(value);
    if (v) out[field.key] = v;
  }
  return out;
}

/**
 * Why an added integration's settings (a hand edit) cannot be used, naming the setting, or null when they can (or it is
 * not added).
 */
export function integrationProblem(site: Pick<SiteDoc, 'integrations'>, id: IntegrationId): string | null {
  const own = ownIntegrations(site);
  if (!Object.hasOwn(own, id)) return null;
  const settings = own[id];
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) return 'Its settings are not a set of settings.';
  // A setting it does not have (a misspelt "hots") may have been meant for one it does: none is guessed at.
  const unknown = unknownSetting(id, settings);
  if (unknown) return `“${unknown}” is not one of its settings (${integration(id).fields.map((f) => f.key).join(', ')}).`;
  for (const field of integration(id).fields) {
    const value = (settings as Record<string, unknown>)[field.key];
    if (value !== undefined && typeof value !== 'string') return `${field.label}: it is not text.`;
    const problem = integrationFieldProblem(field, value);
    if (problem) return `${field.label}: ${problem}`;
  }
  return null;
}

/** The integrations added to the site, by ID, in the order Site settings lists them. */
export function addedIntegrations(site: Pick<SiteDoc, 'integrations'>): IntegrationId[] {
  const own = ownIntegrations(site) as SiteIntegrations;
  return INTEGRATION_IDS.filter((id) => Object.hasOwn(own, id) && own[id] != null);
}

/** The integrations the website runs, with their settings, in the order Site settings lists them. */
export function usableIntegrations(site: Pick<SiteDoc, 'integrations'>): Array<{ integration: Integration; settings: Record<string, string> }> {
  return INTEGRATIONS.flatMap((i) => {
    const settings = integrationSettings(site, i.id);
    return settings ? [{ integration: i, settings }] : [];
  });
}

/** Where Cloudflare Turnstile's widget loads from, for a form that asks for its check (generator/turnstile.ts). */
export const TURNSTILE_ORIGIN = 'https://challenges.cloudflare.com';

/** Where the services' own code is served from and reports to, whatever a site's settings. */
export const INTEGRATION_ORIGINS: readonly string[] = [...new Set([...INTEGRATIONS.flatMap((i) => i.origins), TURNSTILE_ORIGIN])];

/** The script and report addresses (origin and path) of the self-hosted integrations of the open project's builds. */
const ownRequests = new Set<string>();

/**
 * Remembers the addresses of a site's self-hosted integrations (a Plausible or Umami at the author's own address),
 * so Builder's hidden windows send nothing to them either: called as a website is built to be opened there (an export
 * checking its pages, a review edition). Kept while the project is open, so rechecking an earlier build of the site,
 * made before its address changed, is quiet too. Only those exact addresses: anything else served from the same host still loads.
 */
export function rememberOwnIntegrations(site: Pick<SiteDoc, 'integrations'>): void {
  for (const { integration: i, settings } of usableIntegrations(site)) for (const url of i.ownRequests?.(settings) ?? []) ownRequests.add(url);
}

/** Forgets the remembered addresses: their project closed, and the next one's builds remember their own. */
export function forgetOwnIntegrations(): void {
  ownRequests.clear();
}

/** Whether a request is for an integration's code, reports to one, or loads Turnstile: none goes out from Builder's own hidden windows. */
export function integrationRequest(url: string): boolean {
  try {
    const at = new URL(url);
    return INTEGRATION_ORIGINS.includes(at.origin) || ownRequests.has(`${at.origin}${at.pathname}`);
  } catch {
    return false;
  }
}

/**
 * Whether one of Builder's hidden windows leaves a request out: an integration's, or a beacon (navigator.sendBeacon,
 * which analytics in the author's own head code report visits with), so checking a page is never a visit.
 */
export const quietRequest = (url: string, resourceType: string): boolean => resourceType === 'ping' || integrationRequest(url);

/**
 * The tags of the integrations served from the author's own address (a self-hosted Plausible or Umami): code from an
 * origin Builder does not know, which the assistant changes only with the author's say, as it does the head code
 * (engine/head-code-review.ts).
 */
export function ownAddressTags(site: Pick<SiteDoc, 'integrations'>): string[] {
  return usableIntegrations(site)
    .filter(({ integration: i, settings }) => (i.ownRequests?.(settings) ?? []).length > 0)
    .map(({ integration: i, settings }) => i.tags(settings));
}

/**
 * What the integrations add to the published website's <head>, one tag per line: on a site that asks for consent, with
 * what tells each service the visitor agreed (`granted`), as all of it waits for that.
 */
export function integrationHead(site: Pick<SiteDoc, 'integrations' | 'privacyConsent'>): string {
  const asks = asksConsent(site);
  return usableIntegrations(site)
    .map(({ integration: i, settings }) => (asks && i.granted ? `${i.tags(settings)}\n${i.granted}` : i.tags(settings)))
    .join('\n');
}
