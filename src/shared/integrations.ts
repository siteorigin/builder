/**
 * Integrations (#1485, #1946): services the website works with that SiteOrigin Studio sets up from a setting or two, rather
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
 *   the first page, so SiteOrigin Studio counts every page through a queue of its own (GOATCOUNTER_QUEUE).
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
 * - Ahrefs Web Analytics (#5757): its script with the project's data key (`data-key`), as
 *   https://help.ahrefs.com/en/articles/10247870-about-ahrefs-web-analytics describes. It follows page changes made
 *   without a reload itself, by the whole address: a jump to an anchor on the same page counts too, which none of its
 *   documented settings stops. It also records clicks on links off the site and forms submitted by itself, so SiteOrigin
 *   Studio has it record neither twice (AHREFS_FORMS, and its `event`).
 * - DataFast (#5759): its cookieless script with the website ID and domain (`data-website-id`, `data-domain`), as
 *   https://datafa.st/docs/gdpr-cookieless-tracking describes, never its standard script, which sets cookies. It follows
 *   page changes made without a reload itself, when the path changes: not for a query alone, and it counts one address
 *   once a minute at most when that is also the last one it counted. It also records clicks on links off the site by
 *   itself, apart from its goals (as exit clicks), so a counted link's goal is sent for those too.
 * - Cabin Analytics (#5758): its script (hello.js), with no setting: it counts each visit under the hostname it is made
 *   on, as https://docs.withcabin.com/install describes. It follows page changes made without a reload itself, hearing
 *   the router's history.pushState and every popstate, so a jump to an anchor on the same page counts too.
 * - OpenPanel (#5761): its script (op1.js) with the project's client ID, sending to OpenPanel Cloud or to the author's
 *   own OpenPanel (`apiUrl`), as https://openpanel.dev/docs/sdks/script describes. It counts page changes made without a
 *   reload itself (`trackScreenViews`), by the whole address, so a jump to an anchor counts too. Its own recording of
 *   clicks (`trackOutgoingLinks`, `trackAttributes`) stays off, so a counted link is the one way a click is reported,
 *   and so does session replay. It is given no device ID, so it keeps nothing in the visitor's browser.
 * - Swetrix (#5760): its script, in the cloud or on the author's own server, initialised with the project ID and the
 *   log endpoint (`apiURL`), as https://swetrix.com/docs/swetrix-js-reference describes. Its own page views follow the
 *   address by looking every two seconds, so a quick Back is missed: only its first is let through (trackViews, which
 *   also beats for live visitors and time on site), and it hears of each page after it (Integration.pageChanges). It
 *   counts nothing on localhost or in an automated browser. It keeps nothing it is told before it runs.
 * - Vemetric (#5763): its script (main.js) with the project's token (`data-token`), behind the queue its docs set up
 *   (`window.vmtrcq`), as https://vemetric.com/docs/sdks/html-script describes, never with `data-allow-cookies`. It
 *   follows page changes made without a reload itself (history.pushState, replaceState, popstate and hashchange,
 *   counting one address once while it stays the same), and records clicks on links off the site by itself.
 * - Seline (#5762): its script with the project's token (`data-token`), as https://seline.com/docs/install-seline
 *   describes, never with its cookie settings (`data-cookie`, `data-cookie-on-identify`). It follows page changes made
 *   without a reload itself (history.pushState and popstate), by the path alone: not for a query, a jump to an anchor
 *   or an address changed in place. Its own recording of clicks off the site (`data-outbound`) stays off, so a counted
 *   link is the one way a click is reported.
 * - Clicky (#5764): its script for the numeric site ID (https://static.getclicky.com/<id>.js), as
 *   https://clicky.com/help/custom describes, without its <noscript> image, which would report a visit before any
 *   consent. It sets cookies unless visitor privacy is on in the site's Clicky preferences, which the page cannot know.
 *   Its own following of page changes is off (`history_disable`), as it counts a jump to an anchor too, so
 *   it hears of each page after the first (Integration.pageChanges) through `clicky.log(url, title, 'pageview')`. It
 *   records clicks on links off the site and downloads by itself, as actions; a sent form and a counted link are goals
 *   (`clicky.goal(name)`), which Clicky logs no action for, so no click is an action twice.
 * - Betterloop: its browser script with the project's public write key (data-key), as
 *   https://betterloopai.com/docs/install#sveltekit describes. It tracks pathname changes itself, and records clicks
 *   (by their place on the page, without their text), errors and page speed. It ignores clicks on the consent banner
 *   and Privacy settings, so a Reject can never be the event that sends what it has queued. On withdrawal discard its
 *   queued events, forget its session ID and clear the key from any script that has not finished loading.
 * - Pinterest Tag (#5791): Pinterest's tag (pintrk) with the tag ID, loading https://s.pinimg.com/ct/core.js, as
 *   https://help.pinterest.com/en/business/article/install-the-pinterest-tag describes, without its <noscript> image,
 *   which would report a visit before any consent. It is advertising. It does not follow page changes made without a
 *   reload, so it hears of each page after the first (Integration.pageChanges), and records each form the website sends
 *   as a lead named by the form. On a site that asks for consent, a withdrawal tells it no (`setconsent`), which has
 *   its script forget what it kept, before the page reloads.
 * - TikTok Pixel (#5790): TikTok's base code (ttq) with the pixel ID, loading
 *   https://analytics.tiktok.com/i18n/pixel/events.js, with its Cookie Consent Mode methods (holdConsent, grantConsent,
 *   revokeConsent) on its queue, as https://business-api.tiktok.com/portal/docs/pixel-cookie-consent-mode/v1.3
 *   describes. It is advertising. Its base code's page call counts the first page, and TikTok's own single-page
 *   application measurement each page after it (https://ads.us.tiktok.com/resources/help/article/about-single-page-application-pageview-measurement-for-tiktok-pixel),
 *   so SiteOrigin Studio adds no page calls of its own, which would count each page twice: Site settings says to keep
 *   that measurement on. Each form the website sends is a SubmitForm event named by the form. On a site that asks for
 *   consent, the visitor's yes is granted to it once it loads, and a withdrawal revokes it (`revokeConsent`) before the
 *   page reloads.
 * - LinkedIn Insight Tag (#5788): LinkedIn's base code (lintrk) with the partner ID, loading
 *   https://snap.licdn.com/li.lms-analytics/insight.min.js, as https://www.linkedin.com/help/lms/answer/a418880
 *   describes, without its <noscript> image, which would report a visit before any consent. It is advertising. Its code
 *   follows page changes made without a reload itself (traced in a browser, December 2026: one PAGE_VISIT for each new
 *   address, by push, Back or anchor, none for the same address replaced; LinkedIn calls it Website Actions,
 *   https://www.linkedin.com/help/lms/answer/a1377941), so a lintrk call for each page would report it twice. It records
 *   clicks itself too, by the words on what was clicked, never what is typed. Each form the website sends is the
 *   conversion its conversion ID names, when it has one. LinkedIn has no call to take consent back: a withdrawal quiets
 *   the tag, clears what it kept on the site, and reloads the page without it.
 * - Meta Pixel (#5787): Meta's base code (fbq) with the pixel ID, loading https://connect.facebook.net/en_US/fbevents.js,
 *   as https://developers.facebook.com/docs/meta-pixel/get-started describes, without its <noscript> image, which would
 *   report a visit before any consent. It is advertising. Its code's own counting of page changes is turned off, as it
 *   goes by every change of address (a jump to an anchor, too): it hears of each page after the first
 *   (Integration.pageChanges). Automatic events and automatic advanced matching are turned off in the page, whatever the
 *   pixel's settings, as they read buttons and what visitors type into forms. Each form the website sends is a Lead named
 *   by the form. On a site that asks for consent, a withdrawal revokes it (`fbq('consent', 'revoke')`) before the page
 *   reloads.
 *
 * While the site asks visitors for consent, every integration waits for theirs, cookieless ones included.
 *
 * A published website moves between its pages without reloading (SvelteKit's router). Every service above but
 * GoatCounter, Matomo, Swetrix, the Pinterest Tag and the Meta Pixel follows that itself; one that counts only the page a visitor first opens asks to hear of each page after it
 * (Integration.pageChanges), and the website's layout then tells it (PAGE_CHANGE_EVENT).
 *
 * Every one but Cloudflare's (and Google Ads' without a conversion label, or LinkedIn's without a conversion ID) also counts the forms the website sends (#3613): `formEvent` is its call for one, which
 * the published head's listener makes (generator/form-events.ts). Every one but Cloudflare's and Google Ads' counts
 * clicks on the links an author chose too (#3614): `event` is its call for one, which the published head's click
 * listener makes (generator/link-events.ts). Google Ads records only its conversion, so it has none.
 *
 * tests/e2e/published-analytics.ts builds a site with each and counts what each service's own script reports.
 */
import type { SiteDoc, SiteIntegrations } from './types';
import { commentRequest } from './comments';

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
  'matomo',
  'ahrefs',
  'datafast',
  'cabin',
  'openpanel',
  'swetrix',
  'vemetric',
  'seline',
  'clicky',
  'betterloop',
  'pinterestTag',
  'tiktokPixel',
  'linkedinInsight',
  'metaPixel'
] as const;
export type IntegrationId = (typeof INTEGRATION_IDS)[number];

/**
 * One fact in an added integration's summary: a phrase, a value it was set up with (shown in code type) after it, or
 * both. `name` says what a value is to a screen reader when no phrase names it.
 */
export interface IntegrationFact {
  text?: string;
  value?: string;
  name?: string;
}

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
  /**
   * An address of the author's own that most sites leave empty (a custom domain, a proxy, a script or collector
   * address): Site settings keeps it under More settings while it is empty, so the setting each site needs leads.
   */
  advanced?: true;
  /**
   * What the field says under itself at all times: what leaving it empty does, when that changes what the service
   * records and should not wait behind its info button (a Google Ads conversion label).
   */
  hint?: string;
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

/**
 * What a service is for, as Site settings groups and filters the ones not yet added, in the order it shows the groups:
 * its note while visitors are not asked for consent, and `asked` once they are (no call to turn on what is on).
 */
