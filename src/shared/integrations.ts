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
 *   (`data-spa="auto"`), as https://usefathom.com/docs/script/script-advanced describes. It counts the page at the
 *   browser's address rather than its canonical link (`data-canonical="false"`): SvelteKit changes the address before
 *   it draws the next page, so the canonical link is still the last page's when Fathom reads it.
 * - Plausible Analytics: its script with the site's domain as Plausible knows it (`data-domain`), from plausible.io,
 *   or from the author's own address (a self-hosted Community Edition, or a proxy on their own domain), as
 *   https://plausible.io/docs/plausible-script describes. It follows page changes made without a reload itself.
 * - Simple Analytics: its script, which counts each visit under the hostname it is made on, or under the hostname the
 *   author gives instead (`data-hostname`, such as a staging copy counted as the live site), as
 *   https://docs.simpleanalytics.com/script describes. It follows page changes made without a reload itself.
 * - Pirsch: its script with the site's identification code (`data-code`), as
 *   https://docs.pirsch.io/get-started/frontend-integration describes. It follows page changes itself.
 * - Umami: its script with the website's ID, from Umami Cloud or the author's own Umami, as
 *   https://docs.umami.is/docs/tracker-configuration describes, leaving out the address's fragment
 *   (`data-exclude-hash="true"`): a jump to an anchor on the same page, which SvelteKit records in the address, is no
 *   new page.
 *   Plausible and Umami also take a script and a collector address of their own (#3618), for a proxy under a path of
 *   the site's own domain (/stats/js/script.js) or a renamed script, as their proxy guides set them up.
 * - Rybbit: its script with the site's ID, from Rybbit Cloud or the author's own Rybbit, as
 *   https://rybbit.com/docs/script describes. It fetches the site's tracking settings as it loads, then reports there.
 *   It follows page changes made without a reload itself, unless that is turned off in the site's Rybbit settings.
 * - GoatCounter: count.js with the collector it reports to: the account's code's (https://<code>.goatcounter.com/count),
 *   or the full address of the author's own instance, as https://www.goatcounter.com/help/js describes. It counts only
 *   the first page, so Builder counts every page through a queue of its own (GOATCOUNTER_QUEUE).
 * - Cloudflare Web Analytics: its beacon with the site's token, as
 *   https://developers.cloudflare.com/web-analytics/get-started/ describes.
 * - Microsoft Clarity: its tag with the project ID, as https://learn.microsoft.com/en-us/clarity/setup-and-installation/clarity-setup
 *   describes. It records sessions and sets cookies, and on a site that asks for consent it hears the visitor's choice
 *   through Clarity's Consent API v2 (`consentv2`), as
 *   https://learn.microsoft.com/en-us/clarity/setup-and-installation/clarity-consent-api-v2 describes: yes once they
 *   accept (Integration.consent), no before a withdrawal reloads the page (generator/privacy-consent.ts). It follows page
 *   changes made without a reload itself.
 * - Google Analytics: the Google tag (gtag.js) with the measurement ID, as
 *   https://developers.google.com/tag-platform/gtagjs/install describes. It sets cookies, and it tells Google the
 *   visitor's choice in Consent Mode v2 (googleTag). Every Google service on the page shares the one Google tag. It
 *   counts the pages a visitor opens after the first only with the web stream's "Page changes based on browser history
 *   events" setting on, which Google keeps with the stream, out of the page's reach: Site settings says to keep it on.
 * - Google Ads: the account's conversion ID (AW-…) on the same Google tag, and each form the website sends recorded as
 *   the conversion its label names (`gtag('event', 'conversion', { send_to })`), as
 *   https://support.google.com/google-ads/answer/6331304 describes. It is advertising: it sets cookies for it, and on a
 *   site that asks for consent the visitor's yes grants the Google tag advertising storage and user data
 *   (Integration.googleConsent) as well as what Google Analytics has.
 * - PostHog: its snippet with the project API key, sending to PostHog Cloud's US or EU region or the author's own
 *   reverse proxy, as https://posthog.com/docs/libraries/js describes. It counts a pageview on each change of address
 *   itself (`capture_pageview: 'history_change'`). It keeps nothing in the visitor's browser, records no sessions and
 *   autocaptures nothing unless the author chooses, so it sets cookies only when they do. On a site that asks for
 *   consent, a withdrawal opts it out of capturing (`opt_out_capturing`) and forgets the visitor's ID before the page
 *   reloads, and the next yes clears that opt-out before it starts (Integration.consent).
 * - Matomo (#3622): its tracker with the numeric site ID, from Matomo Cloud or the author's own Matomo (often under a
 *   path, https://example.com/matomo), as https://developer.matomo.org/guides/tracking-javascript-guide describes.
 *   Without cookies (`disableCookies`) unless the author chooses them. It counts only the page it starts on, so it
 *   hears of each page after it (Integration.pageChanges), as https://developer.matomo.org/guides/spa-tracking
 *   describes.
 *
 * While the site asks visitors for consent, every integration waits for theirs, cookieless ones included.
 *
 * A published website moves between its pages without reloading (SvelteKit's router). Every service above but
 * GoatCounter follows that itself; one that counts only the page a visitor first opens asks to hear of each page after it
 * (Integration.pageChanges), and the website's layout then tells it (PAGE_CHANGE_EVENT).
 *
 * Every one but Cloudflare's (and Google Ads' without a conversion label) also counts the forms the website sends (#3613): `formEvent` is its call for one, which
 * the published head's listener makes (generator/form-events.ts). Every one but Cloudflare's and Google Ads' counts
 * clicks on the links an author chose too (#3614): `event` is its call for one, which the published head's click
 * listener makes (generator/link-events.ts). Google Ads records only its conversion, so it has none.
 *
 * tests/e2e/published-analytics.ts builds a site with each and counts what each service's own script reports.
 */
import type { SiteDoc, SiteIntegrations } from './types';

/** The integrations' keys under `site.integrations`, in the order Site settings lists them. */
export const INTEGRATION_IDS = [
  'fathom',
  'plausible',
  'simpleAnalytics',
  'pirsch',
  'umami',
  'rybbit',
  'goatcounter',
  'cloudflare',
  'clarity',
  'googleAnalytics',
  'googleAds',
  'posthog',
  'matomo'
] as const;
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
  /**
   * The settings that belong to this one's value (a conversion label belongs to its Google Ads account): changed, it
   * clears them, unless the same change gives them too.
   */
  resets?: readonly string[];
  /** An address can be pasted here and is reduced to what is kept, so only that, never what is typed, has to fit `max`. */
  takesAddress?: true;
  /** The other settings a value pasted here names, by their keys ("" for one to be left empty), or null for none. */
  fills?(v: unknown): Record<string, string> | null;
  /**
   * A choice rather than text: the values it takes, as Site settings offers them. `text` keeps the first (its default)
   * while none is given.
   */
  options?: ReadonlyArray<{ value: string; label: string }>;
  /** The value as it is kept: without the space around it, in the form the service uses. */
  text(v: unknown): string;
  /** Why a value (as `text` keeps it, and not empty) cannot be used, or null when it can. */
  problem(v: string): string | null;
}

/** What a service is for, as Site settings groups and filters the ones not yet added, in the order it shows the groups. */
export const INTEGRATION_CATEGORIES = [
  {
    id: 'cookieless',
    label: 'No cookies',
    heading: 'Visit counts without cookies',
    note: 'These set no cookies unless you choose them. With Ask visitors for consent on, they still wait for it.'
  },
  {
    id: 'behavior',
    label: 'Heatmaps and recordings',
    heading: 'Heatmaps and recordings',
    note: 'These watch how visitors use a page and may set cookies. Where visitors must agree first, turn on Ask visitors for consent.'
  },
  {
    id: 'advertising',
    label: 'Advertising',
    heading: 'Advertising and Google',
    note: 'These set cookies. Where visitors must agree first, turn on Ask visitors for consent.'
  }
] as const;
export type IntegrationCategory = (typeof INTEGRATION_CATEGORIES)[number]['id'];

interface IntegrationBase {
  id: IntegrationId;
  name: string;
  /** The group it is listed and filtered in. */
  category: IntegrationCategory;
  /** Its place in its group, the most used first (1). */
  rank: number;
  /** Other names and words it is searched by, in Site settings and the Command Menu. */
  terms: readonly string[];
  /** What it does, as the list says before it is added. */
  summary: string;
  /** The service's own pages: where an account is made and its sites are managed, and where its docs say its setting is found. */
  links: { service: string; setting: string };
  /** What must be set on the service's own side for it to count the website's visits properly, said once it is added. */
  setup?: string;
  fields: readonly IntegrationField[];
  /**
   * The names of the cookies it sets, matched whole: a withdrawal of consent expires these (and only these) on the site's
   * pages. A function of its settings for one whose names carry them (Matomo's, its site ID).
   */
  cookies?: RegExp | ((settings: Readonly<Record<string, string>>) => RegExp);
  /** Whether, with these settings (as integrationSettings reads them), it sets the cookies `cookies` names; absent, it always does. */
  setsCookies?(settings: Readonly<Record<string, string>>): boolean;
  /** What it does with these settings that the author should know at a glance, said after its status (integrationStatus). */
  status?(settings: Readonly<Record<string, string>>): string;
  /** What the handover README adds about it, after who holds its data. */
  handover?: string;
  /**
   * Advertising rather than analytics: the cookies it sets are for advertising, which Site settings (its summary and
   * status) and the handover README say.
   */
  advertising?: true;
  /**
   * For a Google service, on a site that asks visitors for consent: the Consent Mode v2 signals the visitor's yes grants
   * it, which the shared Google tag sends (googleTag). Every other signal stays denied.
   */
  googleConsent?: readonly GoogleConsentSignal[];
  /**
   * For a service with a consent API of its own (the Google tag's signals are googleTag's), on a site that asks
   * visitors for consent: `granted`, a script that follows its tags and waits with them, so it runs once the visitor
   * accepts and tells the service so; `denied`, a script statement the consent script runs while the service is loaded,
   * when the visitor's yes no longer holds, before the page reloads (consentDenials). Both from its settings. A Google
   * service's `granted` is never written: the shared Google tag says its yes (googleConsent).
   */
  consent?(settings: Readonly<Record<string, string>>): { granted?: string; denied: string };
  /**
   * For a service that counts only the page a visitor first opens: a JavaScript function expression, called with
   * `{ url, title }` (the address bar's address and the document's title, once the page has changed) for each page the
   * visitor moves to after it without a reload, Back and Forward included (PAGE_CHANGE_EVENT). The service's own tags
   * count the first page; this is never called for it. On a site that asks for consent it is set up only once the
   * visitor accepts, ahead of every tag that waits, so it can be called before the service's own script has loaded: it
   * goes through the service's own queue, or keeps the page until the script is there. A service that follows page
   * changes itself (Fathom's `data-spa="auto"`, Plausible, Umami, Cloudflare) has none.
   */
  pageChanges?(settings: Readonly<Record<string, string>>): string;
  /** Where its code is served from and reports to, when it is the service's own (not the author's own address). */
  origins: readonly string[];
  /**
   * Its script's and reports' addresses at the author's own address (a self-hosted one, or a proxy), without their
   * queries: an https address, or a path on the site's own domain (/stats/api/event).
   */
  ownRequests?(settings: Readonly<Record<string, string>>): string[];
  /**
   * Whether its code is served from an address the author chose, which the assistant changes only with their say
   * (ownAddressTags). By default, whenever it has ownRequests; a service whose own per-account address (Matomo Cloud's)
   * is among them says otherwise.
   */
  authorAddress?(settings: Readonly<Record<string, string>>): boolean;
  /**
   * How it records a form the website sent, when the service takes events (#3613): `ready`, a script expression that
   * is its call's function once its script has run, and `send`, a script function of the form's name that records it
   * and may return a promise of the report leaving. Absent, or null for these settings: the service records no event
   * for a sent form.
   */
  formEvent?(settings: Readonly<Record<string, string>>): { ready: string; send: string } | null;
  /**
   * How it records an event a visitor's action names, such as a click on a counted link (#3614): the source of a
   * JavaScript function `(name, url) => …` the site's event script calls with the event's name and the address it is
   * about, best effort (it may return a promise, and its service's script may not have loaded, or never will). None
   * for a service without events (Cloudflare Web Analytics), or one that records only its own conversion (Google Ads).
   */
  event?(settings: Readonly<Record<string, string>>): string;
}

/**
 * An integration's code for the website's <head>: its own tags, or, for a Google service, its tag ID on the Google tag
 * the page's Google services share (googleTag).
 */
export type Integration = IntegrationBase &
  (
    | {
        /** Its tags for the website's <head>, from settings `integrationSettings` found usable. */
        tags(settings: Readonly<Record<string, string>>): string;
        googleTagId?: never;
      }
    | {
        /** Its ID on the shared Google tag (a measurement ID), from settings `integrationSettings` found usable. */
        googleTagId(settings: Readonly<Record<string, string>>): string;
        tags?: never;
      }
  );

/** What a sent form is called in the services that name events in words (#3613): one name, with the form's name beside it. */
export const FORM_EVENT_NAME = 'Form submitted';
/** Its name in Google Analytics, whose event names are words joined by underscores, apart from its own form_submit. */
export const GA_FORM_EVENT_NAME = 'form_submitted';
/** What a sent form says once its service took the message, on the document, with the form's name (generator/form-events.ts). */
export const FORM_SUBMITTED_EVENT = 'siteorigin:form-submitted';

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
    // An address with no host (file:///…) is kept as typed too, so it is never taken for an empty setting.
    return new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(t) ? t : `https://${t}`).hostname.replace(/\.$/, '') || t.toLowerCase();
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

/**
 * A path as a script or collector address keeps it: segments of unreserved characters or percent escapes, none of them
 * empty or a dot segment (written plainly or escaped), so it needs no escaping in a tag and reads the same to every
 * browser.
 */
function requestPath(path: string): boolean {
  if (!/^(?:\/(?:[A-Za-z0-9._~-]|%[0-9A-Fa-f]{2})+)+$/.test(path)) return false;
  return path
    .split('/')
    .slice(1)
    .every((segment) => !/^\.{1,2}$/.test(segment.replace(/%2e/gi, '.')) && !/%(?:2f|5c)/i.test(segment));
}
/**
 * A script's or collector's address as kept (#3618): a path on the site's own domain (/stats/js/script.js, for a proxy
 * there) as typed, or an https address with its path, its host as a browser reads it (https:// added when it was left
 * out). Anything else is kept as typed, for its check to say why.
 */
function requestText(v: unknown): string {
  const t = trimmed(v);
  if (!t || t.startsWith('/')) return t;
  // The path as typed, never as the URL parser would have rewritten it: its check reads what the author wrote.
  const parts = /^(?:https:\/\/)?([^/?#\\]+)(\/[^?#]*)$/i.exec(t);
  if (!parts) return t;
  try {
    const url = new URL(`https://${parts[1]}`);
    return url.username || url.password ? t : `${url.origin}${parts[2]}`;
  } catch {
    return t;
  }
}
/** Why a script's or collector's address cannot be used, or null when it can. */
function requestProblem(v: string, problem: string): string | null {
  if (v.startsWith('/')) return requestPath(v) ? null : problem;
  const path = /^https:\/\/[^/?#\\]+(\/.*)$/.exec(v)?.[1];
  if (!path || !requestPath(path)) return problem;
  try {
    const url = new URL(v);
    return url.protocol === 'https:' && !url.username && !url.password && HOST.test(url.hostname) && `${url.origin}${path}` === v
      ? null
      : problem;
  } catch {
    return problem;
  }
}
/** A script's or collector's address field of a service that may be self-hosted or proxied (#3618). */
function requestField(
  key: 'script' | 'collector',
  info: string,
  placeholder: string,
  extra?: (v: string) => string | null
): IntegrationField {
  const what = key === 'script' ? 'script' : 'collector';
  return {
    key,
    label: key === 'script' ? 'Script address' : 'Collector address',
    info,
    placeholder,
    max: ADDRESS_MAX,
    optional: true,
    text: requestText,
    problem: (v) =>
      requestProblem(
        v,
        `Enter the ${what}’s https:// address, or its path on the site’s own domain starting with / (such as ${placeholder}), without a query, or leave it empty.`
      ) ??
      extra?.(v) ??
      null
  };
}
/** The address's directory: everything up to its last slash, without it. */
const directory = (address: string): string => address.slice(0, address.lastIndexOf('/'));

/**
 * The attribute on <html> that says what a visitor of a site that asks for consent chose ("accept" or "reject"; none
 * while they have not), as the consent script sets it (generator/privacy-consent.ts).
 */
export const CONSENT_CHOICE_ATTR = 'data-so-consent-choice';

/** Where Fathom's script is served from. */
export const FATHOM_SCRIPT = 'https://cdn.usefathom.com/script.js';
/** The longest site ID kept. Fathom's are eight letters (its dashboard's "Site ID"). */
export const FATHOM_ID_MAX = 16;
/** Plausible's own service. */
export const PLAUSIBLE_HOST = 'https://plausible.io';
/** Simple Analytics' script, and where it reports visits. */
export const SIMPLE_ANALYTICS_SCRIPT = 'https://scripts.simpleanalyticscdn.com/latest.js';
const SIMPLE_ANALYTICS_REPORTS = 'https://queue.simpleanalyticscdn.com';
/** Pirsch's script, served from where it reports visits. */
export const PIRSCH_SCRIPT = 'https://api.pirsch.io/pa.js';
/** Rybbit Cloud, which serves its script and takes its reports under /api. */
export const RYBBIT_HOST = 'https://app.rybbit.io';
/** A Rybbit site ID: twelve hex digits, or the number an older site has (a PostgreSQL serial, at most 2147483647). */
const rybbitSiteId = (v: string): boolean => /^[0-9a-f]{12}$/.test(v) || (/^[1-9][0-9]{0,9}$/.test(v) && Number(v) <= 2147483647);
/** Umami Cloud's script, and where it reports visits. */
export const UMAMI_HOST = 'https://cloud.umami.is';
const UMAMI_REPORTS = ['https://gateway.umami.is', 'https://api-gateway.umami.dev'];
/** GoatCounter's script, which a self-hosted instance's visits are counted with too. */
export const GOATCOUNTER_SCRIPT = 'https://gc.zgo.at/count.js';
/** Where GoatCounter's own accounts are, each at its code's subdomain. */
const GOATCOUNTER_DOMAIN = 'goatcounter.com';
/** An account's code: the subdomain its dashboard and collector are at. */
const GOATCOUNTER_CODE = /^[a-z0-9](?:[a-z0-9-]{0,48}[a-z0-9])$/;
/** Cloudflare's beacon, and where it reports visits. */
export const CLOUDFLARE_BEACON = 'https://static.cloudflareinsights.com/beacon.min.js';
const CLOUDFLARE_REPORTS = 'https://cloudflareinsights.com';
/** Where Clarity's tag is served from (with the project ID after it), and the addresses it loads from and reports to. */
export const CLARITY_TAG = 'https://www.clarity.ms/tag/';
const CLARITY_REPORTS = [
  'https://scripts.clarity.ms',
  ...'abcdefghijklmnopqrstuvwxyz'.split('').map((l) => `https://${l}.clarity.ms`),
  'https://c.bing.com'
];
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
/** Google's Consent Mode v2 signals: what a visitor's choice says about Google's storage and its use for advertising. */
export const GOOGLE_CONSENT_SIGNALS = ['ad_storage', 'ad_user_data', 'ad_personalization', 'analytics_storage'] as const;
export type GoogleConsentSignal = (typeof GOOGLE_CONSENT_SIGNALS)[number];
/** Every signal denied, as a script's object literal: the Google tag's default, and what a withdrawal tells it. */
export const GOOGLE_CONSENT_DENIED = `{ ${GOOGLE_CONSENT_SIGNALS.map((s) => `${s}: 'denied'`).join(', ')} }`;
/** Where the Google Ads tag reports conversions and visits from ads (beside www.google.com, which gtag.js reaches only once loaded). */
const GOOGLE_ADS_REPORTS = ['https://googleads.g.doubleclick.net', 'https://www.googleadservices.com'];
/** A Google Ads conversion ID: the account's Google tag ID, AW- and its digits. */
const GOOGLE_ADS_ID = /^AW-[0-9]{1,20}$/;
/** A conversion action's label, after the slash in its event snippet's send_to: letters, digits, dashes and underscores. */
const GOOGLE_ADS_LABEL = /^[A-Za-z0-9_-]{1,64}$/;
/** A whole send_to value pasted for the conversion ID (AW-123456789/AbC-D_efG, quoted or not): the ID, and the label after its slash. */
function googleAdsSendTo(v: unknown): { id: string; label: string } | null {
  const parts = /^(AW-[0-9]+)\/([A-Za-z0-9_-]+)$/i.exec(trimmed(v).replace(/^(['"])(.*)\1$/, '$2'));
  return parts ? { id: parts[1].toUpperCase(), label: parts[2] } : null;
}
/**
 * What is typed for the conversion ID, as kept: upper case. A whole send_to is kept as typed (its label's case is its
 * own), so only Site settings, which splits a pasted one into both settings (`fills`), takes it, and an edit that sends
 * one alone is refused rather than losing its label.
 */
const googleAdsIdText = (v: unknown): string => {
  const t = trimmed(v);
  return googleAdsSendTo(t) ? t : t.toUpperCase();
};
const GOOGLE_ANALYTICS_REPORTS = [
  'https://www.google-analytics.com',
  'https://region1.google-analytics.com',
  'https://analytics.google.com',
  'https://region1.analytics.google.com',
  'https://stats.g.doubleclick.net'
];

/** A Plausible script ID: its site's own script is …/js/pa-<id>.js. Opaque, so its case is kept. */
const PLAUSIBLE_ID = /^pa-[A-Za-z0-9_-]{6,64}$/;
/**
 * A Plausible script's address (…/js/pa-<id>.js, https:// added when it was left out): its ID, and the origin it is
 * served from, "" for plausible.io's own. A user name or password stays with the origin, for the custom domain's check
 * to refuse rather than dropping it. Null for anything else.
 */
function plausibleScript(v: unknown): { id: string; host: string } | null {
  const t = trimmed(v);
  try {
    const url = new URL(/^https?:\/\//i.test(t) ? t : `https://${t.replace(/^\/\//, '')}`);
    const id = /^\/js\/(pa-[A-Za-z0-9_-]+)(?:\.js)?$/.exec(url.pathname)?.[1];
    if (!id) return null;
    url.hostname = url.hostname.replace(/\.$/, '');
    const user = url.username || url.password ? `${url.username}${url.password && `:${url.password}`}@` : '';
    const host = `${url.protocol}//${user}${url.host}`;
    return { id, host: host === PLAUSIBLE_HOST ? '' : host };
  } catch {
    return null;
  }
}
/**
 * What is typed for Plausible's site, as kept: a script ID as it is (one pasted as its script's address reduced to the
 * ID, the address's host going to the custom domain), anything else a domain (hostText).
 */
function plausibleSiteText(v: unknown): string {
  const t = trimmed(v);
  if (PLAUSIBLE_ID.test(t)) return t;
  return plausibleScript(t)?.id ?? hostText(t);
}

/**
 * What is typed for GoatCounter, as kept: an account's code (also read from its dashboard's or collector's address),
 * or a self-hosted collector's address (requestText). Anything else is kept as typed, for its check to say why.
 */
function goatcounterText(v: unknown): string {
  const t = trimmed(v);
  const code = /^(?:(?:https?:)?\/\/)?([a-z0-9-]+)\.goatcounter\.com\.?(?:\/(?:count\/?)?)?$/i.exec(t)?.[1] ?? t;
  if (GOATCOUNTER_CODE.test(code.toLowerCase())) return code.toLowerCase();
  return t.includes('/') ? requestText(t.replace(/^\/\//, 'https://')).replace(/(?<=[^/])\/$/, '') : t;
}
/** Where GoatCounter's visits are reported: the self-hosted collector, else the account's. */
const goatcounterCollector = (code: string): string => (GOATCOUNTER_CODE.test(code) ? `https://${code}.${GOATCOUNTER_DOMAIN}/count` : code);
/** Why a GoatCounter setting cannot be used, or null when it can. */
function goatcounterProblem(v: string): string | null {
  if (GOATCOUNTER_CODE.test(v)) return null;
  const problem =
    'Enter your GoatCounter code (mycode, from mycode.goatcounter.com), or your own instance’s full collector address, such as https://stats.example.com/count.';
  return v.startsWith('https://') ? requestProblem(v, problem) : problem;
}

/**
 * GoatCounter counts only the page it first runs on, and keeps nothing it is told before then, so Builder counts every
 * page itself, through one queue, with count.js's own count turned off (https://www.goatcounter.com/help/spa). This sets
 * the queue up, ahead of GoatCounter's tags: `start`, which those tags call, queues the page they run on, and each page
 * after it is queued as the layout tells of it. A page's path is its canonical link's on the same host, else its
 * address's, as count.js reads it, taken as the page is queued. What waits is counted once count.js has loaded, the page
 * has been read and is in view; on a site that asks for consent, a yes taken back meanwhile drops it. A whole page
 * brought back by Back or Forward (the back-forward cache) runs nothing again, so it is queued here.
 */
const GOATCOUNTER_QUEUE = `(() => {
	const root = document.documentElement;
	const waiting = [];
	let started = false, asked = false, wrapped = false, reading = false, away = false;
	const refused = () => asked && root.getAttribute(${JSON.stringify(CONSENT_CHOICE_ATTR)}) !== 'accept';
	const view = (url, title) => {
		let at = new URL(url);
		const link = document.querySelector('link[rel="canonical"][href]');
		const canonical = link && new URL(link.href);
		const host = (u) => u.hostname.replace(/^www\\./, '');
		if (canonical && host(canonical) === host(at)) at = canonical;
		return { path: at.pathname + at.search, title };
	};
	const send = () => {
		const gc = window.goatcounter;
		if (refused()) waiting.length = 0;
		// A page in the back-forward cache sends nothing until its consent has been read again (pageshow).
		if (!gc?.count || reading || away || document.visibilityState !== 'visible') return;
		if (!wrapped) {
			wrapped = true;
			// Click events count through goatcounter.count() themselves: they too stop with a yes taken back.
			const count = gc.count;
			gc.count = (vars) => (refused() ? undefined : count(vars));
			gc.bind_events?.();
		}
		while (waiting.length) gc.count(waiting.shift());
	};
	document.addEventListener('load', (e) => e.target?.dataset?.goatcounter && send(), true);
	document.addEventListener('visibilitychange', send);
	// What waits is dropped as the yes is taken back, so a later yes never sends it.
	new MutationObserver(send).observe(root, { attributes: true, attributeFilter: [${JSON.stringify(CONSENT_CHOICE_ATTR)}] });
	addEventListener('pagehide', (e) => (away = e.persisted));
	addEventListener('pageshow', (e) => {
		if (!e.persisted) return;
		away = false;
		if (started) waiting.push({ ...view(location.href, document.title), referrer: '' });
		send();
	});
	window.soGoatCounter = {
		start() {
			started = true;
			asked = root.hasAttribute(${JSON.stringify(CONSENT_CHOICE_ATTR)});
			// A page already told of is the one these tags run on.
			if (waiting.length) return send();
			const first = view(location.href, document.title);
			waiting.push(first);
			if (document.readyState !== 'loading') return send();
			// The title and the canonical link may come after these tags.
			reading = true;
			document.addEventListener('DOMContentLoaded', () => {
				reading = false;
				// Only while it is still the page in view: one moved to meanwhile has its own place in the queue.
				if (waiting.length === 1 && waiting[0] === first) Object.assign(first, view(location.href, document.title));
				send();
			});
		}
	};
	return ({ url, title }) => {
		// No referrer: it would be the first page's again.
		waiting.push({ ...view(url, title), referrer: '' });
		send();
	};
})()`;

/** Where a script or collector of the author's own Umami reports visits: its tracker adds this to the host it is given. */
const UMAMI_SEND = '/api/send';

/**
 * Where Plausible's script is served from and reports to (#3618): the script and collector addresses the author gave,
 * else their own address's (`host`), else plausible.io's. A script given alone reports where Plausible's proxy guides
 * put it beside the script: /stats/js/script.js to /stats/api/event. `own`: any of them is the author's own.
 */
function plausibleAddresses(s: Readonly<Record<string, string>>): { script: string; collector: string; own: boolean } {
  const script = s.script || `${s.host || PLAUSIBLE_HOST}/js/${PLAUSIBLE_ID.test(s.site) ? s.site : 'script'}.js`;
  const collector =
    s.collector ||
    (s.script && !s.host ? `${directory(s.script).replace(/\/js$/, '')}/api/event` : `${s.host || PLAUSIBLE_HOST}/api/event`);
  return { script, collector, own: Boolean(s.host || s.script || s.collector) };
}

/**
 * Where Umami's script is served from and reports to (#3618), as plausibleAddresses: a script given alone reports from
 * its own directory, as Umami's tracker does by itself. `hostUrl`: the tracker's data-host-url, written only when a
 * script or collector address is given, so an address alone (`host`) keeps the tag it always had.
 */
function umamiAddresses(s: Readonly<Record<string, string>>): { script: string; collector: string; hostUrl: string | null; own: boolean } {
  const script = s.script || `${s.host || UMAMI_HOST}/script.js`;
  const collector = s.collector || (s.script && !s.host ? `${directory(s.script)}${UMAMI_SEND}` : `${s.host || UMAMI_HOST}${UMAMI_SEND}`);
  // "/" for a collector at the site's own /api/send: an empty data-host-url would be no host at all.
  const hostUrl = s.script || s.collector ? collector.slice(0, -UMAMI_SEND.length) || '/' : null;
  return { script, collector, hostUrl, own: Boolean(s.host || s.script || s.collector) };
}

/**
 * A setting chosen from a few values: absent, or "", it is the first (its default), so a site that never chose has the
 * one the integration starts with.
 */
function choice(key: string, label: string, info: string, options: ReadonlyArray<{ value: string; label: string }>): IntegrationField {
  return {
    key,
    label,
    info,
    placeholder: '',
    max: Math.max(...options.map((o) => o.value.length)),
    optional: true,
    options,
    text: (v) => trimmed(v).toLowerCase() || options[0].value,
    problem: (v) => (options.some((o) => o.value === v) ? null : `Choose ${options.map((o) => o.label).join(' or ')}.`)
  };
}

/** PostHog Cloud's regions: where events go, where its code is served from, and its app. */
export const POSTHOG_REGIONS = {
  us: { api: 'https://us.i.posthog.com', assets: 'https://us-assets.i.posthog.com', app: 'https://us.posthog.com' },
  eu: { api: 'https://eu.i.posthog.com', assets: 'https://eu-assets.i.posthog.com', app: 'https://eu.posthog.com' }
} as const;
/** Where PostHog's snippet loads its code from, after the address it sends to (its own region's, or the author's proxy). */
export const POSTHOG_SCRIPT_PATH = '/static/array.js';
/**
 * PostHog's own snippet (https://posthog.com/docs/libraries/js), as PostHog publishes it: a stand-in `posthog` that
 * queues calls, and the script that replaces it, loaded from the address `init` is given.
 */
const POSTHOG_SNIPPET =
  '!function(t,e){var o,n,p,r;e.__SV||(window.posthog=e,e._i=[],e.init=function(i,s,a){function g(t,e){var o=e.split(".");2==o.length&&(t=t[o[0]],e=o[1]),t[e]=function(){t.push([e].concat(Array.prototype.slice.call(arguments,0)))}}(p=t.createElement("script")).type="text/javascript",p.crossOrigin="anonymous",p.async=!0,p.src=s.api_host.replace(".i.posthog.com","-assets.i.posthog.com")+"/static/array.js",(r=t.getElementsByTagName("script")[0]).parentNode.insertBefore(p,r);var u=e;for(void 0!==a?u=e[a]=[]:a="posthog",u.people=u.people||[],Object.defineProperty(u,"toString",{configurable:!0,enumerable:!0,writable:!0,value:function(t){var e="posthog";return"posthog"!==a&&(e+="."+a),t||(e+=" (stub)"),e}}),Object.defineProperty(u.people,"toString",{configurable:!0,enumerable:!0,writable:!0,value:function(){return u.toString(1)+".people (stub)"}}),o="init capture register register_once register_for_session unregister unregister_for_session getFeatureFlag getFeatureFlagResult isFeatureEnabled reloadFeatureFlags updateEarlyAccessFeatureEnrollment getEarlyAccessFeatures on onFeatureFlags onSessionId getSurveys getActiveMatchingSurveys renderSurvey canRenderSurvey getNextSurveyStep identify setPersonProperties group resetGroups setPersonPropertiesForFlags resetPersonPropertiesForFlags setGroupPropertiesForFlags resetGroupPropertiesForFlags reset get_distinct_id getGroups get_session_id get_session_replay_url alias set_config startSessionRecording stopSessionRecording sessionRecordingStarted captureException loadToolbar get_property getSessionProperty createPersonProfile opt_in_capturing opt_out_capturing has_opted_in_capturing has_opted_out_capturing clear_opt_in_out_capturing debug".split(" "),n=0;n<o.length;n++)g(u,o[n]);e._i.push([i,s,a])},e.__SV=1)}(document,window.posthog||[]);';
/** A PostHog project API key: public, made to be in a website's code (a personal API key, phx_…, is never one). */
const POSTHOG_KEY = /^phc_[A-Za-z0-9_-]{8,96}$/;
/** The longest proxy address kept. */
const POSTHOG_PROXY_MAX = 200;
/**
 * The address of the author's own PostHog proxy, as kept: https:// added when it was left out, and the trailing slash
 * dropped, so PostHog's own paths follow it. It may have a path (https://www.example.com/ingest), which a proxy on the
 * site's own host often has. Anything else (a query, a user name, an address that cannot be read) is kept as typed, for
 * its check to say why.
 */
function posthogProxyText(v: unknown): string {
  const t = trimmed(v);
  if (!t) return '';
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(t) ? t : `https://${t}`);
    return url.username || url.password || url.search || url.hash || /[?#]/.test(t)
      ? t
      : `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
  } catch {
    return t;
  }
}
/** Why a proxy address cannot be used: an https address, with a plain path at most, which needs no escaping in a script. */
function posthogProxyProblem(v: string): string | null {
  const problem =
    'Enter the https:// address your PostHog proxy answers at, such as https://ph.example.com or https://www.example.com/ingest, or leave it empty.';
  try {
    const url = new URL(v);
    // PostHog Cloud's own, or an address PostHog's snippet and code would take for it (the snippet rewrites
    // .i.posthog.com wherever it is in the address, and its code sends to the Cloud itself from any address with one
    // of the Cloud's hosts in it): choosing the region says the same.
    if (
      /(?:^|\.)posthog\.com$/.test(url.hostname) ||
      v.includes('.i.posthog.com') ||
      /https:\/\/(?:app|us|us-assets|eu|eu-assets)(?:\.i)?\.posthog\.com/i.test(v)
    )
      return 'That is PostHog Cloud’s own address: choose its region, and leave this empty.';
    const path = url.pathname.replace(/\/$/, '');
    return url.protocol === 'https:' && HOST.test(url.hostname) && /^(?:\/[A-Za-z0-9._~-]+)*$/.test(path) && `${url.origin}${path}` === v
      ? null
      : problem;
  } catch {
    return problem;
  }
}
/** PostHog's region as kept, US for any other. */
const posthogRegion = (s: Readonly<Record<string, string>>) => (s.region === 'eu' ? POSTHOG_REGIONS.eu : POSTHOG_REGIONS.us);

/** A Matomo Cloud instance's host: its own name under matomo.cloud, or innocraft.cloud as Matomo Cloud was called before. */
const MATOMO_CLOUD = /^(?!cdn\.)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.(?:matomo|innocraft)\.cloud$/;
/** Where Matomo Cloud's own snippet loads an instance's tracker from: …/<instance host>/matomo.js. */
export const MATOMO_CDN = 'https://cdn.matomo.cloud';
/** The tracker's own files, which a pasted address may end with. */
const MATOMO_FILE = /\/(?:index\.php|(?:matomo|piwik)\.(?:js|php))$/i;

/**
 * A Matomo address as kept: https:// and its host as a browser reads it, then its path as typed, without the trailing
 * slash or a tracker file it was pasted with (https://example.com/matomo). Anything else is kept as typed, for its check
 * to say why.
 */
function matomoHostText(v: unknown): string {
  const t = trimmed(v);
  const parts = /^(?:https:\/\/)?([^/?#\\]+)(\/[^?#]*)?$/i.exec(t);
  if (!parts) return t;
  try {
    const url = new URL(`https://${parts[1]}`);
    return url.username || url.password ? t : `${url.origin}${(parts[2] ?? '').replace(MATOMO_FILE, '/').replace(/\/$/, '')}`;
  } catch {
    return t;
  }
}
/** Why a Matomo address cannot be used: an https address, which may have a path, with nothing in it needing escaping. */
function matomoHostProblem(v: string): string | null {
  const problem =
    'Enter the https:// address of your Matomo, such as https://example.matomo.cloud, or https://example.com/matomo for one you host under a path.';
  const path = /^https:\/\/[^/?#\\]+(\/.*)?$/.exec(v)?.[1];
  if (!/^https:\/\//.test(v) || (path !== undefined && !requestPath(path))) return problem;
  try {
    const url = new URL(v);
    if (url.username || url.password || !HOST.test(url.hostname) || `${url.origin}${path ?? ''}` !== v) return problem;
    if (/^cdn\.(?:matomo|innocraft)\.cloud$/.test(url.hostname))
      return 'That is Matomo Cloud’s script server: enter your own Matomo Cloud address, such as https://example.matomo.cloud.';
    return MATOMO_CLOUD.test(url.hostname) && (url.port || path)
      ? 'A Matomo Cloud address is its name alone, such as https://example.matomo.cloud, without a path.'
      : null;
  } catch {
    return problem;
  }
}
/**
 * Where Matomo's tracker is served from and reports to: Matomo Cloud's CDN and its instance (`cloud`), as Cloud's own
 * snippet sets them up, or matomo.js and matomo.php at the author's own Matomo.
 */
function matomoAddresses(s: Readonly<Record<string, string>>): { script: string; collector: string; cloud: boolean } {
  const host = new URL(s.host).hostname;
  const cloud = MATOMO_CLOUD.test(host);
  return {
    script: cloud && host.endsWith('.matomo.cloud') ? `${MATOMO_CDN}/${host}/matomo.js` : `${s.host}/matomo.js`,
    collector: `${s.host}/matomo.php`,
    cloud
  };
}
/**
 * The cookies Matomo's tracker sets for a site ID: _pk_id.<site>.<hash> and the like, and its test cookie. Another
 * Matomo site's on the same host, and the consent cookies of Matomo's own consent API (which Builder never uses), are
 * left alone.
 */
const matomoCookies = (siteId: string): RegExp =>
  new RegExp(`^(?:_pk_(?:id|ses|ref|cvar|hsr)\\.${siteId}\\.[0-9a-f]{4}|_pk_testcookie(?:\\.${siteId}\\.[0-9a-f]{4})?)$`);
/**
 * The statement a script of Matomo's starts with on a site that asks for consent, which runs only once the visitor has
 * accepted: what it queued is sent only while that yes still holds (MATOMO_SENDS), so a tracker that loads after it is
 * taken back (a reload the page holds up) sends nothing.
 */
const MATOMO_HELD = `const root = document.documentElement, held = root.getAttribute(${JSON.stringify(CONSENT_CHOICE_ATTR)}) === 'accept';`;
const MATOMO_SENDS = `if (held && root.getAttribute(${JSON.stringify(CONSENT_CHOICE_ATTR)}) !== 'accept') return;`;

/** The integrations Builder offers, in the order Site settings lists them. */
export const INTEGRATIONS: readonly Integration[] = [
  {
    id: 'fathom',
    name: 'Fathom Analytics',
    category: 'cookieless',
    rank: 3,
    terms: ['analytics', 'stats', 'tracking', 'cookieless', 'privacy', 'EU', 'GDPR'],
    summary: 'Privacy-first visit counts.',
    links: { service: 'https://app.usefathom.com/', setting: 'https://usefathom.com/docs/script/embed' },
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
    tags: (s) => `<script src="${FATHOM_SCRIPT}" data-site="${s.siteId}" data-spa="auto" data-canonical="false" defer></script>`,
    origins: [new URL(FATHOM_SCRIPT).origin],
    // An event of Fathom's has a name and nothing else (bar a value in cents), so the form's name goes in it.
    formEvent: () => ({
      ready: 'window.fathom?.trackEvent',
      send: `(form) => window.fathom.trackEvent(${JSON.stringify(`${FORM_EVENT_NAME}: `)} + form)`
    }),
    // https://usefathom.com/docs/events/overview: only once its script has loaded, which keeps no queue before.
    event: () => '(name) => window.fathom?.trackEvent?.(name)'
  },
  {
    id: 'plausible',
    name: 'Plausible Analytics',
    category: 'cookieless',
    rank: 2,
    terms: ['analytics', 'stats', 'tracking', 'cookieless', 'privacy', 'EU', 'GDPR', 'open source', 'self-hosted'],
    summary: 'Simple, open-source visit counts.',
    links: { service: 'https://plausible.io/sites', setting: 'https://plausible.io/docs/plausible-script' },
    setup: `Add the site’s domain in Plausible too: it counts visits only to a site added there. To see the forms sent, add “${FORM_EVENT_NAME}” as a custom event goal in Plausible.`,
    fields: [
      {
        key: 'site',
        label: 'Domain or script ID',
        siteDomain: true,
        info: 'The site’s domain as you added it in Plausible (example.com), or the script ID in its Site installation snippet (pa-…, from …/js/pa-….js).',
        placeholder: 'example.com',
        max: 253,
        missing: 'Enter the site’s domain as you added it in Plausible, or the script ID from its snippet.',
        takesAddress: true,
        // Only a whole script ID's address says where the script is served from.
        fills: (v) => {
          const script = plausibleScript(v);
          return script && PLAUSIBLE_ID.test(script.id) ? { host: script.host } : null;
        },
        text: plausibleSiteText,
        problem: (v) =>
          PLAUSIBLE_ID.test(v) || (HOST.test(v) && v.includes('.'))
            ? null
            : 'Enter the domain as Plausible knows the site (example.com), or the script ID from its snippet (pa-…).'
      },
      {
        key: 'host',
        label: 'Custom domain',
        info: 'Only for Plausible you host yourself, or serve from your own domain: the address it is served from, such as https://plausible.example.com. Leave it empty for plausible.io.',
        placeholder: PLAUSIBLE_HOST,
        max: ADDRESS_MAX,
        optional: true,
        takesAddress: true,
        text: addressText,
        problem: (v) => addressProblem(v, 'Plausible')
      },
      requestField(
        'script',
        'Only for Plausible served through a proxy or under another name: the script’s full address, such as /stats/js/script.js on your own domain. Leave it empty to use the custom domain’s /js/script.js, or plausible.io’s.',
        '/stats/js/script.js'
      ),
      requestField(
        'collector',
        'Only for Plausible served through a proxy: where it sends visits, such as /stats/api/event on your own domain. Leave it empty to use the custom domain’s /api/event, or the one beside the script address.',
        '/stats/api/event'
      )
    ],
    // A domain and a script ID are letters, digits, dots and dashes, and an address an origin or a path of unreserved
    // characters: none needs escaping.
    tags: (s) => {
      const { script, collector, own } = plausibleAddresses(s);
      // Where the script reports, said only when an address of its own was given: an origin alone keeps its old tag.
      const api = s.script || s.collector ? ` data-api="${collector}"` : '';
      if (!PLAUSIBLE_ID.test(s.site)) return `<script defer data-domain="${s.site}"${api} src="${script}"></script>`;
      // The site's own script, and the queue its snippet sets up, sending its events to the author's own address.
      const options = own ? `{ endpoint: ${JSON.stringify(collector)} }` : '';
      return `<script async src="${script}"></script>\n<script>window.plausible = window.plausible || function () { (plausible.q = plausible.q || []).push(arguments); };\nplausible.init = plausible.init || function (i) { plausible.o = i || {}; };\nplausible.init(${options});</script>`;
    },
    origins: [PLAUSIBLE_HOST],
    ownRequests: (s) => {
      const { script, collector, own } = plausibleAddresses(s);
      return own ? [script, collector] : [];
    },
    // Its callback runs once the event has been sent (or ignored, or failed): https://plausible.io/docs/custom-event-goals
    formEvent: () => ({
      ready: 'window.plausible',
      send: `(form) => new Promise((done) => window.plausible(${JSON.stringify(FORM_EVENT_NAME)}, { props: { form }, callback: () => done() }))`
    }),
    // https://plausible.io/docs/custom-event-goals: the queue its snippet sets up, which either script reads once it
    // loads, so an event before then still counts. It shows once the site has a custom event goal of that name.
    event: () =>
      '(name, url) => (window.plausible = window.plausible || function () { (plausible.q = plausible.q || []).push(arguments); })(name, { props: { url } })'
  },
  {
    id: 'simpleAnalytics',
    name: 'Simple Analytics',
    category: 'cookieless',
    rank: 6,
    terms: ['analytics', 'stats', 'tracking', 'events', 'cookieless', 'privacy', 'EU', 'GDPR'],
    summary: 'Privacy-first visit counts.',
    links: { service: 'https://dashboard.simpleanalytics.com/', setting: 'https://docs.simpleanalytics.com/script' },
    setup: 'Add the site’s domain in Simple Analytics too: it counts visits only to a website added there.',
    fields: [
      {
        key: 'hostname',
        label: 'Hostname',
        info: 'Only to count visits under another website in Simple Analytics, such as a staging copy counted as the live site: that website’s domain (example.com). Leave it empty to count each visit under the domain it is made on.',
        placeholder: 'example.com',
        max: 253,
        optional: true,
        text: hostText,
        problem: (v) =>
          HOST.test(v) && v.includes('.')
            ? null
            : 'Enter the domain of the website in Simple Analytics to count visits under (example.com), or leave it empty.'
      }
    ],
    // A domain is letters, digits, dots and dashes: it needs no escaping.
    tags: (s) => `<script async src="${SIMPLE_ANALYTICS_SCRIPT}"${s.hostname ? ` data-hostname="${s.hostname}"` : ''}></script>`,
    origins: [new URL(SIMPLE_ANALYTICS_SCRIPT).origin, SIMPLE_ANALYTICS_REPORTS],
    // Its event names are letters, digits and underscores (anything else it turns into an underscore), so it takes
    // Google Analytics' name; its callback runs once the event has been sent, or failed: https://docs.simpleanalytics.com/events
    formEvent: () => ({
      ready: 'window.sa_event',
      send: `(form) => new Promise((done) => window.sa_event(${JSON.stringify(GA_FORM_EVENT_NAME)}, { form }, () => done()))`
    }),
    // https://docs.simpleanalytics.com/events: only once its script has loaded. It turns the name's spaces and
    // punctuation into underscores itself.
    event: () => '(name, url) => window.sa_event?.(name, { url })'
  },
  {
    id: 'pirsch',
    name: 'Pirsch',
    category: 'cookieless',
    rank: 7,
    terms: ['analytics', 'stats', 'tracking', 'events', 'cookieless', 'privacy', 'EU', 'GDPR'],
    summary: 'Privacy-friendly visit counts.',
    links: { service: 'https://dashboard.pirsch.io/', setting: 'https://docs.pirsch.io/get-started/frontend-integration' },
    fields: [
      {
        key: 'code',
        label: 'Identification code',
        info: 'The code in your Pirsch dashboard’s Integration settings, also in its snippet as data-code.',
        placeholder: 'zddEQ4e6QGDno9GCe6dofGgWARPEyJWt',
        max: 32,
        missing: 'Enter the identification code from your Pirsch dashboard’s Integration settings.',
        text: trimmed,
        problem: (v) =>
          /^[A-Za-z0-9]{32}$/.test(v) ? null : 'A Pirsch identification code is 32 letters and digits, from its snippet’s data-code.'
      }
    ],
    // The code is letters and digits alone, so it needs no escaping. The script finds its settings by its ID.
    tags: (s) => `<script defer src="${PIRSCH_SCRIPT}" id="pianjs" data-code="${s.code}"></script>`,
    origins: [new URL(PIRSCH_SCRIPT).origin],
    // pirsch() returns the promise of its report, and its metadata values are text: https://docs.pirsch.io/advanced/events
    formEvent: () => ({ ready: 'window.pirsch', send: `(form) => window.pirsch(${JSON.stringify(FORM_EVENT_NAME)}, { meta: { form } })` }),
    // https://docs.pirsch.io/advanced/events: only once its script has loaded.
    event: () => '(name, url) => window.pirsch?.(name, { meta: { url } })'
  },
  {
    id: 'umami',
    name: 'Umami',
    category: 'cookieless',
    rank: 4,
    terms: ['analytics', 'stats', 'tracking', 'events', 'cookieless', 'privacy', 'GDPR', 'open source', 'self-hosted'],
    summary: 'Open-source visit counts and events.',
    links: { service: 'https://cloud.umami.is/', setting: 'https://docs.umami.is/docs/collect-data' },
    fields: [
      {
        key: 'websiteId',
        label: 'Website ID',
        info: 'The ID in your Umami website’s settings, also in its tracking code as data-website-id.',
        placeholder: '94db1cb1-74f4-4a40-ad6c-962362670409',
        max: 36,
        missing: 'Enter the website ID from your Umami website’s settings.',
        text: (v) => trimmed(v).toLowerCase(),
        problem: (v) =>
          /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(v)
            ? null
            : 'An Umami website ID looks like 94db1cb1-74f4-4a40-ad6c-962362670409.'
      },
      {
        key: 'host',
        label: 'Custom domain',
        info: 'Only for Umami you host yourself: the address it is served from, such as https://umami.example.com. Leave it empty for Umami Cloud.',
        placeholder: UMAMI_HOST,
        max: ADDRESS_MAX,
        optional: true,
        takesAddress: true,
        text: addressText,
        problem: (v) => addressProblem(v, 'Umami')
      },
      requestField(
        'script',
        'Only for Umami served through a proxy or under another name: the script’s full address, such as /stats/script.js on your own domain. Leave it empty to use the custom domain’s /script.js, or Umami Cloud’s.',
        '/stats/script.js'
      ),
      requestField(
        'collector',
        'Only for Umami served through a proxy: where it sends visits, ending /api/send, such as /stats/api/send on your own domain. Leave it empty to use the custom domain’s, or the one beside the script address.',
        '/stats/api/send',
        (v) => (v.endsWith(UMAMI_SEND) ? null : `Umami’s script sends visits to an address ending ${UMAMI_SEND}, such as /stats/api/send.`)
      )
    ],
    tags: (s) => {
      const { script, hostUrl } = umamiAddresses(s);
      return `<script defer src="${script}" data-website-id="${s.websiteId}"${hostUrl ? ` data-host-url="${hostUrl}"` : ''} data-exclude-hash="true"></script>`;
    },
    origins: [UMAMI_HOST, ...UMAMI_REPORTS],
    ownRequests: (s) => {
      const { script, collector, own } = umamiAddresses(s);
      return own ? [script, collector] : [];
    },
    // umami.track returns the promise of its report: https://docs.umami.is/docs/tracker-functions
    formEvent: () => ({ ready: 'window.umami?.track', send: `(form) => window.umami.track(${JSON.stringify(FORM_EVENT_NAME)}, { form })` }),
    // https://docs.umami.is/docs/tracker-functions: only once its script has loaded.
    event: () => '(name, url) => window.umami?.track?.(name, { url })'
  },
  {
    id: 'rybbit',
    name: 'Rybbit',
    category: 'cookieless',
    rank: 8,
    terms: ['analytics', 'stats', 'tracking', 'events', 'cookieless', 'privacy', 'GDPR', 'open source', 'self-hosted'],
    summary: 'Open-source visit counts and events.',
    links: { service: 'https://app.rybbit.io/', setting: 'https://rybbit.com/docs/script' },
    fields: [
      {
        key: 'siteId',
        label: 'Site ID',
        info: 'The ID in your Rybbit site’s settings, also in its tracking script as data-site-id.',
        placeholder: 'a1b2c3d4e5f6',
        max: 12,
        missing: 'Enter the site ID from your Rybbit site’s settings.',
        text: (v) => trimmed(v).toLowerCase(),
        problem: (v) =>
          rybbitSiteId(v) ? null : 'A Rybbit site ID is 12 letters and digits, such as a1b2c3d4e5f6, or an older site’s number.'
      },
      {
        key: 'host',
        label: 'Custom domain',
        info: 'Only for Rybbit you host yourself: the address it is served from, such as https://rybbit.example.com. Leave it empty for Rybbit Cloud.',
        placeholder: RYBBIT_HOST,
        max: ADDRESS_MAX,
        optional: true,
        takesAddress: true,
        text: addressText,
        problem: (v) => addressProblem(v, 'Rybbit')
      }
    ],
    // The ID is hex or digits alone, and the address an origin: neither needs escaping.
    tags: (s) => `<script defer src="${s.host || RYBBIT_HOST}/api/script.js" data-site-id="${s.siteId}"></script>`,
    origins: [RYBBIT_HOST],
    // The script, the site's tracking settings it fetches first, and everywhere it reports.
    ownRequests: (s) =>
      s.host
        ? [
            '/api/script.js',
            `/api/site/tracking-config/${s.siteId}`,
            '/api/track',
            '/api/identify',
            '/api/replay.js',
            `/api/session-replay/record/${s.siteId}`,
            `/api/site/${s.siteId}/feature-flags/evaluate`
          ].map((path) => `${s.host}${path}`)
        : [],
    // rybbit.event queues until the site's tracking settings arrive, then sends: https://rybbit.com/docs/track-events
    formEvent: () => ({
      ready: 'window.rybbit?.event',
      send: `(form) => window.rybbit.event(${JSON.stringify(FORM_EVENT_NAME)}, { form })`
    }),
    // https://rybbit.com/docs/track-events: only once its script has loaded.
    event: () => '(name, url) => window.rybbit?.event?.(name, { url })'
  },
  {
    id: 'goatcounter',
    name: 'GoatCounter',
    category: 'cookieless',
    rank: 9,
    terms: ['analytics', 'stats', 'tracking', 'events', 'cookieless', 'privacy', 'GDPR', 'open source', 'self-hosted', 'free'],
    summary: 'Open-source visit counts, without cookies. Free for non-commercial sites.',
    links: { service: 'https://www.goatcounter.com/', setting: 'https://www.goatcounter.com/help/js' },
    fields: [
      {
        key: 'site',
        label: 'Code or collector address',
        info: 'Your account’s code (mycode, from mycode.goatcounter.com). For GoatCounter you host yourself, its full collector address, such as https://stats.example.com/count.',
        placeholder: 'mycode',
        max: ADDRESS_MAX,
        missing: 'Enter your GoatCounter code, or your own instance’s collector address.',
        takesAddress: true,
        text: goatcounterText,
        problem: goatcounterProblem
      }
    ],
    // A code is letters, digits and dashes, and an address an origin and a path of unreserved characters: neither needs escaping.
    tags: (s) =>
      `<script>window.soGoatCounter?.start();</script>\n<script data-goatcounter="${goatcounterCollector(s.site)}" data-goatcounter-settings='{"no_onload": true}' async src="${GOATCOUNTER_SCRIPT}"></script>`,
    pageChanges: () => GOATCOUNTER_QUEUE,
    origins: [new URL(GOATCOUNTER_SCRIPT).origin],
    ownRequests: (s) => (GOATCOUNTER_CODE.test(s.site) ? [] : [s.site]),
    // An event is a count of its own path (https://www.goatcounter.com/help/events).
    formEvent: () => ({
      ready: 'window.goatcounter?.count',
      send: `(form) => window.goatcounter.count({ path: ${JSON.stringify(`${FORM_EVENT_NAME}: `)} + form, title: ${JSON.stringify(FORM_EVENT_NAME)}, referrer: '', event: true })`
    })
  },
  {
    id: 'cloudflare',
    name: 'Cloudflare Web Analytics',
    category: 'cookieless',
    rank: 1,
    terms: ['analytics', 'stats', 'tracking', 'cookieless', 'privacy', 'free', 'page speed', 'web vitals'],
    summary: 'Free, privacy-first visit counts and page speed.',
    links: {
      service: 'https://dash.cloudflare.com/?to=/:account/web-analytics',
      setting: 'https://developers.cloudflare.com/web-analytics/get-started/'
    },
    setup:
      'If the site is proxied through Cloudflare, set its Web Analytics up with the JS snippet, not automatic setup: Cloudflare’s own beacon would load before visitors are asked.',
    fields: [
      {
        key: 'token',
        label: 'Token',
        info: 'The token in your site’s JS snippet in Cloudflare Web Analytics, after "token":.',
        placeholder: '0123456789abcdef0123456789abcdef',
        max: 32,
        missing: 'Enter the token from your site’s JS snippet in Cloudflare Web Analytics.',
        text: (v) => trimmed(v).toLowerCase(),
        problem: (v) =>
          /^[0-9a-f]{32}$/.test(v) ? null : 'A Cloudflare Web Analytics token is 32 letters and digits, from your site’s JS snippet.'
      }
    ],
    // The token is hex alone, so the attribute's JSON needs no escaping.
    tags: (s) => `<script defer src="${CLOUDFLARE_BEACON}" data-cf-beacon='{"token": "${s.token}"}'></script>`,
    origins: [new URL(CLOUDFLARE_BEACON).origin, CLOUDFLARE_REPORTS]
  },
  {
    id: 'clarity',
    name: 'Microsoft Clarity',
    category: 'behavior',
    rank: 1,
    terms: ['Microsoft', 'heatmaps', 'session recordings', 'session replay', 'analytics', 'cookies'],
    summary: 'Heatmaps and recordings of visitors’ sessions. Sets cookies.',
    links: {
      service: 'https://clarity.microsoft.com/projects',
      setting: 'https://learn.microsoft.com/en-us/clarity/setup-and-installation/clarity-setup'
    },
    // Its own on the site's domain, as Clarity's cookie list names them: _clck (its user ID) and _clsk (the session).
    cookies: /^_cl(?:ck|sk)$/,
    handover: 'it records visitors’ sessions',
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
    // has loaded (the consent signal, a sent form) waits for it, as Microsoft's own snippet sets it up.
    tags: (s) =>
      `<script>window.clarity = window.clarity || function () { (clarity.q = clarity.q || []).push(arguments); };</script>\n<script async src="${CLARITY_TAG}${s.projectId}"></script>`,
    // It is added for analytics, not advertising: advertising storage stays denied.
    consent: () => ({
      granted: `<script>clarity('consentv2', { ad_Storage: 'denied', analytics_Storage: 'granted' });</script>`,
      denied: `if (typeof window.clarity === 'function') window.clarity('consentv2', { ad_Storage: 'denied', analytics_Storage: 'denied' });`
    }),
    origins: [new URL(CLARITY_TAG).origin, ...CLARITY_REPORTS],
    // An event of Clarity's (its client API's clarity('event', name)) is a name alone, so the form's name goes in it.
    formEvent: () => ({
      ready: 'window.clarity',
      send: `(form) => window.clarity('event', ${JSON.stringify(`${FORM_EVENT_NAME}: `)} + form)`
    }),
    // A name alone, through the queue its tags set up, so an event before its tag has loaded still counts.
    event: () => "(name) => window.clarity?.('event', name)"
  },
  {
    id: 'googleAnalytics',
    name: 'Google Analytics',
    category: 'advertising',
    rank: 1,
    terms: ['analytics', 'stats', 'tracking', 'GA', 'GA4', 'gtag', 'Google', 'cookies'],
    summary: 'Visits and how they use the site, in Google Analytics 4.',
    links: { service: 'https://analytics.google.com/', setting: 'https://support.google.com/analytics/answer/9539598' },
    setup:
      'Keep Page changes based on browser history events on in the data stream’s Enhanced measurement settings, or pages opened without a reload go uncounted.',
    // gtag.js's own: _ga, a stream's _ga_<id>, _gid, and the throttling _gat (with a tag's suffix as gtag names it).
    cookies: /^(?:_ga(?:_.+)?|_gid|_gat(?:_(?:gtag_)?(?:UA|G)[-_].+)?)$/,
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
    googleTagId: (s) => s.measurementId,
    googleConsent: ['analytics_storage'],
    origins: [new URL(GTAG_SCRIPT).origin, ...GOOGLE_ANALYTICS_REPORTS],
    // To this measurement ID alone (never another tag the head code configures), with a callback once it has been sent:
    // https://developers.google.com/tag-platform/gtagjs/routing
    formEvent: (s) => ({
      ready: 'window.gtag',
      send: `(form) => new Promise((done) => window.gtag('event', ${JSON.stringify(GA_FORM_EVENT_NAME)}, { form_id: form, send_to: ${JSON.stringify(s.measurementId)}, event_callback: () => done(), event_timeout: 1000 }))`
    }),
    // https://developers.google.com/tag-platform/gtagjs/reference: through the Google tag's queue, to this stream,
    // under a name Google Analytics takes (googleEventName). The ID is G- and letters and digits alone.
    event: (s) => `(name, url) => window.gtag?.('event', googleEventName(name), { send_to: '${s.measurementId}', link_url: url })`
  },
  {
    id: 'googleAds',
    name: 'Google Ads',
    category: 'advertising',
    rank: 2,
    terms: ['Google', 'AdWords', 'ads', 'advertising', 'conversion tracking', 'conversions', 'AW', 'gtag', 'cookies'],
    summary:
      'Records the forms visitors send as a Google Ads conversion, so Google can optimize your campaigns. Sets cookies for advertising.',
    links: { service: 'https://ads.google.com/', setting: 'https://support.google.com/google-ads/answer/6331304' },
    setup:
      'In Google Ads, make a website conversion action set up with code (Goals > Conversions), and copy the conversion ID and label from its event snippet’s send_to (AW-…/…).',
    // Its own on the site's domain: the conversion linker's _gcl_au, and the ad click IDs it keeps (_gcl_aw, _gcl_dc, _gcl_gb…).
    cookies: /^_gcl_[a-z]+$/,
    advertising: true,
    handover: 'it is the Google tag of the site’s Google Ads account',
    // What measuring a conversion needs: its cookies, and sending what it learns of the visitor to Google for ads.
    // Personalised ads (remarketing) are not what it is added for, so ad_personalization stays denied.
    googleConsent: ['ad_storage', 'ad_user_data'],
    fields: [
      {
        key: 'conversionId',
        label: 'Conversion ID',
        info: 'Your Google Ads account’s Google tag ID, starting AW-: in a conversion action’s event snippet it is the part of send_to before the slash.',
        placeholder: 'AW-123456789',
        // Room for a whole send_to typed for it, so its check says to split it rather than that it is too long.
        max: 100,
        missing: 'Enter the conversion ID from Google Ads, starting AW-.',
        // A whole send_to pasted for it (from a conversion action's event snippet) is split into the ID and its label.
        takesAddress: true,
        // A label is another account's once the ID changes.
        resets: ['label'],
        fills: (v) => {
          const sendTo = googleAdsSendTo(v);
          return sendTo ? { conversionId: sendTo.id, label: sendTo.label } : null;
        },
        text: googleAdsIdText,
        problem: (v) =>
          googleAdsSendTo(v)
            ? 'Enter the conversion ID alone (the part of send_to before the slash), and the label after the slash as the conversion label.'
            : GOOGLE_ADS_ID.test(v)
              ? null
              : 'A Google Ads conversion ID starts AW- and has digits after it, such as AW-123456789.'
      },
      {
        key: 'label',
        label: 'Conversion label',
        info: 'The label of the conversion action each form sent counts as: in its event snippet it is the part of send_to after the slash. Leave it empty to add the tag alone, recording no conversion.',
        placeholder: 'AbC-D_efG123',
        max: 64,
        optional: true,
        text: trimmed,
        problem: (v) =>
          GOOGLE_ADS_LABEL.test(v)
            ? null
            : 'A conversion label is the letters, digits, dashes and underscores after the slash in send_to, such as AbC-D_efG123.'
      }
    ],
    status: (s) =>
      s.label
        ? 'Sets cookies for advertising, and records each form the website sends as the conversion.'
        : 'Sets cookies for advertising. Records no conversion until it has a conversion label.',
    googleTagId: (s) => s.conversionId,
    // The Google tag hears a withdrawal on its queue (consentDenials); this forgets the ad click the conversion linker
    // may have kept in local storage beside its cookies. Granted, there is nothing of its own to say.
    consent: () => ({ granted: '', denied: `try { localStorage.removeItem('_gcl_ls'); } catch {}` }),
    origins: [new URL(GTAG_SCRIPT).origin, ...GOOGLE_ADS_REPORTS],
    // The conversion, to this conversion action alone, with a callback once it has been sent:
    // https://support.google.com/google-ads/answer/6331304 and https://developers.google.com/tag-platform/gtagjs/routing
    formEvent: (s) =>
      s.label
        ? {
            ready: 'window.gtag',
            send: `() => new Promise((done) => window.gtag('event', 'conversion', { send_to: ${JSON.stringify(`${s.conversionId}/${s.label}`)}, event_callback: () => done(), event_timeout: 1000 }))`
          }
        : null
  },
  {
    id: 'posthog',
    name: 'PostHog',
    category: 'behavior',
    rank: 2,
    terms: [
      'product analytics',
      'analytics',
      'events',
      'session recordings',
      'session replay',
      'heatmaps',
      'autocapture',
      'EU',
      'open source'
    ],
    summary: 'Product analytics: visits, events and, if you choose, session recordings and cookies.',
    links: { service: 'https://app.posthog.com/', setting: 'https://posthog.com/docs/libraries/js' },
    // Its own on the site's domain, with persistence localStorage+cookie: ph_<project API key>_posthog, which holds the
    // visitor's ID (https://posthog.com/docs/libraries/js/persistence). Its opt-out is kept in local storage, not a cookie.
    cookies: /^ph_phc_[A-Za-z0-9_-]+_posthog$/,
    setsCookies: (s) => s.storage === 'cookies',
    fields: [
      {
        key: 'apiKey',
        label: 'Project API key',
        info: 'The project API key in your PostHog project’s settings, starting phc_. It is public, made to be in a website’s code.',
        placeholder: 'phc_…',
        max: 100,
        missing: 'Enter the project API key from your PostHog project’s settings.',
        text: trimmed,
        problem: (v) =>
          POSTHOG_KEY.test(v)
            ? null
            : v.startsWith('phx_')
              ? 'That is a personal API key, which must never be in a website: use the project API key, starting phc_.'
              : 'A PostHog project API key starts phc_, from your project’s settings.'
      },
      choice('region', 'Region', 'Where your PostHog Cloud project is: the address you sign in at, us.posthog.com or eu.posthog.com.', [
        { value: 'us', label: 'US' },
        { value: 'eu', label: 'EU' }
      ]),
      {
        key: 'host',
        label: 'Proxy address',
        info: 'Only for a reverse proxy of your own that passes requests on to PostHog: the address it answers at, such as https://ph.example.com or https://www.example.com/ingest. Leave it empty to send to PostHog Cloud.',
        placeholder: 'https://ph.example.com',
        max: POSTHOG_PROXY_MAX,
        optional: true,
        text: posthogProxyText,
        problem: posthogProxyProblem
      },
      choice(
        'storage',
        'Storage',
        'Memory only: PostHog keeps no visitor ID in the browser, so each visit counts as a new visitor. Cookies: it keeps an ID in a cookie and local storage, to know a visitor who comes back.',
        [
          { value: 'memory', label: 'Memory only' },
          { value: 'cookies', label: 'Cookies' }
        ]
      ),
      choice(
        'recordings',
        'Session recordings',
        'Off: no session is recorded. On: sessions are recorded when your PostHog project has session replay turned on.',
        [
          { value: 'off', label: 'Off' },
          { value: 'on', label: 'On' }
        ]
      ),
      choice(
        'autocapture',
        'Autocapture',
        'Off: PostHog records no clicks, form changes or heatmaps. On: it records them, as your PostHog project allows. Pages seen and left are counted either way.',
        [
          { value: 'off', label: 'Off' },
          { value: 'on', label: 'On' }
        ]
      )
    ],
    status: (s) =>
      `${s.storage === 'cookies' ? 'Sets cookies' : 'Sets no cookies'}, and ${s.recordings === 'on' ? 'records sessions where your PostHog project allows' : 'records no sessions'}.`,
    // The key and the addresses are checked to need no escaping, and JSON writes them as script strings all the same.
    tags: (s) => {
      const options = {
        api_host: s.host || posthogRegion(s).api,
        // Behind a proxy, PostHog's own links (its toolbar) still go to the project's region.
        ...(s.host ? { ui_host: posthogRegion(s).app } : {}),
        // One pageview for the page loaded, and one for each page the website's own navigation shows, Back and Forward
        // too: it follows page changes itself, so it has no pageChanges.
        capture_pageview: 'history_change',
        person_profiles: 'identified_only',
        persistence: s.storage === 'cookies' ? 'localStorage+cookie' : 'memory',
        // Off unless chosen; on, the project's own settings decide.
        ...(s.recordings === 'on' ? {} : { disable_session_recording: true }),
        ...(s.autocapture === 'on' ? {} : { autocapture: false, capture_dead_clicks: false, capture_heatmaps: false })
      };
      return `<script>${POSTHOG_SNIPPET}\nposthog.init(${JSON.stringify(s.apiKey)}, ${JSON.stringify(options)});</script>`;
    },
    // PostHog's opt-out (opt_out_capturing, in posthog-js) is kept in local storage
    // under __ph_opt_in_out_<project API key> whatever its persistence, and holds on every page after it. A withdrawal
    // opts the running PostHog out, so it sends nothing more as the page goes (its page leave included), stops it storing,
    // and forgets the visitor's ID it kept in local and session storage under its project key; the cookie goes with the
    // others (Integration.cookies). The next yes clears that opt-out after its tags, before its code has loaded (the
    // snippet only queues until then), so it starts capturing again with the page it is on.
    consent: (s) => ({
      granted: `<script>try { localStorage.removeItem(${JSON.stringify(`__ph_opt_in_out_${s.apiKey}`)}); } catch {}</script>`,
      denied: `{\n\t\t\tconst ph = window.posthog;\n\t\t\ttry {\n\t\t\t\tif (typeof ph?.opt_out_capturing === 'function') ph.opt_out_capturing(), ph.set_config({ disable_persistence: true });\n\t\t\t} catch {}\n\t\t\tfor (const name of ['localStorage', 'sessionStorage']) {\n\t\t\t\ttry {\n\t\t\t\t\tconst store = window[name];\n\t\t\t\t\tfor (const key of Object.keys(store)) if (key.startsWith(${JSON.stringify(`ph_${s.apiKey}_`)})) store.removeItem(key);\n\t\t\t\t} catch {}\n\t\t\t}\n\t\t}`
    }),
    origins: Object.values(POSTHOG_REGIONS).flatMap((r) => [r.api, r.assets]),
    // Its code, its settings, and where it sends events, flags and recordings, at the proxy.
    ownRequests: (s) =>
      s.host
        ? [
            POSTHOG_SCRIPT_PATH,
            `/array/${s.apiKey}/config.js`,
            `/array/${s.apiKey}/config`,
            '/i/v0/e/',
            '/e/',
            '/flags/',
            '/decide/',
            '/s/'
          ].map((p) => `${s.host}${p}`)
        : [],
    // posthog.capture takes an event's name and properties (https://posthog.com/docs/product-analytics/capture-events),
    // queued by its snippet until its code has loaded, and sent with its next batch or as the page goes: it returns no
    // promise of the report.
    formEvent: () => ({
      ready: 'window.posthog?.capture',
      send: `(form) => { window.posthog.capture(${JSON.stringify(FORM_EVENT_NAME)}, { form }); }`
    }),
    // Queued by its snippet until its code has loaded (https://posthog.com/docs/product-analytics/capture-events).
    event: () => '(name, url) => window.posthog?.capture?.(name, { url })'
  },
  {
    id: 'matomo',
    name: 'Matomo',
    category: 'cookieless',
    rank: 5,
    terms: ['analytics', 'stats', 'tracking', 'events', 'Piwik', 'cookieless', 'privacy', 'GDPR', 'open source', 'self-hosted'],
    summary: 'Open-source analytics, on Matomo Cloud or your own server, with or without cookies.',
    links: { service: 'https://matomo.org/login/', setting: 'https://matomo.org/faq/general/faq_19212/' },
    setup: 'Add the site’s address under Websites in Matomo too: the site ID is the one it gives.',
    fields: [
      {
        key: 'siteId',
        label: 'Site ID',
        info: 'The number Matomo gives the website, under Administration > Websites > Manage, also in its tracking code as setSiteId.',
        placeholder: '1',
        // Room past the longest ID, so a longer one pasted is cut to one out of range, never to another site's ID.
        max: 16,
        missing: 'Enter the site ID from Matomo’s Websites settings.',
        text: trimmed,
        // Matomo's site IDs are unsigned 32-bit numbers.
        problem: (v) => (/^[1-9]\d{0,9}$/.test(v) && Number(v) <= 4_294_967_295 ? null : 'A Matomo site ID is a number, such as 1.')
      },
      {
        key: 'host',
        label: 'Matomo address',
        info: 'Your Matomo Cloud address (https://example.matomo.cloud), or the address of the Matomo you host, with its path if it has one (https://example.com/matomo).',
        placeholder: 'https://example.matomo.cloud',
        max: ADDRESS_MAX,
        missing: 'Enter the address of your Matomo Cloud or your own Matomo.',
        takesAddress: true,
        text: matomoHostText,
        problem: matomoHostProblem
      },
      choice(
        'cookies',
        'Cookie use',
        'Without cookies, Matomo counts visits but cannot tell a returning visitor from a new one. With cookies it can; where visitors must agree to that first, turn on Ask visitors for consent.',
        [
          { value: 'off', label: 'Without cookies' },
          { value: 'on', label: 'With cookies' }
        ]
      )
    ],
    cookies: (s) => matomoCookies(s.siteId),
    setsCookies: (s) => s.cookies === 'on',
    // A yes taken back stops its cookies at once, before the consent script expires them: a tracker already running
    // would otherwise write its visitor cookie again as the page is left (its unload hook), and Matomo applies a queued
    // disableCookies before anything else, so one that loads later (a reload the page holds up) never writes one.
    consent: () => ({ denied: `window._paq.push(['disableCookies']);` }),
    // The site ID is digits and the addresses an https origin and a path of unreserved characters: none needs escaping
    // in the loader's attribute, and the script's strings are JSON all the same. The tracker loads async, as Matomo's own
    // snippet has it, so a slow Matomo never holds up the page; the first page is counted with the address it was opened
    // at and its title as soon as the page has been read (`interactive`: Svelte writes a page's <title> after these
    // tags), ahead of any page change (hydration can finish while a deferred script still holds DOMContentLoaded),
    // however early or late the tracker arrives.
    tags: (s) => {
      const { script, collector } = matomoAddresses(s);
      const commands = [
        ...(s.cookies === 'on' ? [] : ["_paq.push(['disableCookies']);"]),
        `_paq.push(['setTrackerUrl', ${JSON.stringify(collector)}]);`,
        `_paq.push(['setSiteId', ${JSON.stringify(s.siteId)}]);`,
        'const url = location.href;',
        `const count = () => {\n\t\tconst title = document.title;\n\t\t// The tracker, once loaded, has replaced the queue with its own.\n\t\twindow._paq.push([function () {\n\t\t\t${MATOMO_SENDS}\n\t\t\tthis.setCustomUrl(url);\n\t\t\tthis.setDocumentTitle(title);\n\t\t\tthis.trackPageView();\n\t\t}]);\n\t};`,
        // The prototype's method: a form named "addEventListener" on the page would outweigh the document's own.
        "if (document.readyState === 'loading') EventTarget.prototype.addEventListener.call(document, 'readystatechange', count, { once: true });\n\telse count();"
      ];
      return `<script>(() => {\n\tconst _paq = (window._paq = window._paq || []);\n\t${MATOMO_HELD}\n\t${commands.join('\n\t')}\n})();</script>\n<script async src="${script}"></script>`;
    },
    // Each page after the first, with the page before it as where the visitor came from, through the tracker's queue.
    pageChanges: () =>
      `(() => {\n\t\t${MATOMO_HELD}\n\t\tlet previous = location.href;\n\t\treturn (view) => {\n\t\t\tconst referrer = previous;\n\t\t\tprevious = view.url;\n\t\t\t(window._paq = window._paq || []).push([function () {\n\t\t\t\t${MATOMO_SENDS}\n\t\t\t\tthis.setReferrerUrl(referrer);\n\t\t\t\tthis.setCustomUrl(view.url);\n\t\t\t\tthis.setDocumentTitle(view.title);\n\t\t\t\tthis.trackPageView();\n\t\t\t}]);\n\t\t};\n\t})()`,
    // An instance's tracker is its own: no address is the service's whatever the instance, so each is left out alone.
    origins: [],
    ownRequests: (s) => {
      const { script, collector } = matomoAddresses(s);
      return [script, collector];
    },
    authorAddress: (s) => !matomoAddresses(s).cloud,
    // An event in its Behaviour > Events report (category Forms), as https://matomo.org/faq/reports/implement-event-tracking-with-matomo/
    // describes, through the loaded tracker's queue, with its callback once the report has been sent.
    formEvent: () => ({
      ready: 'window.Matomo?.getAsyncTracker',
      send: `(form) => new Promise((done) => window._paq.push(['trackEvent', 'Forms', ${JSON.stringify(FORM_EVENT_NAME)}, form, undefined, undefined, () => done()]))`
    }),
    // An event in its Behaviour > Events report (category Links, the link's address as its name), through the
    // tracker's queue, so one before the tracker has loaded still counts.
    event: () => "(name, url) => (window._paq = window._paq || []).push(['trackEvent', 'Links', name, url])"
  }
];

/** Words as a search compares them: lower case, without accents or punctuation. */
const searchWords = (text: string): string[] =>
  text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);

/**
 * Whether a service answers a search: each word typed starts a word of its name or of one of its terms, so "GA" finds
 * Google Analytics without also finding every name with those letters inside it. Nothing typed finds every service.
 */
export function integrationMatches(i: Integration, query: string): boolean {
  const words = searchWords(query);
  if (!words.length) return !query.trim();
  const own = searchWords([i.name, ...i.terms].join(' '));
  return words.every((w) => own.some((o) => o.startsWith(w)));
}

/** What the Command Menu's Integrations entry is found by besides its label: every service's name and terms. */
export const integrationKeywords = (): string => [...new Set(INTEGRATIONS.flatMap((i) => [i.name, ...i.terms]))].join(' ');

/** An integration by its key. */
export const integration = (id: IntegrationId): Integration => INTEGRATIONS.find((i) => i.id === id)!;

export const isIntegrationId = (v: unknown): v is IntegrationId =>
  typeof v === 'string' && (INTEGRATION_IDS as readonly string[]).includes(v);

/** The site's integrations as stored, or none when a hand edit left them something other than a set of settings. */
function ownIntegrations(site: Pick<SiteDoc, 'integrations'>): Record<string, unknown> {
  const own: unknown = site.integrations;
  return own && typeof own === 'object' && !Array.isArray(own) ? (own as Record<string, unknown>) : {};
}

/** The first key of stored settings that is none of the integration's own, or null. */
const unknownSetting = (id: IntegrationId, settings: object): string | null =>
  Object.keys(settings).find((k) => !integration(id).fields.some((f) => f.key === k)) ?? null;

/** The keys under `site.integrations` (a hand edit) that are no integration Builder has. */
export const unknownIntegrations = (site: Pick<SiteDoc, 'integrations'>): string[] =>
  Object.keys(ownIntegrations(site)).filter((k) => !isIntegrationId(k));

/**
 * Whether the website asks each visitor before analytics and marketing load (SiteDoc.privacyConsent): on, or anything a
 * hand edit left there but off, so a typo never loads trackers unasked.
 */
export const asksConsent = (site: Pick<SiteDoc, 'privacyConsent'>): boolean =>
  site.privacyConsent !== undefined && (site.privacyConsent as unknown) !== false;

/**
 * What an added integration with usable settings says (#3616): only what Builder knows, that its code is in the
 * published website (run once a visitor accepts, while the site asks), never that it loads or that visits are counted. Whether they are
 * (the site published, the ID its own, the domain known to the service) only the service's dashboard can tell.
 */
export const integrationStatus = (site: Pick<SiteDoc, 'privacyConsent'>): string =>
  asksConsent(site)
    ? 'Set up. Its code is on every page of the published website, run once a visitor accepts, never in the editor’s preview.'
    : 'Set up. Its code is on every page of the published website, never in the editor’s preview.';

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
  if (!own || typeof own !== 'object' || Array.isArray(own) || unknownSetting(id, own) !== null) return null;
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
  if (unknown !== null)
    return `“${unknown}” is not one of its settings (${integration(id)
      .fields.map((f) => f.key)
      .join(', ')}).`;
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
export function usableIntegrations(
  site: Pick<SiteDoc, 'integrations'>
): Array<{ integration: Integration; settings: Record<string, string> }> {
  return INTEGRATIONS.flatMap((i) => {
    const settings = integrationSettings(site, i.id);
    return settings ? [{ integration: i, settings }] : [];
  });
}

/** The names of the added services that record events (Integration.event), such as clicks on counted links (#3614). */
export const eventServices = (site: Pick<SiteDoc, 'integrations'>): string[] =>
  usableIntegrations(site).flatMap(({ integration: i }) => (i.event ? [i.name] : []));

/** The services Builder offers that record events, by name, in the order Site settings lists them. */
export const EVENT_SERVICES: readonly string[] = INTEGRATIONS.filter((i) => i.event).map((i) => i.name);

/** Where Cloudflare Turnstile's widget loads from, for a form that asks for its check (generator/turnstile.ts). */
export const TURNSTILE_ORIGIN = 'https://challenges.cloudflare.com';

/** Where the services' own code is served from and reports to, whatever a site's settings. */
export const INTEGRATION_ORIGINS: readonly string[] = [...new Set([...INTEGRATIONS.flatMap((i) => i.origins), TURNSTILE_ORIGIN])];

/** The script and report addresses (origin and path) of the self-hosted integrations of the open project's builds. */
const ownRequests = new Set<string>();
/** Their paths on the site's own domain (a proxy there, #3618), as a build served from this computer asks for them. */
const ownPaths = new Set<string>();

/** Whether a host is this computer, where Builder serves the builds its hidden windows open. */
const thisComputer = (hostname: string): boolean =>
  hostname === '127.0.0.1' || hostname === '[::1]' || hostname === 'localhost' || hostname.endsWith('.localhost');

/**
 * Remembers the addresses of a site's self-hosted integrations (a Plausible, Umami, Rybbit or GoatCounter at the author's own address, a PostHog proxy),
 * so Builder's hidden windows send nothing to them either: called as a website is built to be opened there (an export
 * checking its pages, a review edition). Kept while the project is open, so rechecking an earlier build of the site,
 * made before its address changed, is quiet too. Only those exact addresses: anything else served from the same host
 * still loads. A path on the site's own domain is that path on this computer, where the build is served, and at the
 * site's Public URL, never on another website a hidden window opens.
 */
export function rememberOwnIntegrations(site: Pick<SiteDoc, 'integrations' | 'baseUrl'>): void {
  let published: string | null = null;
  try {
    published = typeof site.baseUrl === 'string' && site.baseUrl ? new URL(site.baseUrl).origin : null;
  } catch {
    // No Public URL to read: the paths are this computer's alone.
  }
  for (const { integration: i, settings } of usableIntegrations(site))
    for (const url of i.ownRequests?.(settings) ?? []) {
      if (!url.startsWith('/')) ownRequests.add(url);
      else {
        ownPaths.add(url);
        if (published && published !== 'null') ownRequests.add(`${published}${url}`);
      }
    }
}

/** Forgets the remembered addresses: their project closed, and the next one's builds remember their own. */
export function forgetOwnIntegrations(): void {
  ownRequests.clear();
  ownPaths.clear();
}

/** Whether a host is a GoatCounter account's (its collector and dashboard), not GoatCounter's own website. */
const goatcounterAccount = (hostname: string): boolean =>
  hostname.endsWith(`.${GOATCOUNTER_DOMAIN}`) && hostname !== `www.${GOATCOUNTER_DOMAIN}`;

/** Whether a request is for an integration's code, reports to one, or loads Turnstile: none goes out from Builder's own hidden windows. */
export function integrationRequest(url: string): boolean {
  try {
    const at = new URL(url);
    return (
      INTEGRATION_ORIGINS.includes(at.origin) ||
      goatcounterAccount(at.hostname) ||
      ownRequests.has(`${at.origin}${at.pathname}`) ||
      (thisComputer(at.hostname) && ownPaths.has(at.pathname))
    );
  } catch {
    return false;
  }
}

/** Whether a script is PostHog's code, wherever a proxy serves it from: its snippet always loads it at POSTHOG_SCRIPT_PATH. */
export function posthogScript(url: string, resourceType: string): boolean {
  try {
    return resourceType === 'script' && new URL(url).pathname.endsWith(POSTHOG_SCRIPT_PATH);
  } catch {
    return false;
  }
}

/**
 * Whether one of Builder's hidden windows leaves a request out: an integration's, or a beacon (navigator.sendBeacon,
 * which analytics in the author's own head code report visits with), so checking a page is never a visit. PostHog's
 * code is left out at any proxy: without it its snippet never starts, so a site whose proxy this run never built (one
 * published before, opened by its address) reports nothing either.
 */
export const quietRequest = (url: string, resourceType: string): boolean =>
  resourceType === 'ping' || integrationRequest(url) || posthogScript(url, resourceType);

/**
 * The tags of the integrations served from the author's own address (a self-hosted Plausible, Umami, Rybbit or GoatCounter, a PostHog proxy): code from an
 * origin Builder does not know, which the assistant changes only with the author's say, as it does the head code
 * (engine/head-code-review.ts).
 */
export function ownAddressTags(site: Pick<SiteDoc, 'integrations'>): string[] {
  return usableIntegrations(site)
    .filter(({ integration: i, settings }) => (i.authorAddress ? i.authorAddress(settings) : (i.ownRequests?.(settings) ?? []).length > 0))
    .map(({ integration: i, settings }) => i.tags?.(settings) ?? '');
}

/** Whether an integration, with these settings, sets the cookies it names (Integration.cookies, Integration.setsCookies). */
export const setsCookies = (i: Integration, settings: Readonly<Record<string, string>>): boolean =>
  !!i.cookies && (i.setsCookies?.(settings) ?? true);

/**
 * The cookies the integrations the website runs set, as one pattern of whole names (RegExp source), or '' when none
 * sets any: all a withdrawal of consent expires, so a cookie another app on the host set under a like name is left alone.
 * One whose settings set none now (PostHog kept in memory) still has its own expired, as it may have set them before.
 */
export function integrationCookies(site: Pick<SiteDoc, 'integrations'>): string {
  const own = usableIntegrations(site).flatMap(({ integration: i, settings }) => {
    const cookies = typeof i.cookies === 'function' ? i.cookies(settings) : i.cookies;
    return cookies ? [`(?:${cookies.source})`] : [];
  });
  return own.join('|');
}

/**
 * The Google tag (gtag.js) for the page's Google services, by their tag IDs (each a letter, a dash, and letters and
 * digits, so none needs escaping in the address or the script): gtag.js loaded once, from the first ID, and each
 * configured in turn, as https://developers.google.com/tag-platform/gtagjs/install describes.
 *
 * On a site that asks visitors for consent (`granted` given) the tag runs only once the visitor has agreed (basic
 * Consent Mode: nothing reaches Google before), and tells Google so in Consent Mode v2, in the order
 * https://developers.google.com/tag-platform/security/guides/consent describes: every signal denied by default, then
 * the visitor's yes for the signals the page's Google services need (Integration.googleConsent: analytics storage for
 * Google Analytics, advertising storage and user data for Google Ads), before the IDs are configured and gtag.js loads.
 * A withdrawal denies them all again before the page reloads (privacy-consent.ts). Without consent asked (`granted`
 * null), it is Google's own snippet.
 */
export function googleTag(ids: readonly string[], granted: readonly GoogleConsentSignal[] | null): string {
  const loader = `<script async src="${GTAG_SCRIPT}?id=${ids[0]}"></script>`;
  const yes = GOOGLE_CONSENT_SIGNALS.filter((s) => granted?.includes(s));
  const commands = [
    'window.dataLayer = window.dataLayer || [];',
    'function gtag() { dataLayer.push(arguments); }',
    ...(granted ? [`gtag('consent', 'default', ${GOOGLE_CONSENT_DENIED});`] : []),
    ...(yes.length ? [`gtag('consent', 'update', { ${yes.map((s) => `${s}: 'granted'`).join(', ')} });`] : []),
    "gtag('js', new Date());",
    ...ids.map((id) => `gtag('config', '${id}');`)
  ];
  const bootstrap = `<script>${commands.join('\n')}</script>`;
  // Asked for consent, the queue is ready before gtag.js reads it.
  return granted ? `${bootstrap}\n${loader}` : `${loader}\n${bootstrap}`;
}

/** Whether the website has the Google tag (googleTag): one of its integrations is a Google service. */
export const usesGoogleTag = (site: Pick<SiteDoc, 'integrations'>): boolean =>
  usableIntegrations(site).some(({ integration: i }) => i.googleTagId);

/**
 * What the services the website runs hear when a visitor's yes no longer holds, before the page reloads
 * (generator/privacy-consent.ts), one script statement each: every consent signal denied on the Google tag's queue (a
 * command on it is a call's arguments, as gtag() pushes them; only a queue the tag made hears it), and each service with
 * a consent API of its own told no (Integration.consent).
 */
export function consentDenials(site: Pick<SiteDoc, 'integrations'>): string[] {
  const google = usesGoogleTag(site)
    ? [
        `if (Array.isArray(window.dataLayer)) window.dataLayer.push((function () { return arguments; })('consent', 'update', ${GOOGLE_CONSENT_DENIED}));`
      ]
    : [];
  return [
    ...google,
    ...usableIntegrations(site).flatMap(({ integration: i, settings }) => (i.consent ? [i.consent(settings).denied] : []))
  ];
}

/**
 * The window event the published website's layout sends after each page a visitor moves to without a reload, for the
 * integrations that ask to hear of it (Integration.pageChanges), with `{ url, title }` as its detail
 * (generator/runtime-files.ts, PAGE_CHANGES_JS).
 */
export const PAGE_CHANGE_EVENT = 'siteorigin:pageview';

/** What each usable integration that asks to hear of page changes is handed them with (Integration.pageChanges). */
function pageChangeCode(site: Pick<SiteDoc, 'integrations'>): Array<{ id: IntegrationId; code: string }> {
  return usableIntegrations(site).flatMap(({ integration: i, settings }) => {
    const code = i.pageChanges?.(settings);
    return code ? [{ id: i.id, code }] : [];
  });
}

/** Whether one of the integrations the website runs asks to hear of each page change (Integration.pageChanges). */
export const tellsPageChanges = (site: Pick<SiteDoc, 'integrations'>): boolean => pageChangeCode(site).length > 0;

/**
 * The classic script that hands an integration each page change, once per document however often it runs: each gets
 * its own copy of the event's detail, so one cannot change what the next hears. On a site that asks for consent it
 * hands on nothing while the visitor's choice is anything but yes: it exists only once they accept, and a yes taken
 * back reloads the page, but a reload the page's own code holds up leaves it in place.
 */
function pageChangeListener(id: IntegrationId, code: string, consent: boolean): string {
  const held = consent
    ? `\n\t\tif (document.documentElement.getAttribute(${JSON.stringify(CONSENT_CHOICE_ATTR)}) !== 'accept') return;`
    : '';
  return `<script>(() => {\n\tconst mark = Symbol.for(${JSON.stringify(`so-page-changes:${id}`)});\n\tif (window[mark]) return;\n\twindow[mark] = true;\n\tconst tell = ${code};\n\taddEventListener(${JSON.stringify(PAGE_CHANGE_EVENT)}, (e) => {${held}\n\t\ttell({ url: e.detail.url, title: e.detail.title });\n\t});\n})();</script>`;
}

/**
 * What the integrations add to the published website's <head>, one tag per line: first the scripts that hand page
 * changes to the integrations that ask for them, so that on a site that asks for consent they are there as soon as
 * the visitor accepts, before any service's own code has loaded; then every integration's own tags, the Google
 * services together, as one Google tag where the first of them stands. On a site that asks, a service with a consent
 * API of its own has what tells it the visitor agreed (Integration.consent) after its tags, as all of it waits for that.
 */
export function integrationHead(site: Pick<SiteDoc, 'integrations' | 'privacyConsent'>): string {
  const usable = usableIntegrations(site);
  const consent = asksConsent(site);
  const listeners = pageChangeCode(site).map(({ id, code }) => pageChangeListener(id, code, consent));
  const google = [...new Set(usable.flatMap(({ integration: i, settings }) => (i.googleTagId ? [i.googleTagId(settings)] : [])))];
  let googled = false;
  const tags = usable.flatMap(({ integration: i, settings }) => {
    const granted = consent ? i.consent?.(settings).granted : undefined;
    if (!i.googleTagId) return granted ? [i.tags(settings), granted] : [i.tags(settings)];
    if (googled) return [];
    googled = true;
    return [googleTag(google, consent ? usable.flatMap(({ integration: g }) => (g.googleTagId ? (g.googleConsent ?? []) : [])) : null)];
  });
  return [...listeners, ...tags].join('\n');
}