export const INTEGRATION_CATEGORIES = [
  {
    id: 'cookieless',
    label: 'No cookies',
    heading: 'Visit counts without cookies',
    note: 'These set no cookies unless you turn on a service’s own cookie setting. With Ask visitors for consent on, they still wait for it.',
    asked: 'These set no cookies unless you turn on a service’s own cookie setting, and still wait until a visitor accepts.'
  },
  {
    id: 'behavior',
    label: 'Heatmaps and recordings',
    heading: 'Heatmaps and recordings',
    note: 'These watch how visitors use a page and may set cookies. Where visitors must agree first, turn on Ask visitors for consent.',
    asked: 'These watch how visitors use a page and may set cookies, once a visitor accepts.'
  },
  {
    id: 'advertising',
    label: 'Advertising',
    heading: 'Advertising and Google',
    note: 'These set cookies. Where visitors must agree first, turn on Ask visitors for consent.',
    asked: 'These set cookies, once a visitor accepts.'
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
   * What `fills` names is also taken from a value `site.update` gives, for the settings it does not give itself (a whole
   * snippet for one setting brings the other): one given that says otherwise is refused.
   */
  fillsUpdates?: true;
  /**
   * The names of the cookies it sets, matched whole: a withdrawal of consent expires these (and only these) on the site's
   * pages. A function of its settings for one whose names carry them (Matomo's, its site ID).
   */
  cookies?: RegExp | ((settings: Readonly<Record<string, string>>) => RegExp);
  /**
   * The keys its script keeps in a tab's sessionStorage on the site's pages (a session ID): a withdrawal of consent
   * removes these, and only these, as it expires `cookies`, in every tab where the yes it took back held, whether or not
   * the service had started there. Never localStorage, which another app on the host may use under the same name.
   */
  sessionKeys?: readonly string[];
  /** Whether, with these settings (as integrationSettings reads them), it sets the cookies `cookies` names; absent, it always does. */
  setsCookies?(settings: Readonly<Record<string, string>>): boolean;
  /**
   * What Site settings' summary of it says, after its status and before whether it sets cookies, from its usable
   * settings: what it was set up with and what that makes it do (integrationFacts). Absent, its first setting's value,
   * and that it uses addresses of the author's own when it does.
   */
  facts?(settings: Readonly<Record<string, string>>): IntegrationFact[];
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
   * For a service with a consent API of its own (the Google tag's signals are googleTag's), or a queue of events its
   * script has yet to read, on a site that asks visitors for consent: `granted`, a script that follows its tags and waits with them, so it runs once the visitor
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
   * For an origin of `origins` that serves much else (www.facebook.com, with its pages and embeds), the paths there that
   * are the service's: SiteOrigin Studio's hidden windows leave out only those (integrationRequest). None: the whole origin.
   */
  originPaths?: Readonly<Record<string, RegExp>>;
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
    advanced: true,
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
 * What a visitor of a site that asks for consent agrees to, each on its own (#5766): Analytics, for every service that
 * is not advertising (visit counts and heatmaps, the head code, Cloudflare Turnstile's check and embedded widgets),
 * and Marketing, for the advertising services (Integration.advertising), asked only on a site that has one.
 */
export const CONSENT_PURPOSES = ['analytics', 'marketing'] as const;
export type ConsentPurpose = (typeof CONSENT_PURPOSES)[number];

/**
 * The attributes on <html> that say the visitor's answer for each purpose the site asks about, as the consent script
 * sets them (generator/privacy-consent.ts): "accept", "reject", or none while unanswered. The integrations' tags, and
 * what tells them of sent forms, clicked links and page changes, go by their own purpose's (integrationPurpose); what is
 * not an integration and waits on its own (Turnstile's check, embedded widgets) goes by Analytics's.
 */
export const CONSENT_PURPOSE_ATTRS: Readonly<Record<ConsentPurpose, string>> = {
  analytics: 'data-so-consent-analytics',
  marketing: 'data-so-consent-marketing'
};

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
/** Ahrefs Web Analytics' script, which reports (/api/event, and its own errors to /api/error) where it is served from. */
export const AHREFS_SCRIPT = 'https://analytics.ahrefs.com/analytics.js';
/** Room for its whole snippet pasted for the data key, which is kept as the key alone. */
const AHREFS_PASTE_MAX = 1000;
/** An Ahrefs data key: opaque, 22 characters of base64 in the ones given today, so nothing in it needs escaping. */
const AHREFS_KEY = /^[A-Za-z0-9+/_-]{16,64}={0,2}$/;
/** What an author may paste for the data key, each the whole of the paste: its attribute alone, or Ahrefs' script tag. */
const AHREFS_PASTES = [
  /^data-key\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>]+))$/i,
  /^<script(?=[^>]*\ssrc\s*=\s*["']?\s*(?:https?:)?\/\/analytics\.ahrefs\.com\/analytics\.js)[^>]*\sdata-key\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))(?=[\s/>])[^>]*>\s*(?:<\/script\s*>)?$/i
];
/**
 * What is typed for Ahrefs' data key, as kept: the key alone, also out of what AHREFS_PASTES takes, leaving out what is
 * commented out around it. Anything pasted with more than that (another script, a second key) is kept as pasted, for its
 * check to refuse: which key is meant is never guessed.
 */
function ahrefsKeyText(v: unknown): string {
  const t = trimmed(v);
  if (t.length > AHREFS_PASTE_MAX) return t;
  const text = t.replace(/<!--[\s\S]*?(?:-->|$)/g, '').trim();
  if ((text.match(/(?<![\w-])data-key\b/gi) ?? []).length !== 1) return t;
  for (const paste of AHREFS_PASTES) {
    const key = paste.exec(text)?.slice(1).find(Boolean)?.trim();
    if (key) return key;
  }
  return t;
}
/**
 * Ahrefs' script reports every form submitted on the page itself, unless the submit is already cancelled as its own
 * listener on the form runs (https://help.ahrefs.com/en/articles/11381932-tracked-events-in-ahrefs-web-analytics). A
 * theme's form cancels each one and says itself once its service took the message (formEvent), but whichever listener
 * was added first runs first, so Ahrefs' could count the attempt as well. So the submit of a form whose own code has
 * started (it takes its checks over from the browser then, with novalidate, and says whether it is sending) reads as cancelled to the listeners on the
 * form itself. It is never cancelled here: a project's own form marked the same way that the browser sends still goes.
 * Before the form's code has started, the browser sends it and Ahrefs counts it.
 */
const AHREFS_FORMS = `<script>addEventListener('submit', (e) => {
	// The prototype's method, in case a field of the form is named "matches".
	if (!(e.target instanceof HTMLFormElement) || !Element.prototype.matches.call(e.target, '[data-keep-draft][aria-busy][novalidate]')) return;
	const get = () => e.eventPhase === Event.AT_TARGET || Reflect.get(Event.prototype, 'defaultPrevented', e);
	Object.defineProperty(e, 'defaultPrevented', { configurable: true, get });
}, true);</script>`;
/** DataFast's cookieless script, which reports (/api/events) where it is served from. Its standard script sets cookies. */
export const DATAFAST_SCRIPT = 'https://datafa.st/js/script.cookieless.js';
/** Room for its whole snippet pasted for either setting, which is kept as that setting's value alone. */
const DATAFAST_PASTE_MAX = 1000;
/** A DataFast website ID: dfid_ and its letters and digits, or the 24 hex digits of an older website's. */
const DATAFAST_ID = /^(?:dfid_[A-Za-z0-9_-]{4,64}|[0-9a-f]{24})$/;
/**
 * The queue DataFast's docs set up ahead of its script, for goals sent before it has loaded. It is marked (soQueue), so a
 * sent form waits for the script itself: one left queued is lost when the form goes on to another page.
 */
const DATAFAST_QUEUE = `<script>window.datafast = typeof window.datafast === 'function' ? window.datafast : Object.assign(function () { (window.datafast.q = window.datafast.q || []).push(arguments); }, { soQueue: true });</script>`;
/** A tag's attributes, each with its value quoted or not, or none. */
const TAG_ATTRIBUTE = /\s+([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>=`]+)))?/g;
/** One script tag and nothing else, its attributes in the first group. */
const SCRIPT_TAG = new RegExp(`^<script((?:${TAG_ATTRIBUTE.source})*)\\s*/?>\\s*(?:</script\\s*>)?$`, 'i');
/** The queue's own script as DataFast's docs give it, with or without an ID, which an author may paste ahead of the tag. */
const DATAFAST_QUEUE_PASTE = /^<script\b[^>]*>\s*window\.datafast\s*=\s*window\.datafast\s*\|\|[\s\S]*?<\/script\s*>/i;
/** A script tag's attributes by name, or null for a name given twice. */
function tagAttributes(attributes: string): Map<string, string> | null {
  const out = new Map<string, string>();
  for (const [, name, double, single, bare] of attributes.matchAll(TAG_ATTRIBUTE)) {
    const key = name.toLowerCase();
    if (out.has(key)) return null;
    out.set(key, (double ?? single ?? bare ?? '').trim());
  }
  return out;
}
/**
 * The settings in DataFast's snippet, pasted whole for one of them: its script tag alone (the queue ahead of it or not),
 * with both. The standard script's tag gives them too, as that is what DataFast's dashboard shows; the website gets the
 * cookieless one whichever was pasted. Null for anything else, one with a collector of its own included.
 */
function datafastSnippet(v: unknown): { websiteId: string; domain: string } | null {
  const t = trimmed(v);
  if (t.length > DATAFAST_PASTE_MAX) return null;
  const tag = SCRIPT_TAG.exec(
    t
      .replace(/<!--[\s\S]*?(?:-->|$)/g, '')
      .trim()
      .replace(DATAFAST_QUEUE_PASTE, '')
      .trim()
  );
  if (!tag) return null;
  const attributes = tagAttributes(tag[1]);
  if (!attributes) return null;
  const src = attributes.get('src') ?? '';
  const websiteId = attributes.get('data-website-id');
  const domain = attributes.get('data-domain');
  if (!/^(?:https:)?\/\/datafa\.st\/js\/script(?:\.cookieless)?\.js$/i.test(src) || attributes.has('data-api-url')) return null;
  return websiteId && domain ? { websiteId, domain } : null;
}
/** One of DataFast's settings as typed: out of its snippet, out of its attribute alone, or the text itself. */
function datafastValue(v: unknown, key: 'websiteId' | 'domain'): string {
  const t = trimmed(v);
  const attribute = key === 'websiteId' ? 'website-id' : 'domain';
  const alone = new RegExp(`^data-${attribute}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'<>]+))$`, 'i').exec(t);
  return datafastSnippet(t)?.[key] ?? alone?.slice(1).find(Boolean)?.trim() ?? t;
}
/** Cabin's script, which reports (by beacon and XHR) to its collector. It finds the site by the hostname it runs on. */
export const CABIN_SCRIPT = 'https://scripts.withcabin.com/hello.js';
const CABIN_REPORTS = 'https://ping.withcabin.com';
/** OpenPanel's script, which a self-hosted instance's visits are counted with too, and OpenPanel Cloud's API. */
export const OPENPANEL_SCRIPT = 'https://openpanel.dev/op1.js';
export const OPENPANEL_API = 'https://api.openpanel.dev';
/**
 * OpenPanel's queue, as its own snippet makes it (https://openpanel.dev/docs/sdks/script): each call waits on it until
 * op1.js has loaded, which reads the first as `init`. An element with the ID "op" is no queue.
 */
const OPENPANEL_QUEUE = `window.op = typeof window.op === 'function' ? window.op : (() => {
	const n = [];
	return new Proxy(function () { arguments.length && n.push([].slice.call(arguments)); }, {
		get: (t, r) => (r === 'q' ? n : function () { n.push([r].concat([].slice.call(arguments))); }),
		has: (t, r) => r === 'q'
	});
})();`;
/**
 * An address of OpenPanel's API as kept: https:// and its host as a browser reads it, then its path as typed without a
 * trailing slash, so its check reads what the author wrote. "" for OpenPanel Cloud's own, which needs none.
 */
function openpanelApiText(v: unknown): string {
  const t = trimmed(v);
  const parts = /^(?:https:\/\/)?([^/?#\\]+)(\/[^?#]*)?$/i.exec(t);
  if (!parts) return t;
  try {
    const url = new URL(`https://${parts[1]}`);
    if (url.username || url.password) return t;
    const address = `${url.origin}${(parts[2] ?? '').replace(/\/$/, '')}`;
    return address === OPENPANEL_API ? '' : address;
  } catch {
    return t;
  }
}
/** Why an API address cannot be used: an https address, with a plain path at most, which needs no escaping in a script. */
function openpanelApiProblem(v: string): string | null {
  const problem =
    'Enter the https:// address of your own OpenPanel’s API, such as https://openpanel.example.com/api, or leave it empty for OpenPanel Cloud.';
  const path = /^https:\/\/[^/?#\\]+(\/.*)?$/.exec(v)?.[1];
  if (!/^https:\/\//.test(v) || (path !== undefined && !requestPath(path))) return problem;
  try {
    const url = new URL(v);
    return !url.username && !url.password && HOST.test(url.hostname) && `${url.origin}${path ?? ''}` === v ? null : problem;
  } catch {
    return problem;
  }
}
/** Swetrix's hosted script (which redirects to its latest release) and the log endpoint its cloud reports to. */
export const SWETRIX_SCRIPT = 'https://swetrix.org/swetrix.js';
export const SWETRIX_COLLECTOR = 'https://api.swetrix.com/log';
/** A project ID as Swetrix's own server reads it: twelve letters, digits or single dashes. */
const SWETRIX_ID = /^(?!.*--)[A-Za-z0-9-]{12}$/;
/** Where Swetrix's script is served from and reports to: the author's own addresses, else its cloud's. */
function swetrixAddresses(s: Readonly<Record<string, string>>): { script: string; collector: string; own: boolean } {
  return { script: s.script || SWETRIX_SCRIPT, collector: s.collector || SWETRIX_COLLECTOR, own: Boolean(s.script || s.collector) };
}
/**
 * The queue Swetrix's page views and events go through, set up ahead of its tag, which calls `load`. The first view is
 * Swetrix's own, at the page its tag ran on; what is heard before it has run waits, in order, and each page's path is
 * counted as it changes (never a query or a jump alone, as its own count reads the path). `report` exists once it is
 * counting, for a sent form to wait for. A yes taken back ends it (`stop`): its heartbeat asks no one before it sends,
 * and reads its address at each send, so that address becomes one that goes nowhere.
 */
const SWETRIX_QUEUE = `(() => {
	const waiting = [];
	let off = false, live = null, lib = null, options = null, opened = '', last = '';
	// Its own page is the one it last looked at, up to two seconds behind: an event is filed under the page it happened on.
	const file = (swetrix, event, page) => {
		if (lib) lib.activePage = page;
		return swetrix.track(event);
	};
	const run = () => {
		while (live && !off && waiting.length) waiting.shift()(live);
	};
	const queue = (window.soSwetrix = {
		load(src, id, collector) {
			if (options) return;
			options = { apiURL: collector };
			opened = last = location.pathname;
			const script = document.createElement('script');
			script.src = src;
			script.async = true;
			script.onload = () => {
				const swetrix = window.swetrix;
				if (off || !swetrix) return;
				lib = swetrix.init(id, options);
				let first = true;
				const callback = () => {
					if (!first) return false;
					first = false;
					// Moved on while it loaded: the view is still the page its tag ran on, whose title is gone.
					return last === opened || { pg: opened, title: undefined };
				};
				swetrix.trackViews({ callback }).then(() => {
					// No first view: it counts nothing here, so nothing else is sent either.
					if (first) return queue.stop();
					live = swetrix;
					queue.report = (event) => (off ? undefined : file(swetrix, event, location.pathname));
					run();
				});
			};
			document.head.append(script);
		},
		track(event) {
			if (off) return;
			const page = location.pathname;
			waiting.push((swetrix) => file(swetrix, event, page));
			run();
		},
		stop() {
			off = true;
			waiting.length = 0;
			if (options) Object.assign(options, { disabled: true, apiURL: 'data:,' });
		}
	});
	return ({ url, title }) => {
		const pg = new URL(url).pathname;
		if (off || pg === last) return;
		last = pg;
		waiting.push((swetrix) => swetrix.pageview({ payload: { pg, title } }));
		run();
	};
})()`;

/** Vemetric's script, and the hub it reports to. A proxy of the author's own (`data-host`) is not offered. */
export const VEMETRIC_SCRIPT = 'https://cdn.vemetric.com/main.js';
export const VEMETRIC_HUB = 'https://hub.vemetric.com';
/** Room for its whole snippet pasted for the token, which is kept as the token alone. */
const VEMETRIC_PASTE_MAX = 1000;
/** A Vemetric project token: letters and digits (sixteen in the ones given today), so nothing in it needs escaping. */
const VEMETRIC_TOKEN = /^[A-Za-z0-9]{8,64}$/;
/**
 * The queue Vemetric's docs set up ahead of its script, for events sent before it has loaded. It is marked (soQueue), so
 * a sent form waits for the script itself: one left queued is lost when the form goes on to another page.
 */
const VEMETRIC_QUEUE = `<script>window.vmtrcq = window.vmtrcq || []; window.vmtrc = window.vmtrc || Object.assign(function () { window.vmtrcq.push(Array.prototype.slice.call(arguments)); }, { soQueue: true });</script>`;
/** The queue's own script as Vemetric's docs give it, which an author pastes ahead of the tag. */
const VEMETRIC_QUEUE_PASTE = /^<script\b[^>]*>\s*window\.vmtrcq\s*=\s*window\.vmtrcq\s*\|\|[\s\S]*?<\/script\s*>/i;
/**
 * What is typed for Vemetric's token, as kept: the token alone, also out of its `data-token` attribute or its snippet
 * (the script tag, the queue ahead of it or not). A snippet that reports through a proxy (`data-host`), hides paths
 * (`data-mask-paths`) or sets options in its code (`vmtrcOptions`) is kept as pasted, for its check to refuse: the
 * website would get none of them, and would report elsewhere, or more, than the author set up.
 */
function vemetricTokenText(v: unknown): string {
  const t = trimmed(v);
  if (t.length > VEMETRIC_PASTE_MAX) return t;
  const alone = /^data-token\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>]+))$/i.exec(t);
  if (alone) return alone.slice(1).find(Boolean)?.trim() ?? t;
  // Looked for in the paste as typed: inside a script, `<!--` lines are no comment, and what they wrap still runs.
  if (/\bvmtrcOptions\b/.test(t)) return t;
  const code = t.replace(/<!--[\s\S]*?(?:-->|$)/g, '').trim();
  const tag = SCRIPT_TAG.exec(code.replace(VEMETRIC_QUEUE_PASTE, '').trim());
  const attributes = tag && tagAttributes(tag[1]);
  if (!attributes || !/^(?:https:)?\/\/cdn\.vemetric\.com\/main\.js$/i.test(attributes.get('src') ?? '')) return t;
  if ((attributes.get('data-host') || VEMETRIC_HUB) !== VEMETRIC_HUB || attributes.has('data-mask-paths')) return t;
  return attributes.get('data-token') || t;
}
/** Seline's script, and the API it reports to. A proxy of the author's own (`data-api-host`) is not offered. */
export const SELINE_SCRIPT = 'https://cdn.seline.com/seline.js';
export const SELINE_API = 'https://api.seline.com';
/** Room for its whole snippet pasted for the token, which is kept as the token alone. */
const SELINE_PASTE_MAX = 1000;
/**
 * A Seline project token: fifteen hex digits in the ones given today. Seline documents no format, so any plain code is
 * taken, of signs that need no escaping, but for the placeholder its docs show.
 */
const SELINE_TOKEN = /^(?!PROJECT_TOKEN$)[A-Za-z0-9_-]{8,64}$/i;
/**
 * What is typed for Seline's token, as kept: the token alone, also out of its `data-token` attribute or its script tag.
 * A tag that reports through a proxy, leaves out or hides paths, turns off its page views or records clicks off the site
 * is kept as pasted, for its check to refuse: the website would do none of that. Its cookie settings are left out.
 */
function selineTokenText(v: unknown): string {
  const t = trimmed(v);
  if (t.length > SELINE_PASTE_MAX) return t;
  const alone = /^data-token\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>]+))$/i.exec(t);
  if (alone) return alone.slice(1).find(Boolean)?.trim() ?? t;
  const tag = SCRIPT_TAG.exec(t.replace(/<!--[\s\S]*?(?:-->|$)/g, '').trim());
  const attributes = tag && tagAttributes(tag[1]);
  if (!attributes || !/^(?:https:)?\/\/cdn\.seline\.com\/seline\.js$/i.test(attributes.get('src') ?? '')) return t;
  if (['data-api-host', 'data-skip-patterns', 'data-mask-patterns'].some((name) => attributes.has(name))) return t;
  if ((attributes.get('data-auto-page-view') || 'true') !== 'true' || (attributes.get('data-outbound') || 'false') !== 'false') return t;
  return attributes.get('data-token') || t;
}
/** Where Clicky's script is served from, by site ID, and where it reports. */
export const CLICKY_SCRIPTS = 'https://static.getclicky.com/';
const CLICKY_REPORTS = 'https://in.getclicky.com';
/** A Clicky site ID: a number. */
const CLICKY_ID = /^[1-9][0-9]{0,11}$/;
/** Room for Clicky's whole tracking code pasted for the ID, which is kept as the ID alone. */
const CLICKY_PASTE_MAX = 4000;
/** Every place Clicky's code names a site ID: its script's address, data-id, the older queue, globals and init, and the image's address. */
const CLICKY_IDS =
  /(?<![\w.-]|[^/]\/)static\.getclicky\.com\/([0-9]+)(?:\.js|(?=["'?\s>]|$))|\bdata-id\s*=\s*["']?([0-9]+)(?![\w{])|\bclicky_site_ids\s*\.\s*push\s*\(\s*["']?([0-9]+)["']?\s*\)|\bclicky\s*\.\s*init\s*\(\s*["']?([0-9]+)["']?\s*\)|\b(?:clicky|async)_site_id\s*=\s*["']?([0-9]+)(?![\w{])|(?<![\w.-]|[^/]\/)in\.getclicky\.com\/([0-9]+)ns\.gif|clicky\.com\/[^\s"'<>]*[?&](?:amp;)?site_id=([0-9]+)(?![\w{])/gi;
/** An ID given by anything but a number right there (a tag manager's {{variable}}, a script's own): the live ID may not be one the paste shows. */
const CLICKY_UNNAMED =
  /\bdata-id\s*=\s*(?!\s|["']?[0-9]+(?:["'\s>/]|$))|\bclicky_site_ids\s*\.\s*push\s*\(\s*(?!\s|(["']?)[0-9]+\1\s*\))|\bclicky\s*\.\s*init\s*\(\s*(?!\s|(["']?)[0-9]+\2\s*\))/i;
/**
 * A Clicky site ID as typed, or out of Clicky's tracking code or address pasted whole. A paste that names two IDs, or
 * one nothing shows, is kept as typed, for its check to say why: which is meant is never guessed.
 */
function clickyIdText(v: unknown): string {
  const t = trimmed(v);
  // Another service's tag may have a data-id of its own.
  const code = t.replace(/<[a-z][^>]*>/gi, (tag) => (/getclicky\.com\//i.test(tag) ? tag : tag.replace(/\bdata-id\b/gi, '')));
  if (t.length > CLICKY_PASTE_MAX || !/clicky/i.test(t) || CLICKY_UNNAMED.test(code)) return t;
  const ids = new Set([...code.matchAll(CLICKY_IDS)].map((m) => m.slice(1).find(Boolean)!));
  return ids.size === 1 ? [...ids][0] : t;
}
/** Where the page keeps what Clicky is told of page changes until it has reported the first page (the `clicky` entry's tags). */
const CLICKY_PAGES = `window[Symbol.for('so-clicky-pages')]`;
/**
 * What stops Clicky in the page, which has no call for it: its settings, and, once its script has run, the functions
 * everything it sends (`inject`) and every cookie it keeps (`set_cookie`, from a report's answer, `jsonfun`) go through.
 */
const CLICKY_STOP = `Object.assign((window.clicky_custom = window.clicky_custom || {}), { pageview_disable: 1, ping_disable: 1, heatmap_disable: 1, outbound_disable: 1, cookies_disable: 1 });
			if (window.clicky?.inject) window.clicky.inject = window.clicky.set_cookie = window.clicky.jsonfun = () => {};`;
/** Betterloop serves the browser SDK and receives events on the same origin. */
export const BETTERLOOP_SCRIPT = 'https://betterloopai.com/sdk.js';
const BETTERLOOP_ID = 'so-betterloop-sdk';
/** Where Betterloop's script keeps the visit's session ID, in sessionStorage: a withdrawal clears it. */
const BETTERLOOP_SESSION = '_fp_sid';
// Betterloop's ingest accepts bl_ and legacy fp_ write keys up to 64 characters.
const BETTERLOOP_WRITE_KEY = /^(?:bl_|fp_)[A-Za-z0-9_-]{1,61}$/;

/** Where the Pinterest Tag's script is served from: a loader for the tag's own code (/ct/lib/main.<hash>.js) beside it. */
export const PINTEREST_SCRIPT = 'https://s.pinimg.com/ct/core.js';
/** Where the Pinterest Tag reports its events, and where its code asks after the visitor's address (a6). */
const PINTEREST_REPORTS = ['https://ct.pinterest.com', 'https://a6.pinterest.com'];
/** A Pinterest tag ID: 13 digits, as Pinterest Ads Manager gives every tag. */
const PINTEREST_TAG_ID = /^[0-9]{13}$/;
/** Pinterest's own code: its pintrk calls, or its image's address at ct.pinterest.com. */
const PINTEREST_CODE = /\bpintrk\b|\bct\.pinterest\.com\//i;
/**
 * An escape that could spell a digit (%32, &#50;, &#x32;, \x32, \u0032, \62): a paste holding one could name an ID no
 * candidate shows, so it is kept as typed, for its check to refuse. Pinterest's base code has none.
 */
const PINTEREST_ESCAPES = /%[0-9a-f]{2}|&#|\\[xu0-9]/i;
/**
 * A pintrk('load', …) call naming its tag by anything but 13 digits (a tag manager's {{variable}}, a script's own, a
 * comment before it): the live ID is not in the paste, so no number in it is taken for that ID.
 */
const PINTEREST_LOAD_UNNAMED = /\bpintrk\s*\(\s*(['"])load\1\s*,(?!\s*(['"]?)[0-9]{13}\2\s*[,)])/i;
/** Every number a paste holds that could be a tag ID: 13 digits standing alone, never part of a longer word or number. */
const PINTEREST_ID_CANDIDATES = /(?<![\w.])[0-9]{13}(?![\w.])/g;
/**
 * Automatic enhanced match turned off, as the tag's code reads it from the page's own partner data ahead of the tag's
 * settings in Pinterest (its debug_aem_* keys, which it takes out of what it sends): on, which Pinterest makes it for many
 * accounts, the tag reads the email addresses, names, phone numbers and the like typed into the site's forms, and sends
 * them hashed. Every one is off, whatever the account says.
 */
const PINTEREST_NO_ENHANCED_MATCH = `{ ${['', 'fnln', 'ph', 'ge', 'db', 'loc', 'external_id']
  .map((k) => `debug_aem${k && `_${k}`}_enabled: false`)
  .join(', ')} }`;
/** Room for the tag's whole base code pasted for its ID, which is kept as the ID alone. */
const PINTEREST_PASTE_MAX = 4000;
/**
 * What is typed for the Pinterest tag ID, as kept: the ID alone, also out of the tag's base code pasted whole. Every
 * 13-digit number in Pinterest's code is an ID it names (in its pintrk('load', …) call, its <noscript> image's tid, or
 * left commented out), as it holds no other: telling a live call from a comment would take a script's parser, so a paste
 * that names two IDs anywhere, or none, is kept as pasted for its check to refuse. Which tag is meant is never guessed,
 * and an ID left commented out never wins over a live one.
 */
function pinterestTagIdText(v: unknown): string {
  const t = trimmed(v);
  if (
    PINTEREST_TAG_ID.test(t) ||
    t.length > PINTEREST_PASTE_MAX ||
    !PINTEREST_CODE.test(t) ||
    PINTEREST_ESCAPES.test(t) ||
    PINTEREST_LOAD_UNNAMED.test(t)
  )
    return t;
  const ids = new Set(t.match(PINTEREST_ID_CANDIDATES));
  return ids.size === 1 ? [...ids][0] : t;
}
/**
 * Pinterest's queue, made as its own snippet makes it (https://help.pinterest.com/en/business/article/install-the-pinterest-tag)
 * unless the page already has it: each call waits on it until the tag's code has loaded, which then reads it in order and
 * takes each call made after that at once.
 */
const PINTEREST_QUEUE =
  "if (!window.pintrk) {\n\twindow.pintrk = function () { window.pintrk.queue.push(Array.prototype.slice.call(arguments)); };\n\twindow.pintrk.queue = [];\n\twindow.pintrk.version = '3.0';\n}";
/**
 * The statement a script of the tag's starts with: whether the visitor's yes to Marketing was what let it run, so that
 * what it sends later goes only while that yes still holds (PINTEREST_SENDS).
 */
const PINTEREST_HELD = `const root = document.documentElement, held = root.getAttribute(${JSON.stringify(CONSENT_PURPOSE_ATTRS.marketing)}) === 'accept';`;
const PINTEREST_SENDS = `held && root.getAttribute(${JSON.stringify(CONSENT_PURPOSE_ATTRS.marketing)}) !== 'accept'`;
/**
 * A page seen after the first, as a page call. The tag reads the address as it takes a call, so one still waiting on
 * the queue before its code has loaded counts the page in view then: a page seen meanwhile adds none, as it would count
 * that page twice. The tag's own tags set it up: this never makes it before they have.
 */
const PINTEREST_PAGE_SEEN =
  "() => {\n\t\tconst pin = window.pintrk, queue = pin?.queue;\n\t\tif (typeof pin !== 'function' || (Array.isArray(queue) && queue.push === Array.prototype.push && queue.some((c) => c?.[0] === 'page'))) return;\n\t\tpin('page');\n\t}";
/**
 * What the tag's code keeps in local storage beside its cookies (its first-party ID, the visitor's derived ID, enhanced
 * match): its `setconsent` no clears them, and a withdrawal clears them itself too, for a page where the code never loaded.
 */
const PINTEREST_STORAGE = ['_epik_ls', '_derived_epik_ls', '_pin_unauth_ls', '_pin_aem_ls', '_pin_a6_ls'];
/** Where the TikTok Pixel's code is served from: its base code loads it with the pixel ID (?sdkid=…&lib=ttq). */
export const TIKTOK_SCRIPT = 'https://analytics.tiktok.com/i18n/pixel/events.js';
/** Where the TikTok Pixel reports its events beside its script's own host, by the address its code picks. */
const TIKTOK_REPORTS = ['https://analytics-ipv6.tiktokw.us', 'https://analytics.pangle-ads.com'];
/** A TikTok pixel ID: 20 capital letters and digits, as TikTok Events Manager gives every pixel. */
const TIKTOK_PIXEL_ID = /^[A-Z0-9]{20}$/;
/** TikTok's own code: its ttq calls, or its script's address. */
const TIKTOK_CODE = /\bttq\b|\banalytics\.tiktok\.com\//i;
/** An escape that could spell a letter or digit of an ID no candidate shows: a paste holding one is kept as typed. */
const TIKTOK_ESCAPES = /%[0-9a-f]{2}|&#|\\[xu0-9]/i;
/**
 * A ttq.load call naming its pixel by anything but an ID right after its parenthesis (a tag manager's {{variable}}, a
 * script's own, a comment before it): the live ID may not be one the paste shows, so none is taken. The base code's own
 * `ttq.load = function` is no call.
 */
const TIKTOK_LOAD_UNNAMED = /\bttq\s*\.\s*load\b(?!\s*=)(?!\s*\(\s*(['"])[A-Za-z0-9]{20}\1\s*[,)])/;
/** Every ID a paste names: in a ttq.load(…) call, or as its script address's sdkid. */
const TIKTOK_ID_CANDIDATES = /\bttq\s*\.\s*load\s*\(\s*(['"])([A-Za-z0-9]{20})\1|[?&]sdkid=([A-Za-z0-9]{20})(?![\w])/g;
/** Room for the pixel's whole base code pasted for its ID, which is kept as the ID alone. */
const TIKTOK_PASTE_MAX = 4000;
/**
 * What is typed for the TikTok pixel ID, as kept: the ID alone, in capitals, also out of the pixel's base code pasted
 * whole. A paste that names two IDs (a live one and one left commented out alike), or loads its pixel by anything but an
 * ID, is kept as pasted for its check to refuse: which pixel is meant is never guessed.
 */
function tiktokPixelIdText(v: unknown): string {
  const t = trimmed(v);
  if (TIKTOK_PIXEL_ID.test(t.toUpperCase())) return t.toUpperCase();
  if (t.length > TIKTOK_PASTE_MAX || !TIKTOK_CODE.test(t) || TIKTOK_ESCAPES.test(t) || TIKTOK_LOAD_UNNAMED.test(t)) return t;
  const ids = new Set([...t.matchAll(TIKTOK_ID_CANDIDATES)].map((m) => (m[2] ?? m[3]).toUpperCase()));
  return ids.size === 1 ? [...ids][0] : t;
}
/**
 * TikTok's queue, as its base code makes it (https://ads.tiktok.com/help/article/get-started-pixel): each method a call
 * waiting on the `ttq` array until its code has loaded, Cookie Consent Mode's among them; `load` keeps the pixel's
 * settings where its code reads them and adds its script.
 */
const TIKTOK_METHODS = [
  'page',
  'track',
  'identify',
  'instances',
  'debug',
  'on',
  'off',
  'once',
  'ready',
  'alias',
  'group',
  'enableCookie',
  'disableCookie',
  'holdConsent',
  'revokeConsent',
  'grantConsent'
];
const TIKTOK_QUEUE = `const w = window, t = 'ttq';
\tw.TiktokAnalyticsObject = t;
\tconst ttq = (w[t] = w[t] || []);
\tttq.methods = ${JSON.stringify(TIKTOK_METHODS).replaceAll('"', "'").replaceAll(',', ', ')};
\tttq.setAndDefer = function (o, m) { o[m] = function () { o.push([m].concat(Array.prototype.slice.call(arguments, 0))); }; };
\tfor (const m of ttq.methods) ttq.setAndDefer(ttq, m);
\tttq.instance = function (id) { const e = ttq._i[id] || []; for (const m of ttq.methods) ttq.setAndDefer(e, m); return e; };
\tttq.load = function (id, o) {
\t\tconst u = '${TIKTOK_SCRIPT}';
\t\tttq._i = ttq._i || {}; ttq._i[id] = []; ttq._i[id]._u = u;
\t\tttq._t = ttq._t || {}; ttq._t[id] = +new Date();
\t\tttq._o = ttq._o || {}; ttq._o[id] = o || {};
\t\tconst s = document.createElement('script');
\t\ts.async = true;
\t\ts.src = u + '?sdkid=' + id + '&lib=' + t;
\t\tdocument.head.appendChild(s);
\t};`;
/**
 * What the TikTok Pixel's code keeps for a visit in the browser's storage beside its cookies (its configuration, the
 * session and its count): a withdrawal clears them.
 */
const TIKTOK_STORAGE = ['tt_appInfo', 'tt_sessionId', 'tt_pixel_session_index'];
/** Where the LinkedIn Insight Tag's code is served from. */
export const LINKEDIN_SCRIPT = 'https://snap.licdn.com/li.lms-analytics/insight.min.js';
/** Where the LinkedIn Insight Tag reports: page loads and conversions (/collect), page visits and clicks (/wa/). */
const LINKEDIN_REPORTS = ['https://px.ads.linkedin.com'];
/** A LinkedIn partner ID: a number, which its code reads as one. */
const LINKEDIN_PARTNER_ID = /^[1-9][0-9]{1,11}$/;
/** A LinkedIn conversion ID: a number, short enough that a script holds it exactly. */
const LINKEDIN_CONVERSION_ID = /^[1-9][0-9]{0,14}$/;
/** Room for the tag's whole base code and a conversion's event code pasted for an ID, which is kept as the ID alone. */
const LINKEDIN_PASTE_MAX = 4000;
/** An escape that could spell a digit of an ID no candidate shows: a paste holding one is kept as typed. */
const LINKEDIN_ESCAPES = /%[0-9a-f]{2}|&#|\\[xu0-9]/i;
/**
 * An ID given by anything but a number right there (a tag manager's {{variable}}, a script's own, a comment before it),
 * where a partner ID is set, added to the page's IDs or in the <noscript> image's address, or where a conversion is named
 * or sent: the live ID may not be one the paste shows, so none is taken. The base code's own push(_linkedin_partner_id)
 * names the ID set above it.
 */
const LINKEDIN_UNNAMED = [
  /_linkedin_partner_id\b(?!\s*=\s*(['"]?)[0-9]+\1[^\S\r\n]*(?:[;,<\r\n]|\/[/*]|$))(?!\s*\))/,
  /_linkedin_data_partner_ids\s*\.\s*push\b(?!\s*\(\s*(?:(?:window\s*\.\s*)?_linkedin_partner_id|(['"]?)[0-9]+\1)\s*\))/,
  /[?&](?:amp;)?pid=(?![0-9]+(?![\w{]))/,
  /\bconversion_id\b(?!['"]?\s*:\s*(['"]?)[0-9]+\1\s*[,}])/,
  /\blintrk\s*\(\s*(['"])track\1\s*,(?!\s*\{)/
];
/** Every partner ID a paste names: set, added to the page's IDs, or in the <noscript> image's address. */
const LINKEDIN_PARTNERS =
  /_linkedin_partner_id\s*=\s*['"]?([0-9]+)|_linkedin_data_partner_ids\s*\.\s*push\s*\(\s*['"]?([0-9]+)|[?&](?:amp;)?pid=([0-9]+)/g;
/** Every conversion ID a paste names, in a lintrk('track', { conversion_id: … }) call. */
const LINKEDIN_CONVERSIONS = /\bconversion_id['"]?\s*:\s*['"]?([0-9]+)/g;
/**
 * The IDs in LinkedIn's code pasted whole: its base code's partner ID, a conversion's event code's, or both from the two
 * together; null when it names none. No other number stands in that code, so one that stands anywhere else (an ID left in
 * a comment, or behind one) leaves it unclear which is meant. That is never guessed, and neither is which of two IDs of a
 * kind: such a paste gives nothing, not even the ID of the other kind.
 */
function linkedinCode(v: unknown): { partnerId?: string; conversionId?: string } | null {
  const t = trimmed(v);
  if (t.length > LINKEDIN_PASTE_MAX || LINKEDIN_ESCAPES.test(t) || LINKEDIN_UNNAMED.some((r) => r.test(t))) return null;
  const partners = new Set([...t.matchAll(LINKEDIN_PARTNERS)].map((m) => m[1] ?? m[2] ?? m[3]));
  const conversions = new Set([...t.matchAll(LINKEDIN_CONVERSIONS)].map((m) => m[1]));
  const numbers = t.match(/(?<![\w.])[0-9]{2,}(?![\w.])/g) ?? [];
  if (partners.size > 1 || conversions.size > 1 || numbers.some((n) => !partners.has(n) && !conversions.has(n))) return null;
  const [partnerId] = partners;
  const [conversionId] = conversions;
  return partnerId || conversionId ? { ...(partnerId && { partnerId }), ...(conversionId && { conversionId }) } : null;
}
/** What LinkedIn's code pasted for one of its settings gives the other, when it names both. */
const linkedinFills =
  (key: 'partnerId' | 'conversionId') =>
  (v: unknown): Record<string, string> | null => {
    const { partnerId, conversionId } = linkedinCode(v) ?? {};
    return partnerId && conversionId ? (key === 'partnerId' ? { conversionId } : { partnerId }) : null;
  };
/**
 * LinkedIn's queue, as its base code makes it (https://www.linkedin.com/help/lms/answer/a418880): the page's partner IDs
 * where its code reads them, and each lintrk call waiting on `q` until that code has loaded, which then takes them in
 * order and puts its own lintrk in its place.
 */
const linkedinQueue = (partnerId: string): string =>
  `window._linkedin_partner_id = '${partnerId}';\nwindow._linkedin_data_partner_ids = window._linkedin_data_partner_ids || [];\nwindow._linkedin_data_partner_ids.push(window._linkedin_partner_id);\nif (!window.lintrk) {\n\twindow.lintrk = function (a, b) { window.lintrk.q.push([a, b]); };\n\twindow.lintrk.q = [];\n}`;
/** What the LinkedIn Insight Tag's code keeps in local storage: the browser's ID, and an email address hashed if a script gave it one. */
const LINKEDIN_STORAGE = ['li_adsId', 'li_hem'];
/** Where the Meta Pixel's code is served from. It loads the pixel's settings (/signals/config/<id>) from there too. */
export const META_SCRIPT = 'https://connect.facebook.net/en_US/fbevents.js';
/** Where the Meta Pixel reports its events, each at /tr/. */
const META_REPORTS = ['https://www.facebook.com', 'https://www.instagram.com'];
/** A Meta pixel ID, as Meta Events Manager gives every pixel (it calls them datasets): 15 or 16 digits for most. */
const META_PIXEL_ID = /^[1-9][0-9]{13,17}$/;
/** An escape that could spell a digit of an ID no candidate shows: a paste holding one is kept as typed. */
const META_ESCAPES = /%[0-9a-f]{2}|&#|\\[xu0-9]/i;
/** Meta's init call naming its pixel by an ID alone, however it is spelled: fbq('init', …), window['fbq']('init', …). */
const META_INIT = /(?<![\w$-])fbq\b['"`\]?.\s]*\(\s*(['"`])init\1\s*,\s*(['"]?)([0-9]+)\2\s*[,)]/gi;
/**
 * An init left once those are taken out: named by a tag manager's {{variable}}, a script's own, after a comment, or
 * another script's. The live ID may not be one the paste shows, so none is taken.
 */
const META_INIT_UNNAMED = /(['"`])init\1/i;
/** What follows the ? in the address of the pixel's image, whose ids name its pixel. */
const META_IMAGE = /(?<![\w.-]|[^/]\/)(?:www\.)?facebook\.com\/tr\/?\?([^\s"'<>]*)/gi;
/** Room for the pixel's whole base code pasted for its ID, which is kept as the ID alone. */
const META_PASTE_MAX = 4000;
/**
 * What is typed for the Meta pixel ID, as kept: the ID alone, also out of the pixel's base code pasted whole. A paste that
 * names two IDs (a live one and one left commented out alike), or starts its pixel by anything but an ID, is kept as
 * pasted for its check to refuse: which pixel is meant is never guessed.
 */
function metaPixelIdText(v: unknown): string {
  const t = trimmed(v);
  if (META_PIXEL_ID.test(t) || t.length > META_PASTE_MAX || META_ESCAPES.test(t)) return t;
  if (META_INIT_UNNAMED.test(t.replace(META_INIT, ''))) return t;
  const queries = [...t.matchAll(META_IMAGE)].flatMap((m) => m[1].split(/&(?:amp;)?/));
  const ids = new Set([...t.matchAll(META_INIT)].map((m) => m[3]).concat(queries.filter((q) => /^id=/i.test(q)).map((q) => q.slice(3))));
  const [id] = ids;
  return ids.size === 1 && META_PIXEL_ID.test(id) ? id : t;
}
/**
 * Meta's queue, as its base code makes it: each call waits on it until the pixel's code has loaded, which reads it in
 * order and takes each call made after that. Two switches its code reads beside it: `disablePushState`, so it does not
 * count changes of address itself, and `allowDuplicatePageViews`, without which it drops every PageView after the first.
 */
const META_QUEUE = `if (!window.fbq) {
	const fbq = (window.fbq = function () { fbq.callMethod ? fbq.callMethod.apply(fbq, arguments) : fbq.queue.push(arguments); });
	if (!window._fbq) window._fbq = fbq;
	fbq.push = fbq;
	fbq.loaded = true;
	fbq.version = '2.0';
	fbq.queue = [];
}
window.fbq.disablePushState = true;
window.fbq.allowDuplicatePageViews = true;`;
/**
 * A page seen after the first. The pixel reads the address as it takes a call, and holds calls on its queue until its
 * code and the pixel's settings have loaded, so a PageView still waiting there counts the page in view then: a page seen
 * meanwhile adds none, as it would count that page twice. The pixel's own tags set it up: this never makes it before they
 * have. A page brought back whole (the back-forward cache) is counted by Meta's code itself.
 */
const META_PAGE_SEEN = `() => {
		const fbq = window.fbq;
		if (typeof fbq !== 'function' || Array.from(fbq.queue ?? []).some((c) => c?.[0] === 'track' && c[1] === 'PageView')) return;
		fbq('track', 'PageView');
	}`;
/** What the Meta Pixel's code keeps in local storage beside its cookies (the ad click's ID, where the visit came from). */
const META_STORAGE = ['multiFbc', 'fbcEbpOrigin', 'lastExternalReferrer', 'lastExternalReferrerTime'];
/** gtag.js, and where Google Analytics reports visits. */
export const GTAG_SCRIPT = 'https://www.googletagmanager.com/gtag/js';
/** Google's Consent Mode v2 signals: what a visitor's choice says about Google's storage and its use for advertising. */
export const GOOGLE_CONSENT_SIGNALS = ['ad_storage', 'ad_user_data', 'ad_personalization', 'analytics_storage'] as const;
export type GoogleConsentSignal = (typeof GOOGLE_CONSENT_SIGNALS)[number];
/** Signals denied, as a script's object literal: what a withdrawal tells the Google tag. */
const signalsDenied = (signals: readonly GoogleConsentSignal[]): string => `{ ${signals.map((s) => `${s}: 'denied'`).join(', ')} }`;
/** Every signal denied: the Google tag's default on a site that asks. */
export const GOOGLE_CONSENT_DENIED = signalsDenied(GOOGLE_CONSENT_SIGNALS);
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
 * GoatCounter counts only the page it first runs on, and keeps nothing it is told before then, so SiteOrigin Studio counts every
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
	const refused = () => asked && root.getAttribute(${JSON.stringify(CONSENT_PURPOSE_ATTRS.analytics)}) !== 'accept';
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
	new MutationObserver(send).observe(root, { attributes: true, attributeFilter: [${JSON.stringify(CONSENT_PURPOSE_ATTRS.analytics)}] });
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
			asked = root.hasAttribute(${JSON.stringify(CONSENT_PURPOSE_ATTRS.analytics)});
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
 * Matomo site's on the same host, and the consent cookies of Matomo's own consent API (which SiteOrigin Studio never uses), are
 * left alone.
 */
const matomoCookies = (siteId: string): RegExp =>
  new RegExp(`^(?:_pk_(?:id|ses|ref|cvar|hsr)\\.${siteId}\\.[0-9a-f]{4}|_pk_testcookie(?:\\.${siteId}\\.[0-9a-f]{4})?)$`);
/**
 * The statement a script of Matomo's starts with on a site that asks for consent, which runs only once the visitor has
 * accepted: what it queued is sent only while that yes still holds (MATOMO_SENDS), so a tracker that loads after it is
 * taken back (a reload the page holds up) sends nothing.
 */
const MATOMO_HELD = `const root = document.documentElement, held = root.getAttribute(${JSON.stringify(CONSENT_PURPOSE_ATTRS.analytics)}) === 'accept';`;
const MATOMO_SENDS = `if (held && root.getAttribute(${JSON.stringify(CONSENT_PURPOSE_ATTRS.analytics)}) !== 'accept') return;`;

/** The integrations SiteOrigin Studio offers, in the order Site settings lists them. */
export const INTEGRATIONS: readonly Integration[] = [
  {
    id: 'fathom',
    name: 'Fathom Analytics',
    category: 'cookieless',
    rank: 3,
    terms: ['analytics', 'stats', 'tracking', 'cookieless', 'privacy', 'EU', 'GDPR'],
    summary: 'Privacy-first visit counts and events, on a paid plan.',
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
        advanced: true,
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
      '(name, url) => (window.plausible = window.plausible || function () { (plausible.q = plausible.q || []).push(arguments); })(name, { props: { url } })',
    // It has no consent API: what its queue still holds goes, so a script loading yet sends none of it.
    consent: () => ({ denied: 'if (window.plausible) window.plausible.q = [];' })
  },
  {
    id: 'simpleAnalytics',
    name: 'Simple Analytics',
    category: 'cookieless',
    rank: 6,
    terms: ['analytics', 'stats', 'tracking', 'events', 'cookieless', 'privacy', 'EU', 'GDPR'],
    summary: 'Privacy-first visit counts, from a service made and hosted in the EU.',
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
        advanced: true,
        hint: 'Leave it empty to count each visit under the domain it is made on.',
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
    summary: 'Open-source visit counts and events, in Umami Cloud or on your own server.',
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
        advanced: true,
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
    summary: 'Open-source visit counts, events and funnels, in Rybbit Cloud or on your own server.',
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
        advanced: true,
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
    summary: 'Visitors and how they use the site, in Google Analytics 4.',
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
    // Beside its signal denied on the Google tag (consentDenials), Google's own opt-out for this measurement ID
    // (https://developers.google.com/analytics/devguides/collection/gtagjs/user-opt-out): denied alone, a tag already
    // running goes on sending pages without cookies until the page has gone.
    consent: (s) => ({ denied: `window['ga-disable-${s.measurementId}'] = true;` }),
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
        hint: 'Leave it empty to add the tag without sending form conversions.',
        text: trimmed,
        problem: (v) =>
          GOOGLE_ADS_LABEL.test(v)
            ? null
            : 'A conversion label is the letters, digits, dashes and underscores after the slash in send_to, such as AbC-D_efG123.'
      }
    ],
    // Whether it records the forms sent is the difference that matters at a glance: the label says which.
    facts: (s) => [
      { value: s.conversionId, name: 'Conversion ID' },
      s.label ? { text: 'Form conversion', value: s.label } : { text: 'Tag only, no form conversions' }
    ],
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
        advanced: true,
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
    // Where it sends what it records, and whether it records sessions and clicks: its key is long and says little.
    facts: (s) => [
      { text: s.host ? 'Through your proxy' : `PostHog Cloud ${s.region === 'eu' ? 'EU' : 'US'}` },
      ...(s.recordings === 'on' ? [{ text: 'Session recordings' }] : []),
      ...(s.autocapture === 'on' ? [{ text: 'Autocapture' }] : [])
    ],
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
    // Which Matomo, and which of its sites.
    facts: (s) => [
      { value: hostOf(s.host), name: 'Matomo address' },
      { text: 'Site', value: s.siteId }
    ],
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
    // tracker's queue, so one before the tracker has loaded still counts, while the yes it was recorded under holds.
    event: () =>
      `(name, url) => {\n\t\t\t${MATOMO_HELD}\n\t\t\t(window._paq = window._paq || []).push([function () {\n\t\t\t\t${MATOMO_SENDS}\n\t\t\t\tthis.trackEvent('Links', name, url);\n\t\t\t}]);\n\t\t}`
  },
  {
    id: 'ahrefs',
    name: 'Ahrefs Web Analytics',
    category: 'cookieless',
    rank: 10,
    terms: ['analytics', 'stats', 'tracking', 'events', 'cookieless', 'privacy', 'GDPR', 'SEO', 'free'],
    summary: 'Privacy-first visit counts beside Ahrefs’ SEO tools.',
    links: {
      service: 'https://app.ahrefs.com/web-analytics',
      setting: 'https://help.ahrefs.com/en/articles/10247870-about-ahrefs-web-analytics'
    },
    setup: `Add the site as a project in Ahrefs too. To see the forms sent, add “${FORM_EVENT_NAME}” as a custom event under Tracked events there. Clicks on links to other sites are counted there without any setup.`,
    fields: [
      {
        key: 'dataKey',
        label: 'Data key',
        info: 'The data-key in the Web Analytics snippet, in your Ahrefs project’s settings. You can paste the whole <script> tag here.',
        placeholder: 'AbCdEf0123456789+GhIjK',
        max: AHREFS_PASTE_MAX,
        missing: 'Enter the data key from the Web Analytics snippet in your Ahrefs project’s settings.',
        takesAddress: true,
        text: ahrefsKeyText,
        problem: (v) =>
          AHREFS_KEY.test(v) ? null : 'An Ahrefs data key is a code of about 22 letters, digits and signs, from its snippet’s data-key.'
      }
    ],
    // The key is letters, digits and base64's signs alone, so it needs no escaping.
    tags: (s) => `<script async src="${AHREFS_SCRIPT}" data-key="${s.dataKey}"></script>\n${AHREFS_FORMS}`,
    origins: [new URL(AHREFS_SCRIPT).origin],
    // Its callback runs once the event has been sent (or ignored, or failed).
    formEvent: () => ({
      ready: 'window.AhrefsAnalytics?.sendEvent',
      send: `(form) => new Promise((done) => window.AhrefsAnalytics.sendEvent(${JSON.stringify(FORM_EVENT_NAME)}, { props: { form }, callback: () => done() }))`
    }),
    // Its script records each click on a link off the site by itself, so only one to the site's own address (a
    // document) is sent, and only once the script has loaded.
    event: () => '(name, url) => new URL(url).host === location.host && window.AhrefsAnalytics?.sendEvent?.(name, { props: { url } })'
  },
  {
    id: 'datafast',
    name: 'DataFast',
    category: 'cookieless',
    rank: 11,
    terms: ['analytics', 'stats', 'tracking', 'events', 'goals', 'revenue', 'cookieless', 'privacy', 'GDPR', 'datafa.st'],
    summary: 'Visit counts and goals, in DataFast’s cookieless mode.',
    links: { service: 'https://datafa.st/dashboard', setting: 'https://datafa.st/docs/script-configuration' },
    setup: `Add the site in DataFast under the same domain. Each form sent is its “${GA_FORM_EVENT_NAME}” goal.`,
    fields: [
      {
        key: 'websiteId',
        label: 'Website ID',
        info: 'The data-website-id in your DataFast website’s tracking script, starting dfid_. You can paste the whole <script> tag here.',
        placeholder: 'dfid_…',
        max: DATAFAST_PASTE_MAX,
        missing: 'Enter the website ID from your DataFast tracking script.',
        takesAddress: true,
        fills: datafastSnippet,
        text: (v) => datafastValue(v, 'websiteId'),
        problem: (v) => (DATAFAST_ID.test(v) ? null : 'A DataFast website ID starts dfid_, such as dfid_AbC123, from its tracking script.')
      },
      {
        key: 'domain',
        label: 'Domain',
        siteDomain: true,
        info: 'The website’s domain as you added it in DataFast, also in its tracking script as data-domain.',
        placeholder: 'example.com',
        max: DATAFAST_PASTE_MAX,
        missing: 'Enter the website’s domain as you added it in DataFast.',
        takesAddress: true,
        fills: datafastSnippet,
        text: (v) => hostText(datafastValue(v, 'domain')),
        problem: (v) => (HOST.test(v) && v.includes('.') ? null : 'Enter the website’s domain as DataFast knows it, such as example.com.')
      }
    ],
    fillsUpdates: true,
    // The ID is checked and the domain a host name: neither needs escaping.
    tags: (s) =>
      `${DATAFAST_QUEUE}\n<script defer src="${DATAFAST_SCRIPT}" data-website-id="${s.websiteId}" data-domain="${s.domain}"></script>`,
    // Its script reads DataFast's own exclusion flag (localStorage's datafast_ignore) before each thing it sends, so a
    // yes taken back answers that read with "true" from then on in this document (and empties the queue): it stays quiet
    // while the reload is held up, and nothing is stored, so no other page or a visitor's own exclusion is touched.
    consent: () => ({
      denied: `if (window.datafast?.q) window.datafast.q.length = 0;\n\t\t\tconst read = Storage.prototype.getItem;\n\t\t\tStorage.prototype.getItem = function (key) {\n\t\t\t\treturn key === 'datafast_ignore' ? 'true' : read.call(this, key);\n\t\t\t};`
    }),
    origins: [new URL(DATAFAST_SCRIPT).origin],
    // A goal's name is lowercase letters, digits, _, - and : (https://datafa.st/docs/custom-goals), so it takes Google
    // Analytics' name. Its call returns nothing to wait for.
    formEvent: () => ({
      ready: 'window.datafast?.soQueue ? undefined : window.datafast',
      send: `(form) => window.datafast(${JSON.stringify(GA_FORM_EVENT_NAME)}, { form })`
    }),
    // Through the queue until its script has loaded, under a name DataFast takes (datafastGoalName).
    event: () => '(name, url) => window.datafast?.(datafastGoalName(name), { url })'
  },
  {
    id: 'cabin',
    name: 'Cabin Analytics',
    category: 'cookieless',
    rank: 12,
    terms: ['analytics', 'stats', 'tracking', 'events', 'cookieless', 'privacy', 'GDPR', 'withcabin'],
    summary: 'Privacy-first visit counts and events, with nothing to set up here.',
    links: { service: 'https://withcabin.com/', setting: 'https://docs.withcabin.com/install' },
    setup:
      'Add the site’s domain in Cabin too: it counts each visit under the domain it is made on. Forms sent and counted links show only on a Cabin plan that includes custom events.',
    // It has no setting: Cabin knows the site by its hostname.
    fields: [],
    tags: () => `<script async defer src="${CABIN_SCRIPT}"></script>`,
    origins: [new URL(CABIN_SCRIPT).origin, CABIN_REPORTS],
    // An event of Cabin's is a name alone, so the form's name goes in it: https://docs.withcabin.com/events. Its call
    // sends a beacon before it returns, and exists only once its script has run.
    formEvent: () => ({
      ready: 'window.cabin?.event',
      send: `(form) => window.cabin.event(${JSON.stringify(`${FORM_EVENT_NAME}: `)} + form)`
    }),
    event: () => '(name) => window.cabin?.event(name)',
    // Its own switch for leaving a page out (window.disableCabin), which its script deletes as it reads it: locked on,
    // over one the page already set, so no later page or time on page is reported. Its events do not ask it, so
    // window.cabin is held too, against a script still loading; blockMe, a visitor's own opt-out, stays.
    consent: () => ({
      denied: `try { Object.defineProperty(window, 'disableCabin', { configurable: false, get: () => true }); } catch { Reflect.set(window, 'disableCabin', true); }
\t\t\ttry {
\t\t\t\tconst quiet = { event: async () => {}, blockMe: window.cabin?.blockMe ?? (() => {}) };
\t\t\t\tObject.defineProperty(window, 'cabin', { configurable: false, get: () => quiet, set: () => {} });
\t\t\t} catch {}`
    })
  },
  {
    id: 'openpanel',
    name: 'OpenPanel',
    category: 'cookieless',
    rank: 13,
    terms: ['analytics', 'stats', 'tracking', 'events', 'cookieless', 'privacy', 'EU', 'GDPR', 'open source', 'self-hosted'],
    summary: 'Open-source visit counts and events, in OpenPanel Cloud or on your own server.',
    links: { service: 'https://dashboard.openpanel.dev/', setting: 'https://openpanel.dev/docs/sdks/script' },
    setup: 'Add the site’s domain to the allowed domains of the project in OpenPanel too: it takes visits only from those.',
    fields: [
      {
        key: 'clientId',
        label: 'Client ID',
        info: 'The client ID in your OpenPanel project’s settings, also in its snippet as clientId. It is public, made to be in a website’s code.',
        placeholder: '3f2a9c1e-7b4d-4e8a-9c2f-1a5d6e8b0c47',
        max: 64,
        missing: 'Enter the client ID from your OpenPanel project’s settings.',
        text: trimmed,
        problem: (v) =>
          v.startsWith('sec_')
            ? 'That is a client secret, which must never be in a website: use the client ID.'
            : /^[A-Za-z0-9_-]{8,64}$/.test(v)
              ? null
              : 'An OpenPanel client ID is a code of letters, digits and dashes, from your project’s settings.'
      },
      {
        key: 'apiUrl',
        label: 'API address',
        info: 'Only for OpenPanel you host yourself, or serve from your own domain: the address of its API, such as https://openpanel.example.com/api. Leave it empty for OpenPanel Cloud.',
        placeholder: 'https://openpanel.example.com/api',
        max: ADDRESS_MAX,
        optional: true,
        advanced: true,
        takesAddress: true,
        text: openpanelApiText,
        problem: openpanelApiProblem
      },
      requestField(
        'script',
        'Only for OpenPanel’s script served from your own domain: its full address, such as /stats/op1.js there. Leave it empty to load it from openpanel.dev.',
        '/stats/op1.js'
      )
    ],
    // The ID is letters, digits and dashes, and an address an origin or a path of unreserved characters: none needs
    // escaping. On a site that asks, the tags run once the visitor accepts, and `filter`, which OpenPanel asks before
    // everything it sends, drops all of it once that yes no longer holds.
    tags: (s) => {
      const says = JSON.stringify(CONSENT_PURPOSE_ATTRS.analytics);
      const api = s.apiUrl ? ` apiUrl: ${JSON.stringify(s.apiUrl)},` : '';
      return `<script>(() => {\n\t${OPENPANEL_QUEUE}\n\tconst root = document.documentElement, held = root.getAttribute(${says}) === 'accept';\n\twindow.op('init', { clientId: ${JSON.stringify(s.clientId)},${api} trackScreenViews: true, filter: () => !held || root.getAttribute(${says}) === 'accept' });\n})();</script>\n<script async src="${s.script || OPENPANEL_SCRIPT}"></script>`;
    },
    origins: [new URL(OPENPANEL_SCRIPT).origin, OPENPANEL_API],
    // op1.js retries a report that failed without asking `filter` again, so a yes taken back stops its transport too.
    consent: () => ({ denied: `const api = window.openpanel?.api;\n\t\t\tif (api) api.post = async () => null;` }),
    // Its script, when the author serves it, and the one address it reports to at their own API.
    ownRequests: (s) => [...(s.script ? [s.script] : []), ...(s.apiUrl ? [`${s.apiUrl}/track`] : [])],
    // A form is recorded once op1.js has run (window.openpanel, never an element with that ID), not left on the queue as the page goes on. Its report
    // is a keepalive request, which leaves though the page does.
    formEvent: () => ({
      ready: 'window.openpanel?.track && window.op',
      send: `(form) => window.op?.('track', ${JSON.stringify(FORM_EVENT_NAME)}, { form })`
    }),
    // Through the queue until its script has loaded. OpenPanel reads these three names as its own page views and
    // visits, so a link given one is told apart.
    event: () =>
      "(name, url) => window.op?.('track', /^(screen_view|session_start|session_end)$/.test(name) ? `link ${name}` : name, { url })"
  },
  {
    id: 'swetrix',
    name: 'Swetrix',
    category: 'cookieless',
    rank: 14,
    terms: ['analytics', 'stats', 'tracking', 'events', 'cookieless', 'privacy', 'GDPR', 'open source', 'self-hosted'],
    summary: 'Open-source visit counts and events, in Swetrix’s cloud or on your own server.',
    links: { service: 'https://swetrix.com/', setting: 'https://swetrix.com/docs/install-script' },
    fields: [
      {
        key: 'projectId',
        label: 'Project ID',
        info: 'The 12-character Project ID of your project in Swetrix, shown in its settings and in its installation snippet.',
        placeholder: 'WvZCYTrOPzSK',
        max: 12,
        missing: 'Enter the Project ID of your project in Swetrix.',
        text: trimmed,
        problem: (v) => (SWETRIX_ID.test(v) ? null : 'Enter the 12-character Project ID Swetrix gives your project.')
      },
      requestField(
        'script',
        'Only for Swetrix you serve yourself or through a proxy: the script’s full address. Leave it empty to use Swetrix’s own.',
        '/stats/swetrix.js'
      ),
      {
        ...requestField(
          'collector',
          'Only for Swetrix you host yourself or reach through a proxy: the address its script sends to (apiURL), such as https://stats.example.com/backend/v1/log. Leave it empty for Swetrix’s cloud.',
          '/stats/log'
        ),
        // The script adds its own slash after it.
        text: (v) => requestText(v).replace(/(?<=.)\/$/, '')
      }
    ],
    // An ID is letters, digits and dashes, and an address an origin or a path of unreserved characters.
    tags: (s) => {
      const { script, collector } = swetrixAddresses(s);
      return `<script>window.soSwetrix?.load(${[script, s.projectId, collector].map((v) => JSON.stringify(v)).join(', ')});</script>`;
    },
    pageChanges: () => SWETRIX_QUEUE,
    origins: [new URL(SWETRIX_SCRIPT).origin, new URL(SWETRIX_COLLECTOR).origin],
    ownRequests: (s) => {
      const { script, collector, own } = swetrixAddresses(s);
      // Its page views, events and heartbeat.
      return own ? [script, ...['/', '/custom', '/hb'].map((path) => `${collector}${path}`)] : [];
    },
    formEvent: () => ({
      ready: 'window.soSwetrix?.report',
      send: `(form) => window.soSwetrix.report({ ev: ${JSON.stringify(FORM_EVENT_NAME)}, meta: { form } })`
    }),
    // Through the queue until it is counting.
    event: () => '(name, url) => window.soSwetrix?.track({ ev: name, meta: { url } })',
    consent: () => ({ denied: 'window.soSwetrix?.stop();' })
  },
  {
    id: 'vemetric',
    name: 'Vemetric',
    category: 'cookieless',
    rank: 15,
    terms: ['analytics', 'stats', 'tracking', 'events', 'cookieless', 'privacy', 'EU', 'GDPR', 'open source'],
    summary: 'Open-source, EU-hosted visit counts and events.',
    links: { service: 'https://app.vemetric.com/', setting: 'https://vemetric.com/docs/sdks/html-script' },
    setup: `Each form sent is its “${FORM_EVENT_NAME}” event. Clicks on links to other sites are counted there without any setup.`,
    fields: [
      {
        key: 'token',
        label: 'Project token',
        info: 'The data-token in your Vemetric project’s snippet, in its settings. You can paste the whole snippet here.',
        placeholder: 'AbCdEf0123456789',
        max: VEMETRIC_PASTE_MAX,
        missing: 'Enter the project token from your Vemetric project’s settings.',
        takesAddress: true,
        text: vemetricTokenText,
        problem: (v) =>
          VEMETRIC_TOKEN.test(v)
            ? null
            : 'A Vemetric project token is a short code of letters and digits, from its snippet’s data-token. A snippet with a proxy (data-host), masked paths (data-mask-paths) or vmtrcOptions is not supported.'
      }
    ],
    // The token is letters and digits alone, so it needs no escaping. Its hub and no cookies are said on the tag, over
    // whatever the page's own code puts in window.vmtrcOptions.
    tags: (s) =>
      `${VEMETRIC_QUEUE}\n<script defer src="${VEMETRIC_SCRIPT}" data-token="${s.token}" data-host="${VEMETRIC_HUB}" data-allow-cookies="false"></script>`,
    // Its script has no opt-out, and its listeners stay while a reload is held up: so a yes taken back drops what goes to
    // its hub from this document (beacons and XHR, whether its script has loaded or not), and empties the queue.
    consent: () => ({
      denied: `if (window.vmtrcq) window.vmtrcq.length = 0;
\t\t\tconst own = (url) => String(url).startsWith(${JSON.stringify(`${VEMETRIC_HUB}/`)});
\t\t\tconst beacon = navigator.sendBeacon;
\t\t\tnavigator.sendBeacon = function (url, data) { return own(url) || beacon.call(this, url, data); };
\t\t\tconst open = XMLHttpRequest.prototype.open;
\t\t\tXMLHttpRequest.prototype.open = function (method, url, ...rest) { open.call(this, method, url, ...rest); if (own(url)) this.send = () => {}; };`
    }),
    origins: [new URL(VEMETRIC_SCRIPT).origin, VEMETRIC_HUB],
    // Its call returns a promise of the report, sent by XHR: https://vemetric.com/docs/sdks/html-script#trackevent
    formEvent: () => ({
      ready: 'window.vmtrc?.soQueue ? undefined : window.vmtrc',
      send: `(form) => window.vmtrc?.('trackEvent', ${JSON.stringify(FORM_EVENT_NAME)}, { eventData: { form } })`
    }),
    // By beacon, as the click may leave the page, and through the queue until its script has loaded.
    event: () => "(name, url) => window.vmtrc?.('trackEvent', name, { eventData: { url }, beacon: true })"
  },
  {
    id: 'seline',
    name: 'Seline',
    category: 'cookieless',
    rank: 16,
    terms: ['analytics', 'stats', 'tracking', 'events', 'cookieless', 'privacy', 'GDPR'],
    summary: 'Simple, private visit counts and events.',
    links: { service: 'https://seline.com/', setting: 'https://seline.com/docs/install-seline' },
    setup: `Each form sent is its “${FORM_EVENT_NAME}” event.`,
    fields: [
      {
        key: 'token',
        label: 'Project token',
        info: 'The token in your Seline project’s settings, also in its snippet as data-token. You can paste the whole <script> tag here.',
        placeholder: '0a1b2c3d4e5f6a7',
        max: SELINE_PASTE_MAX,
        missing: 'Enter the project token from your Seline project’s settings.',
        takesAddress: true,
        text: selineTokenText,
        problem: (v) =>
          SELINE_TOKEN.test(v)
            ? null
            : 'A Seline project token is a short code of letters and digits, from its snippet’s data-token. A snippet with a proxy (data-api-host), skipped or masked paths, outbound links (data-outbound) or page views turned off is not supported.'
      }
    ],
    // The token is letters, digits, - and _ alone, so it needs no escaping.
    tags: (s) => `<script async src="${SELINE_SCRIPT}" data-token="${s.token}"></script>`,
    // Its script reads its own opt-out flag (localStorage's seline-do-not-track) before each thing it sends, so a yes
    // taken back answers that read with "1" from then on in this document, whether the script has loaded or not: nothing
    // is stored, so no later yes is refused. The mark it keeps of having reported where the visitor came from goes too,
    // and is not written again, as it would be by a script that arrives late or a hidden tab shown for the first time.
    consent: () => ({
      denied: `const read = Storage.prototype.getItem;
\t\t\tStorage.prototype.getItem = function (key) {
\t\t\t\treturn key === 'seline-do-not-track' ? '1' : read.call(this, key);
\t\t\t};
\t\t\tconst write = Storage.prototype.setItem;
\t\t\tStorage.prototype.setItem = function (key, value) {
\t\t\t\tif (key !== 'seline:referrer') write.call(this, key, value);
\t\t\t};
\t\t\ttry { sessionStorage.removeItem('seline:referrer'); } catch {}`
    }),
    origins: [new URL(SELINE_SCRIPT).origin, SELINE_API],
    // Its call returns nothing to wait for; its report is a beacon or a keepalive request, which leaves though the page does.
    formEvent: () => ({
      ready: 'window.seline?.track',
      send: `(form) => window.seline?.track(${JSON.stringify(FORM_EVENT_NAME)}, { form })`
    }),
    event: () => '(name, url) => window.seline?.track?.(name, { url })'
  },
  {
    id: 'clicky',
    name: 'Clicky',
    category: 'behavior',
    rank: 3,
    terms: ['analytics', 'stats', 'tracking', 'real-time', 'goals', 'heatmaps', 'getclicky', 'cookies'],
    summary: 'Real-time visits, visitors and goals. Sets cookies unless visitor privacy is on in Clicky.',
    links: { service: 'https://clicky.com/user/', setting: 'https://clicky.com/help/custom' },
    setup: `Each form sent is a goal in Clicky, named “${FORM_EVENT_NAME}:” and the form’s name. Clicky lists clicks on links to other sites and downloads by itself.`,
    fields: [
      {
        key: 'siteId',
        label: 'Site ID',
        info: 'The number in your Clicky site’s Preferences, on the Info tab. You can paste the whole tracking code here.',
        placeholder: '101234567',
        max: CLICKY_PASTE_MAX,
        missing: 'Enter the site ID from your Clicky site’s preferences.',
        text: clickyIdText,
        problem: (v) =>
          CLICKY_ID.test(v) ? null : 'A Clicky site ID is a number, such as 101234567, from the Info tab of the site’s preferences.'
      }
    ],
    // Those its script and its server's answers keep on the site's domain. _no_tracky_<id>, a visitor's own opt-out, stays.
    cookies: (s) => new RegExp(`^(?:_jsuid|_first_pageview|_referrer_og|_utm_og|_custom_data_[A-Za-z0-9_-]+|_heatmaps_g2g_${s.siteId})$`),
    handover: 'it uses cookies unless visitor privacy is on in its own preferences',
    // The ID is digits alone, so it needs no escaping. Its script reports the page 200 ms after it has run, with the
    // address and title it finds then: both are held to the first page's until it has (a visitor may have moved on
    // while it loaded), and pages moved to meanwhile wait for that, on a timer as long as Clicky's and set after it, so it
    // runs next. `defer`: Svelte writes the title after these tags. Clicky reads its settings as it goes.
    tags: (s) => {
      const script = `${CLICKY_SCRIPTS}${s.siteId}.js`;
      return `<script>(() => {
	const custom = (window.clicky_custom = window.clicky_custom || {});
	const listen = EventTarget.prototype.addEventListener, d = document;
	${MATOMO_HELD}
	let first = true;
	const named = () => { if (first) custom.title = d.title; };
	custom.history_disable = 1;
	custom.href = location.pathname + location.search;
	if (d.readyState === 'loading') listen.call(d, 'readystatechange', named, { once: true });
	else named();
	const send = (view) => {
		${MATOMO_SENDS}
		window.clicky?.log?.(view.url.replace(/#.*/, ''), view.title, 'pageview');
	};
	listen.call(d, 'load', (e) => {
		if (!first || e.target.src !== ${JSON.stringify(script)}) return;
		// It arrived after the visitor's yes was taken back, in a page that stayed.
		if (held && root.getAttribute(${JSON.stringify(CONSENT_PURPOSE_ATTRS.analytics)}) !== 'accept') {
			${CLICKY_STOP}
			return;
		}
		setTimeout(() => {
			first = false;
			delete custom.href;
			delete custom.title;
			const waiting = ${CLICKY_PAGES} || [];
			${CLICKY_PAGES} = { push: send };
			waiting.forEach(send);
		}, 200);
	}, true);
})();</script>
<script defer src="${script}"></script>`;
    },
    // Told only once the first page has been reported (its tags), by https://clicky.com/help/custom/manual's call.
    pageChanges: () => `(view) => (${CLICKY_PAGES} = ${CLICKY_PAGES} || []).push(view)`,
    // Before the cookies are expired: a report under way would bring them back with its answer. A script that arrives
    // after this stops itself as it loads (its tags).
    consent: () => ({ denied: CLICKY_STOP }),
    origins: [new URL(CLICKY_SCRIPTS).origin, CLICKY_REPORTS],
    // A goal named here needs no setting up in Clicky, and logs no action. Its report is a keepalive request, which
    // leaves though the page does.
    formEvent: () => ({
      ready: 'window.clicky?.goal',
      send: `(form) => window.clicky.goal(${JSON.stringify(`${FORM_EVENT_NAME}: `)} + form)`
    }),
    // A name of digits alone is a goal's ID to Clicky, so a link given one is told apart.
    event: () => '(name) => window.clicky?.goal?.(/^[0-9]+$/.test(name) ? `link ${name}` : name)'
  },
  {
    id: 'betterloop',
    name: 'Betterloop',
    category: 'cookieless',
    rank: 17,
    terms: ['analytics', 'stats', 'tracking', 'events', 'cookieless', 'privacy', 'site monitoring'],
    summary: 'Pageviews, clicks, errors and page speed, with counted links and sent forms as events.',
    links: { service: 'https://betterloopai.com/', setting: 'https://betterloopai.com/docs/install#sveltekit' },
    setup: `Add the published site’s origin in your Betterloop project’s settings, then check for a pageview in Setup. Each form sent is its “${GA_FORM_EVENT_NAME}” event.`,
    handover: 'it records pageviews, clicks, errors and page speed',
    sessionKeys: [BETTERLOOP_SESSION],
    fields: [
      {
        key: 'writeKey',
        label: 'Write key',
        info: 'Copy the public write key from Setup in your Betterloop project.',
        placeholder: 'bl_…',
        max: 64,
        missing: 'Enter the public write key from your Betterloop project’s Setup.',
        text: trimmed,
        problem: (v) =>
          BETTERLOOP_WRITE_KEY.test(v)
            ? null
            : 'A Betterloop write key starts with bl_ (or the older fp_), followed by letters, digits, _ or -.'
      }
    ],
    // The key is letters, digits, _ and - alone, so it needs no escaping.
    tags: (s) =>
      `<script defer id="${BETTERLOOP_ID}" src="${BETTERLOOP_SCRIPT}" data-key="${s.writeKey}" data-exclude-selectors="[data-so-consent],.so-consent"></script>`,
    consent: () => ({
      denied: `document.getElementById('${BETTERLOOP_ID}')?.removeAttribute('data-key');
			try { sessionStorage.removeItem(${JSON.stringify(BETTERLOOP_SESSION)}); } catch {}
			window.Betterloop?.shutdown({ discard: true });`
    }),
    origins: [new URL(BETTERLOOP_SCRIPT).origin],
    formEvent: () => ({
      ready: 'window.Betterloop?.track',
      // A name its Custom events by name view counts: a letter, then letters, digits, _, -, . and :.
      send: `() => window.Betterloop.track(${JSON.stringify(GA_FORM_EVENT_NAME)})`
    }),
    // Under a name that view counts (betterloopEventName).
    event: () => '(name) => window.Betterloop?.track?.(betterloopEventName(name))'
  },
  {
    id: 'pinterestTag',
    name: 'Pinterest Tag',
    category: 'advertising',
    rank: 4,
    terms: ['Pinterest', 'pins', 'ads', 'advertising', 'conversion tracking', 'conversions', 'leads', 'pintrk', 'cookies'],
    summary:
      'Records the pages visitors see and the forms they send as leads for your Pinterest ads, so Pinterest can measure and optimize them. Sets cookies for advertising.',
    links: {
      service: 'https://ads.pinterest.com/',
      setting: 'https://help.pinterest.com/en/business/article/install-the-pinterest-tag'
    },
    setup:
      'The tag is added with Automatic enhanced match off, so it never reads what visitors type into the site’s forms: keep it off in the tag’s settings in Pinterest Ads Manager (Ads > Conversions) too.',
    // Its own on the site's domain, as its code names them (_epik, _derived_epik, _pin_unauth, _pin_aem and the rest),
    // and _pinterest_ct_ua, which Pinterest's cookie list names too.
    cookies: /^(?:_epik(?:_fast|o)?|_derived_epik|_pin_unauth|_pin_aem|_nccapi_url|_pinterest_ct_ua)$/,
    advertising: true,
    handover: 'it records the pages visitors see, and each form sent as a lead, for the site’s Pinterest ads',
    fields: [
      {
        key: 'tagId',
        label: 'Tag ID',
        info: 'The 13-digit ID of your Pinterest Tag, in Pinterest Ads Manager under Ads > Conversions. You can paste the tag’s whole base code here.',
        placeholder: '2612345678901',
        max: PINTEREST_PASTE_MAX,
        missing: 'Enter the tag ID from Pinterest Ads Manager’s Conversions page.',
        takesAddress: true,
        text: pinterestTagIdText,
        problem: (v) =>
          PINTEREST_TAG_ID.test(v) ? null : 'A Pinterest tag ID is 13 digits, such as 2612345678901, from Pinterest Ads Manager.'
      }
    ],
    // The ID is digits alone, so it needs no escaping. Pinterest's queue first, then its code, as its base code has
    // them, without its <noscript> image: its page call counts the page it starts on. A page brought back by Back or
    // Forward whole (the back-forward cache) runs nothing again, so it is counted as it shows, as a page seen is, while the yes holds (the
    // consent script, which reads the answer again first, heard the event before).
    tags: (s) =>
      `<script>${PINTEREST_QUEUE}\nwindow.pintrk('load', '${s.tagId}', ${PINTEREST_NO_ENHANCED_MATCH});\nwindow.pintrk('page');\n(() => {\n\t${PINTEREST_HELD}\n\tconst seen = ${PINTEREST_PAGE_SEEN};\n\taddEventListener('pageshow', (e) => e.persisted && !(${PINTEREST_SENDS}) && seen());\n})();</script>\n<script async src="${PINTEREST_SCRIPT}"></script>`,
    // A yes taken back: what still waits on the queue, before the tag's code has read it, is dropped, so a tag that
    // loads after (a reload the page holds up) sends nothing; then its no (https://help.pinterest.com/en/business/article/pinterest-tag-parameters-and-cookies),
    // on which its code deletes its cookies and what it keeps in local storage. What it kept there is cleared here too.
    consent: () => ({
      denied: `const pin = window.pintrk;
			if (typeof pin === 'function') {
				if (Array.isArray(pin.queue) && pin.queue.push === Array.prototype.push) pin.queue.length = 0;
				pin('setconsent', false);
			}
			try { for (const key of ${JSON.stringify(PINTEREST_STORAGE)}) localStorage.removeItem(key); } catch {}`
    }),
    // Each page after the first (PINTEREST_PAGE_SEEN).
    pageChanges: () => PINTEREST_PAGE_SEEN,
    origins: [new URL(PINTEREST_SCRIPT).origin, ...PINTEREST_REPORTS],
    // A lead, its type the form's name alone, with the tag's callback once it has been sent (or refused).
    formEvent: () => ({
      ready: 'window.pintrk',
      send: "(form) => new Promise((done) => { const timer = setTimeout(done, 1000); window.pintrk('track', 'lead', { lead_type: form }, () => (clearTimeout(timer), done())); })"
    })
  },
  {
    id: 'tiktokPixel',
    name: 'TikTok Pixel',
    category: 'advertising',
    rank: 5,
    terms: ['TikTok', 'ttq', 'ads', 'advertising', 'conversion tracking', 'conversions', 'pixel', 'cookies'],
    summary:
      'Records the pages visitors see and the forms they send for your TikTok ads, so TikTok can measure and optimize them. Sets cookies for advertising.',
    links: {
      service: 'https://ads.tiktok.com/i18n/events_manager',
      setting: 'https://ads.tiktok.com/help/article/get-started-pixel'
    },
    setup:
      'TikTok counts the pages visitors move to without a reload itself: keep single-page application pageview measurement on in the pixel’s settings in TikTok Events Manager, or only the first page of each visit is counted. Keep Automatic Advanced Matching off there too, so the pixel never reads what visitors type into the site’s forms.',
    // Its own on the site's domain: the visitor's ID (_ttp), whether cookies work (_tt_enable_cookie), the session's
    // (ttcsid, and ttcsid_ with the pixel ID) and the ad click's (ttclid).
    cookies: /^(?:_ttp|_tt_enable_cookie|ttcsid(?:_[A-Za-z0-9]+)?|ttclid)$/,
    advertising: true,
    handover: 'it records the pages visitors see, and each form sent, for the site’s TikTok ads',
    fields: [
      {
        key: 'pixelId',
        label: 'Pixel ID',
        info: 'The 20-character ID of your pixel, in TikTok Events Manager under Data sources. You can paste the pixel’s whole base code here.',
        placeholder: 'C4A1B2C3D4E5F6G7H8I9',
        max: TIKTOK_PASTE_MAX,
        missing: 'Enter the pixel ID from TikTok Events Manager.',
        takesAddress: true,
        text: tiktokPixelIdText,
        problem: (v) =>
          TIKTOK_PIXEL_ID.test(v)
            ? null
            : 'A TikTok pixel ID is 20 capital letters and digits, such as C4A1B2C3D4E5F6G7H8I9, from TikTok Events Manager.'
      }
    ],
    // The ID is capitals and digits alone, so it needs no escaping. TikTok's queue, then its load and page calls, as its
    // base code has them: the page call counts the page it starts on, and TikTok's own measurement each page after it.
    tags: (s) => `<script>(() => {\n\t${TIKTOK_QUEUE}\n\tttq.load('${s.pixelId}');\n\tttq.page();\n})();</script>`,
    // The visitor's yes, through Cookie Consent Mode, once its code is set up after it (https://business-api.tiktok.com/portal/docs/pixel-cookie-consent-mode/v1.3).
    // A yes taken back: what still waits on the queue, before its code has read it, is dropped, the pixel it would load
    // with it, so code that loads after (a reload the page holds up) sets up no pixel and sends nothing; then it is revoked, and what its code kept for the visit is cleared.
    consent: () => ({
      granted: '<script>window.ttq.grantConsent();</script>',
      denied: `const tt = window.ttq;
			if (tt && typeof tt.revokeConsent === 'function') {
				if (Array.isArray(tt) && tt.push === Array.prototype.push) {
					tt.length = 0;
					tt._i = {};
				}
				tt.revokeConsent();
			}
			try { for (const key of ${JSON.stringify(TIKTOK_STORAGE)}) { localStorage.removeItem(key); sessionStorage.removeItem(key); } } catch {}`
    }),
    origins: [new URL(TIKTOK_SCRIPT).origin, ...TIKTOK_REPORTS],
    // TikTok's standard form event, named by the form alone (https://ads.tiktok.com/help/article/standard-events-parameters).
    // Its call returns nothing to wait for.
    formEvent: () => ({
      ready: 'window.ttq?.track',
      send: "(form) => window.ttq.track('SubmitForm', { description: form })"
    })
  },
  {
    id: 'linkedinInsight',
    name: 'LinkedIn Insight Tag',
    category: 'advertising',
    rank: 6,
    terms: ['LinkedIn', 'lintrk', 'B2B', 'ads', 'advertising', 'conversion tracking', 'conversions', 'retargeting', 'pixel', 'cookies'],
    summary:
      'Records the pages visitors see, what they click and, if you choose, the forms they send for your LinkedIn ads, so LinkedIn can measure and optimize them. Sets cookies for advertising.',
    links: {
      service: 'https://www.linkedin.com/campaignmanager/',
      setting: 'https://www.linkedin.com/help/lms/answer/a418880'
    },
    setup:
      'To count the forms visitors send as a conversion, set up an event-specific Insight Tag conversion in LinkedIn Campaign Manager and copy the conversion ID from its code (conversion_id).',
    // Those LinkedIn's cookie table (https://www.linkedin.com/legal/l/cookie-table) lists on the site's own domain by a
    // name of its own, and li_adsId, which its code sets where local storage is refused. The rest are on linkedin.com,
    // out of the page's reach.
    cookies: /^(?:li_fat_id|li_giant|li_adsId|ln_or|oribi_cookie_test|oribili_user_guid)$/,
    advertising: true,
    handover:
      'it records the pages visitors see and what they click, and can count each form sent as a conversion, for the site’s LinkedIn ads',
    fields: [
      {
        key: 'partnerId',
        label: 'Partner ID',
        info: 'The number of your Insight Tag, in LinkedIn Campaign Manager under Measure > Signals manager > Insight Tag: in its code it is _linkedin_partner_id. You can paste the tag’s whole code here.',
        placeholder: '1234567',
        max: LINKEDIN_PASTE_MAX,
        missing: 'Enter the partner ID from your Insight Tag in LinkedIn Campaign Manager.',
        takesAddress: true,
        // A conversion is another account's once the partner ID changes.
        resets: ['conversionId'],
        // The tag's code pasted with a conversion's event code after it names both.
        fills: linkedinFills('partnerId'),
        text: (v) => linkedinCode(v)?.partnerId ?? trimmed(v),
        problem: (v) =>
          LINKEDIN_PARTNER_ID.test(v)
            ? null
            : 'A LinkedIn partner ID is a number, such as 1234567, from your Insight Tag in LinkedIn Campaign Manager.'
      },
      {
        key: 'conversionId',
        label: 'Conversion ID',
        info: 'The number of the conversion each form sent counts as: in its event-specific code it is conversion_id. You can paste that whole code here. Leave it empty to add the tag without sending form conversions.',
        placeholder: '12345678',
        max: LINKEDIN_PASTE_MAX,
        optional: true,
        takesAddress: true,
        hint: 'Leave it empty to add the tag without sending form conversions.',
        fills: linkedinFills('conversionId'),
        text: (v) => linkedinCode(v)?.conversionId ?? trimmed(v),
        problem: (v) =>
          LINKEDIN_CONVERSION_ID.test(v)
            ? null
            : 'A LinkedIn conversion ID is a number, such as 12345678, from the conversion’s event-specific code (conversion_id).'
      }
    ],
    fillsUpdates: true,
    facts: (s) => [
      { value: s.partnerId, name: 'Partner ID' },
      s.conversionId ? { text: 'Form conversion', value: s.conversionId } : { text: 'Tag only, no form conversions' }
    ],
    // The ID is digits alone, so it needs no escaping. LinkedIn's queue first, then its code, as its base code has them,
    // without its <noscript> image. Its code counts the page it starts on and each page after it by itself.
    tags: (s) => `<script>${linkedinQueue(s.partnerId)}</script>\n<script async src="${LINKEDIN_SCRIPT}"></script>`,
    // LinkedIn has no call that takes a yes back, so none is made: the reload is what stops the tag. Until the page has
    // gone, or where it stays (a reload the page holds up), it is kept from sending more: lintrk does nothing, for
    // any script that calls it, and what waited on its queue goes with it; its code, if still loading, is moved to a document that runs no scripts; and, as far as its code allows
    // (settings of its own, which LinkedIn does not document), its reports of pages, clicks and time on the page are off,
    // the last of which it would send as the page is left. What it kept in local storage is cleared.
    consent: () => ({
      denied: `window.lintrk = () => {};
			const inert = document.implementation.createHTMLDocument('');
			for (const s of document.querySelectorAll('script[src="${LINKEDIN_SCRIPT}"]')) inert.adoptNode(s);
			const actions = (window.ORIBILI ??= {});
			actions.scriptInitialized = true;
			actions.enableDwellTracking = false;
			try { actions._DEBUG?.disableScript?.(); } catch {}
			try { for (const key of ${JSON.stringify(LINKEDIN_STORAGE)}) localStorage.removeItem(key); } catch {}`
    }),
    origins: [new URL(LINKEDIN_SCRIPT).origin, ...LINKEDIN_REPORTS],
    // The conversion alone, never the form's name or what was typed, with the tag's callback once it has been sent.
    formEvent: (s) =>
      s.conversionId
        ? {
            ready: 'window.lintrk',
            send: `() => new Promise((done) => { const timer = setTimeout(done, 1000); window.lintrk('track', { conversion_id: ${Number(s.conversionId)}, commandCallback: () => (clearTimeout(timer), done()) }); })`
          }
        : null
  },
  {
    id: 'metaPixel',
    name: 'Meta Pixel',
    category: 'advertising',
    rank: 3,
    terms: [
      'Meta',
      'Facebook',
      'Instagram',
      'fbq',
      'ads',
      'advertising',
      'conversion tracking',
      'conversions',
      'leads',
      'pixel',
      'cookies'
    ],
    summary:
      'Records the pages visitors see and the forms they send as leads for your Facebook and Instagram ads, so Meta can measure and optimize them. Sets cookies for advertising.',
    links: {
      service: 'https://business.facebook.com/events_manager2',
      setting: 'https://www.facebook.com/business/help/952192354843755'
    },
    setup:
      'The pixel is added with automatic events and automatic advanced matching off, so it never reads what visitors type into the site’s forms: keep both off in the pixel’s settings in Meta Events Manager too.',
    // Its own on the site's domain: the browser's ID (_fbp), the ad click's (_fbc) and the lead's after one (_fbleid).
    cookies: /^_fb(?:p|c|leid)$/,
    advertising: true,
    handover: 'it records the pages visitors see, and each form sent as a lead, for the site’s Facebook and Instagram ads',
    fields: [
      {
        key: 'pixelId',
        label: 'Pixel ID',
        info: 'The number of your pixel, in Meta Events Manager under Data sources (where Meta may call it a dataset ID). You can paste the pixel’s whole base code here.',
        placeholder: '1234567890123456',
        max: META_PASTE_MAX,
        missing: 'Enter the pixel ID from Meta Events Manager.',
        takesAddress: true,
        text: metaPixelIdText,
        problem: (v) =>
          META_PIXEL_ID.test(v)
            ? null
            : 'A Meta pixel ID is a number of 14 to 18 digits, such as 1234567890123456, from Meta Events Manager.'
      }
    ],
    // The ID is digits alone, so it needs no escaping. Meta's queue, then, before the pixel starts, its automatic events
    // and automatic advanced matching turned off (its settings, which load after, leave what the page turned off alone),
    // then its init and PageView calls, as its base code has them: the PageView counts the page it starts on.
    tags: (s) =>
      `<script>${META_QUEUE}\nwindow.fbq('set', 'autoConfig', false, '${s.pixelId}');\nwindow.fbq('optOut', '${s.pixelId}', 'AutomaticMatching');\nwindow.fbq('init', '${s.pixelId}');\nwindow.fbq('track', 'PageView');</script>\n<script async src="${META_SCRIPT}"></script>`,
    // A yes taken back: what still waits on the queue, before its code has read it, is dropped, so code that loads after
    // (a reload the page holds up) sets up no pixel; then it is revoked (https://developers.facebook.com/docs/meta-pixel/implementation/gdpr),
    // after which its code sends nothing, and what it kept in storage is cleared.
    consent: (s) => ({
      denied: `const fbq = window.fbq;
			if (typeof fbq === 'function') {
				if (Array.isArray(fbq.queue)) fbq.queue.length = 0;
				fbq('consent', 'revoke');
			}
			try { for (const key of ${JSON.stringify(META_STORAGE)}) localStorage.removeItem(key); sessionStorage.removeItem('_fbq_rc_${s.pixelId}'); } catch {}`
    }),
    // Each page after the first (META_PAGE_SEEN).
    pageChanges: () => META_PAGE_SEEN,
    origins: [new URL(META_SCRIPT).origin, ...META_REPORTS],
    originPaths: {
      'https://connect.facebook.net': /^\/(?:[a-z]{2}_[A-Z]{2}\/fbevents\.js$|signals\/|log\/)/,
      'https://www.facebook.com': /^\/(?:tr\/?$|privacy_sandbox\/)/,
      'https://www.instagram.com': /^\/tr\/?$/
    },
    // Meta's standard event for a form sent, named by the form alone (https://developers.facebook.com/docs/meta-pixel/reference).
    // Its call returns nothing to wait for, and its code holds it on the queue while the pixel's settings load: a form
    // going on to the page after sending waits until the queue is empty, for a second at most.
    formEvent: () => ({
      ready: 'window.fbq?.callMethod',
      send: "(form) => { window.fbq('track', 'Lead', { content_name: form }); return new Promise((done) => { const end = Date.now() + 1000, look = () => (window.fbq.queue?.length && Date.now() < end ? setTimeout(look, 25) : done()); look(); }); }"
    })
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

/** The keys under `site.integrations` (a hand edit) that are no integration SiteOrigin Studio has. */
export const unknownIntegrations = (site: Pick<SiteDoc, 'integrations'>): string[] =>
  Object.keys(ownIntegrations(site)).filter((k) => !isIntegrationId(k));

/**
 * Whether the website asks each visitor before analytics and marketing load (SiteDoc.privacyConsent): on, or anything a
 * hand edit left there but off, so a typo never loads trackers unasked.
 */
export const asksConsent = (site: Pick<SiteDoc, 'privacyConsent'>): boolean =>
  site.privacyConsent !== undefined && (site.privacyConsent as unknown) !== false;

/** What a visitor must agree to before an integration runs on a site that asks: Marketing for advertising, else Analytics. */
export const integrationPurpose = (i: Pick<Integration, 'advertising'>): ConsentPurpose => (i.advertising ? 'marketing' : 'analytics');

/** Whether one of the integrations the website runs is for advertising (Integration.advertising). */
export const runsAdvertising = (site: Pick<SiteDoc, 'integrations'>): boolean =>
  usableIntegrations(site).some(({ integration: i }) => i.advertising);

/**
 * The purposes a visitor of a site that asks for consent answers (CONSENT_PURPOSES): Analytics always, and Marketing
 * beside it while the website runs an advertising service.
 */
export const consentPurposes = (site: Pick<SiteDoc, 'integrations'>): ConsentPurpose[] =>
  runsAdvertising(site) ? ['analytics', 'marketing'] : ['analytics'];

/**
 * The site with only the integrations of one consent purpose: the advertising ones for Marketing, the rest for
 * Analytics. A key that is no integration goes with neither.
 */
export function purposeIntegrations<T extends Pick<SiteDoc, 'integrations'>>(site: T, purpose: ConsentPurpose): T {
  const kept = Object.entries(ownIntegrations(site)).filter(
    ([id]) => isIntegrationId(id) && integrationPurpose(integration(id)) === purpose
  );
  return { ...site, integrations: Object.fromEntries(kept) as SiteIntegrations };
}

/** What the author reads a purpose called, as the English banner names its box (visitor text's consentAnalytics, consentMarketing). */
export const PURPOSE_NAMES: Readonly<Record<ConsentPurpose, string>> = { analytics: 'Analytics', marketing: 'Marketing' };

/**
 * What an added integration with usable settings says (#3616): only what SiteOrigin Studio knows, that its code is in the
 * published website (run once a visitor accepts, while the site asks), never that it loads or that visits are counted. Whether they are
 * (the site published, the ID its own, the domain known to the service) only the service's dashboard can tell.
 */
export const integrationStatus = (site: Pick<SiteDoc, 'privacyConsent'>): string =>
  asksConsent(site)
    ? 'Set up. Its code is on every page of the published website, run once a visitor accepts, never in the editor’s preview.'
    : 'Set up. Its code is on every page of the published website, never in the editor’s preview.';

/**
 * Where the added integrations' code goes, said once over the list of them in Site settings (each row says only its own
 * status): the same claim as integrationStatus, for each one set up, and no more. One left out is not among them. Where
 * visitors answer Analytics and Marketing apart, each row says which it waits for.
 */
export const integrationsPlacement = (site: Pick<SiteDoc, 'privacyConsent' | 'integrations'>): string =>
  asksConsent(site)
    ? `Each one set up puts its code on every page of the published website, to run once a visitor accepts${runsAdvertising(site) ? ' what it waits for' : ''}. None runs in the editor’s preview.`
    : 'Each one set up puts its code on every page of the published website. None runs in the editor’s preview.';

/** An address's host, or the address as it is when it has none. */
function hostOf(address: string): string {
  try {
    return new URL(address).host || address;
  } catch {
    return address;
  }
}

/**
 * What Site settings' summary of an added integration says, from its usable settings (integrationSettings): its own
 * facts, or by default its first setting's value and, when it has any, that it uses addresses of the author's own.
 */
export function integrationFacts(integration: Integration, settings: Readonly<Record<string, string>>): IntegrationFact[] {
  if (integration.facts) return integration.facts(settings).filter((f) => f.text || f.value);
  const [first, ...rest] = integration.fields.filter((f) => !f.options);
  const own = rest.some((f) => f.advanced && settings[f.key]);
  // A setting that takes an address (GoatCounter's own collector, say) is said by its host: the rest is in Settings.
  const value = first && settings[first.key] ? (first.takesAddress ? hostOf(settings[first.key]) : settings[first.key]) : '';
  return [...(value ? [{ value, name: first!.label }] : []), ...(own ? [{ text: 'Your own addresses' }] : [])];
}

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
  if (unknown !== null) {
    const keys = integration(id).fields.map((f) => f.key);
    return keys.length
      ? `“${unknown}” is not one of its settings (${keys.join(', ')}).`
      : `It has no settings, so “${unknown}” cannot be used: remove it and add it again.`;
  }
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

/** The services SiteOrigin Studio offers that record events, by name, in the order Site settings lists them. */
export const EVENT_SERVICES: readonly string[] = INTEGRATIONS.filter((i) => i.event).map((i) => i.name);

/** Where Cloudflare Turnstile's widget loads from, for a form that asks for its check (generator/turnstile.ts). */
export const TURNSTILE_ORIGIN = 'https://challenges.cloudflare.com';

/** Where the services' own code is served from and reports to, whatever a site's settings. */
export const INTEGRATION_ORIGINS: readonly string[] = [...new Set([...INTEGRATIONS.flatMap((i) => i.origins), TURNSTILE_ORIGIN])];

/** The paths of an origin that are a service's, for one that serves much else (Integration.originPaths). */
const ORIGIN_PATHS: Readonly<Record<string, RegExp>> = Object.assign({}, ...INTEGRATIONS.map((i) => i.originPaths));

/** Whether an address is a service's own: at one of their origins, and for one that serves much else, at the service's paths. */
const serviceRequest = (at: URL): boolean =>
  INTEGRATION_ORIGINS.includes(at.origin) && (ORIGIN_PATHS[at.origin]?.test(at.pathname) ?? true);

/** The script and report addresses (origin and path) of the self-hosted integrations of the open project's builds. */
const ownRequests = new Set<string>();
/** Their paths on the site's own domain (a proxy there, #3618), as a build served from this computer asks for them. */
const ownPaths = new Set<string>();

/** Whether a host is this computer, where SiteOrigin Studio serves the builds its hidden windows open. */
const thisComputer = (hostname: string): boolean =>
  hostname === '127.0.0.1' || hostname === '[::1]' || hostname === 'localhost' || hostname.endsWith('.localhost');

/**
 * Remembers the addresses of a site's self-hosted integrations (a Plausible, Umami, Rybbit or GoatCounter at the author's own address, a PostHog proxy),
 * so SiteOrigin Studio's hidden windows send nothing to them either: called as a website is built to be opened there (an export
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

/** Whether a request is for an integration's code, reports to one, or loads Turnstile: none goes out from SiteOrigin Studio's own hidden windows. */
export function integrationRequest(url: string): boolean {
  try {
    const at = new URL(url);
    return (
      serviceRequest(at) ||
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
 * Whether one of SiteOrigin Studio's hidden windows leaves a request out: an integration's, a comment service's
 * (shared/comments.ts commentRequest: a provider's own, or the author's own copy of one), or a beacon (navigator.sendBeacon,
 * which analytics in the author's own head code report visits with), so checking a page is never a visit. PostHog's
 * code is left out at any proxy: without it its snippet never starts, so a site whose proxy this run never built (one
 * published before, opened by its address) reports nothing either.
 */
export const quietRequest = (url: string, resourceType: string): boolean =>
  resourceType === 'ping' || integrationRequest(url) || commentRequest(url) || posthogScript(url, resourceType);

/**
 * The tags of the integrations served from the author's own address (a self-hosted Plausible, Umami, Rybbit or GoatCounter, a PostHog proxy): code from an
 * origin SiteOrigin Studio does not know, which the assistant changes only with the author's say, as it does the head code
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

/** The sessionStorage keys the site's integrations keep (Integration.sessionKeys), each once. */
export function integrationSessionKeys(site: Pick<SiteDoc, 'integrations'>): string[] {
  return [...new Set(usableIntegrations(site).flatMap(({ integration: i }) => i.sessionKeys ?? []))];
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

/**
 * The Google tag of a site that asks and whose Google services are for both purposes (Google Analytics and Google Ads):
 * one script, the same in what waits for each purpose, so the two answers can come together or one at a time, in either
 * order, and gtag.js still loads once. Each run adds the purposes accepted since the last one. The first denies every
 * signal by default and loads gtag.js from an ID of a purpose the visitor agreed to, never the other's; each, before it
 * configures the IDs it adds, grants every signal the visitor accepts now, as Google asks an update to
 * (https://developers.google.com/tag-platform/security/guides/consent), so with both accepted the first page view
 * already has them all, and a purpose taken back in a page that stayed (its reload cancelled) is never granted again. An
 * ID added later is a `config` on the tag already there (https://developers.google.com/tag-platform/gtagjs/reference). Its
 * commands go straight onto the queue, as gtag() pushes them, whatever the page's other code has made of gtag() since.
 *
 * An author can join the two services' tags in their Google account, and either ID then starts both: until the visitor
 * accepts Analytics, Google Analytics' own switch keeps it off
 * (https://developers.google.com/tag-platform/security/guides/privacy), and one the page's other code set stays.
 */
function purposeGoogleTag(site: Pick<SiteDoc, 'integrations'>): string {
  const tags = Object.fromEntries(
    CONSENT_PURPOSES.map((p) => {
      const own = usableIntegrations(purposeIntegrations(site, p)).filter(({ integration: i }) => i.googleTagId);
      return [
        p,
        {
          says: CONSENT_PURPOSE_ATTRS[p],
          ids: own.map(({ integration: i, settings }) => i.googleTagId!(settings)),
          signals: own.flatMap(({ integration: i }) => i.googleConsent ?? [])
        }
      ];
    })
  );
  return `<script>(() => {
	const TAGS = ${JSON.stringify(tags)};
	const mark = Symbol.for('so-google-tag'), on = (window[mark] = window[mark] || []), first = !on.length;
	const accepted = Object.keys(TAGS).filter((p) => document.documentElement.getAttribute(TAGS[p].says) === 'accept');
	const added = accepted.filter((p) => !on.includes(p));
	if (!added.length) return;
	on.push(...added);
	for (const id of TAGS.analytics.ids) {
		const off = 'ga-disable-' + id;
		if (accepted.includes('analytics')) on.off && (window[off] = on.off = false);
		else if (window[off] !== true) window[off] = on.off = true;
	}
	window.dataLayer = window.dataLayer || [];
	const send = function () { window.dataLayer.push(arguments); };
	if (first) {
		window.gtag = function gtag() { window.dataLayer.push(arguments); };
		send('consent', 'default', ${GOOGLE_CONSENT_DENIED});
	}
	send('consent', 'update', Object.fromEntries(accepted.flatMap((p) => TAGS[p].signals.map((s) => [s, 'granted']))));
	if (first) send('js', new Date());
	const ids = added.flatMap((p) => TAGS[p].ids);
	for (const id of ids) send('config', id);
	if (!first) return;
	const loader = document.createElement('script');
	loader.async = true;
	loader.src = '${GTAG_SCRIPT}?id=' + ids[0];
	document.head.append(loader);
})();</script>`;
}

/** Whether the website has the Google tag (googleTag): one of its integrations is a Google service. */
export const usesGoogleTag = (site: Pick<SiteDoc, 'integrations'>): boolean =>
  usableIntegrations(site).some(({ integration: i }) => i.googleTagId);

/** The consent signals on the Google tag each purpose answers for: analytics storage for Analytics, the rest for Marketing. */
const purposeSignals = (purpose: ConsentPurpose): GoogleConsentSignal[] =>
  GOOGLE_CONSENT_SIGNALS.filter((s) => (s === 'analytics_storage') === (purpose === 'analytics'));

/** Whether a site's Google services are for both purposes, so one Google tag hears each answer apart (purposeGoogleTag). */
const sharesGoogleTag = (site: Pick<SiteDoc, 'integrations'>): boolean =>
  CONSENT_PURPOSES.every((p) => usesGoogleTag(purposeIntegrations(site, p)));

/**
 * What one purpose's services hear when a visitor's yes to it no longer holds, before the page reloads
 * (generator/privacy-consent.ts), one script statement each: its consent signals denied on the Google tag's queue (a
 * command on it is a call's arguments, as gtag() pushes them; only a queue the tag made hears it), and each service with
 * a consent API of its own told no (Integration.consent). Every signal is denied where the Google tag is this purpose's
 * alone; where the other purpose has a Google service too, that one's signals stay as the visitor answered them. What the
 * queue already holds goes too, as gtag.js may still be loading and a visitor can cancel the reload (a page that asks
 * before it is left): a grant of these signals is turned to a denial, and a command for this purpose's IDs emptied in its
 * place (an entry gtag.js passes over), so nothing else on the queue moves. Once gtag.js has read it, neither does anything.
 */
export function consentDenials(site: Pick<SiteDoc, 'integrations'>, purpose: ConsentPurpose): string[] {
  const own = usableIntegrations(purposeIntegrations(site, purpose));
  const ids = own.flatMap(({ integration: i, settings }) => (i.googleTagId ? [i.googleTagId(settings)] : []));
  const signals = sharesGoogleTag(site) ? purposeSignals(purpose) : GOOGLE_CONSENT_SIGNALS;
  const google = ids.length
    ? [
        `const queue = window.dataLayer, ids = ${JSON.stringify(ids)};
			if (Array.isArray(queue)) {
				const denied = ${signalsDenied(signals)}, command = function () { return arguments; };
				queue.push(command('consent', 'update', denied));
				queue.forEach((c, i) => {
					if (c?.[0] === 'consent' && c[1] === 'update') queue[i] = command('consent', 'update', { ...c[2], ...denied });
					else if (ids.includes(c?.[1]) || ids.includes(String(c?.[2]?.send_to).split('/')[0])) queue[i] = {};
				});
			}`
      ]
    : [];
  return [...google, ...own.flatMap(({ integration: i, settings }) => (i.consent ? [i.consent(settings).denied] : []))];
}

/**
 * The window event the published website's layout sends after each page a visitor moves to without a reload, for the
 * integrations that ask to hear of it (Integration.pageChanges), with `{ url, title }` as its detail
 * (generator/runtime-files.ts, PAGE_CHANGES_JS).
 */
export const PAGE_CHANGE_EVENT = 'siteorigin:pageview';

/** What each usable integration that asks to hear of page changes is handed them with (Integration.pageChanges). */
function pageChangeCode(site: Pick<SiteDoc, 'integrations'>): Array<{ integration: Integration; code: string }> {
  return usableIntegrations(site).flatMap(({ integration: i, settings }) => {
    const code = i.pageChanges?.(settings);
    return code ? [{ integration: i, code }] : [];
  });
}

/** Whether one of the integrations the website runs asks to hear of each page change (Integration.pageChanges). */
export const tellsPageChanges = (site: Pick<SiteDoc, 'integrations'>): boolean => pageChangeCode(site).length > 0;

/**
 * The classic script that hands an integration each page change, once per document however often it runs: each gets
 * its own copy of the event's detail, so one cannot change what the next hears. On a site that asks for consent it
 * hands on nothing while the visitor's answer for the integration's purpose is anything but yes: it exists only once
 * they accept, and a yes taken back reloads the page, but a reload the page's own code holds up leaves it in place.
 */
function pageChangeListener(i: Integration, code: string, consent: boolean): string {
  const id = i.id;
  const held = consent
    ? `\n\t\tif (document.documentElement.getAttribute(${JSON.stringify(CONSENT_PURPOSE_ATTRS[integrationPurpose(i)])}) !== 'accept') return;`
    : '';
  return `<script>(() => {\n\tconst mark = Symbol.for(${JSON.stringify(`so-page-changes:${id}`)});\n\tif (window[mark]) return;\n\twindow[mark] = true;\n\tconst tell = ${code};\n\taddEventListener(${JSON.stringify(PAGE_CHANGE_EVENT)}, (e) => {${held}\n\t\ttell({ url: e.detail.url, title: e.detail.title });\n\t});\n})();</script>`;
}

/**
 * What the integrations add to the published website's <head>, one tag per line: first the scripts that hand page
 * changes to the integrations that ask for them, so that on a site that asks for consent they are there as soon as
 * the visitor accepts, before any service's own code has loaded; then every integration's own tags, the Google
 * services together, as one Google tag where the first of them stands. On a site that asks, a service with a consent
 * API of its own has what tells it the visitor agreed (Integration.consent) after its tags, as all of it waits for that.
 *
 * Given a `purpose`, only its integrations', as what waits for that purpose's answer holds them (publishedHeadParts in
 * generator/privacy-consent.ts); their Google tag is then the one both purposes share, where both have a Google service
 * (purposeGoogleTag).
 */
export function integrationHead(site: Pick<SiteDoc, 'integrations' | 'privacyConsent'>, purpose?: ConsentPurpose): string {
  const own = purpose ? purposeIntegrations(site, purpose) : site;
  const usable = usableIntegrations(own);
  const consent = asksConsent(site);
  const listeners = pageChangeCode(own).map(({ integration: i, code }) => pageChangeListener(i, code, consent));
  const google = [...new Set(usable.flatMap(({ integration: i, settings }) => (i.googleTagId ? [i.googleTagId(settings)] : [])))];
  const signals = usable.flatMap(({ integration: i }) => (i.googleTagId ? (i.googleConsent ?? []) : []));
  let googled = false;
  const tags = usable.flatMap(({ integration: i, settings }) => {
    const granted = consent ? i.consent?.(settings).granted : undefined;
    if (!i.googleTagId) return granted ? [i.tags(settings), granted] : [i.tags(settings)];
    if (googled) return [];
    googled = true;
    return [purpose && sharesGoogleTag(site) ? purposeGoogleTag(site) : googleTag(google, consent ? signals : null)];
  });
  return [...listeners, ...tags].join('\n');
}
