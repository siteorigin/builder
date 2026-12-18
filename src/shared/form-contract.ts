/**
 * The form contract: what the editor, the checks and the generator know about a theme's forms. It names the form
 * components, says how they connect to a service and name their answers, and holds the snippets of their Svelte
 * source that say a definition (or a project's copy of one) still does it that way. A theme's own definitions are
 * built from these, so the two cannot drift apart.
 *
 * Those snippets are theme code, copied into exported websites with the form: like the themes, they are MIT-0.
 */
import type { ComponentDefinition, SiteDoc } from '@shared/types';
import { isCalendarDate } from '@shared/dates';
import { runsOnNode } from '@shared/deploy-target';
import { publicUrl } from '@shared/public-url';
import type { EndpointFile } from '@shared/endpoints';
import { isBinding } from '@shared/types';
import { BEEHIIV } from '@shared/newsletter-providers/beehiiv';
import { BUTTONDOWN } from '@shared/newsletter-providers/buttondown';
import { KIT } from '@shared/newsletter-providers/kit';
import { MAILCHIMP } from '@shared/newsletter-providers/mailchimp';
import { MAILERLITE } from '@shared/newsletter-providers/mailerlite';

/**
 * The theme's forms: the Contact form, a page section, and the Signup form, a block. They share one source, the same
 * service settings and the same checks, so every rule about a form reads them through this.
 */
export const FORM_CONTRACTS: readonly string[] = ['contact.form', 'block.signup'];

/** Whether a contract (a component ID, or the one a copy's provenance names) is one of the theme's forms. */
export const isFormContract = (componentId: unknown): boolean => typeof componentId === 'string' && FORM_CONTRACTS.includes(componentId);

/** Whether a definition is one of the theme's forms or a project copy of one (made unique), by the contract it names. */
export const isFormDefinition = (def: Pick<ComponentDefinition, 'componentId' | 'provenance'> | undefined): boolean =>
  !!def && (isFormContract(def.componentId) || isFormContract(def.provenance?.componentId));

/** The Signup form: the one form that offers newsletter providers (NEWSLETTER_PROVIDERS) besides the form services. */
export const SIGNUP_FORM = 'block.signup';

/**
 * Whether a definition is the Signup form or a project copy of it: by its own component ID when that is one of the
 * theme's forms, else (a copy made unique) by the one its provenance names.
 */
export const isSignupForm = (def: Pick<ComponentDefinition, 'componentId' | 'provenance'> | undefined): boolean =>
  !!def && (isFormContract(def.componentId) ? def.componentId === SIGNUP_FORM : def.provenance?.componentId === SIGNUP_FORM);

/** What a form is called in a finding: the signup form, else the contact form. A copy goes by the form it came from. */
export const formNoun = (def: Pick<ComponentDefinition, 'componentId' | 'provenance'> | undefined): string =>
  isSignupForm(def) ? 'signup form' : 'contact form';

/** Hidden "honeypot" field names each service recognises as spam traps. */
export const FORM_PROVIDERS: Array<[string, string]> = [
  ['endpoint', 'Form endpoint (Formspree, Basin, Getform…)'],
  ['web3forms', 'Web3Forms'],
  ['netlify', 'Netlify Forms'],
  ['builtin', 'Built-in (the site’s own server)']
];

/**
 * How the contact form names each answer it sends: the reserved names, then the key for one field (its name, else
 * its label, else its position). Every version of the theme's form so far carries these two snippets exactly, so the
 * editor can tell a form that names its fields this way from custom code that may name them differently.
 * `formFieldKey` below is the same rule for the editor; tests/unit/form-keys.test.ts runs both on the same fields.
 */
export const RESERVED_SOURCE = `	// Names the services or the form itself use; a visible field never takes one of them.
	const RESERVED = ['_gotcha', 'botcheck', 'bot-field', 'form-name', 'access_key', 'subject', 'from_name', 'redirect', 'cf-turnstile-response'];`;
export const FIELD_NAME_SOURCE = `	function fieldName(field, i) {
		const slug = (
			String(field.name || field.label || '')
				.toLowerCase()
				.normalize('NFC')
				.match(/(?:[\\p{L}\\p{N}]\\p{M}*|_)+/gu) ?? []
		).join('-');
		const name = slug || 'field-' + (i + 1);
		return RESERVED.includes(name) ? name + '-field' : name;
	}`;
/**
 * The form refuses to send while two of its fields share a key, the list name a Netlify form gives a group of checkboxes
 * (`rooms[]`) counting as its key (`rooms`); forms from before this check send both.
 */
export const AMBIGUOUS_SOURCE = `	const ambiguous = $derived(new Set(names.map((name) => name.replace(/\\[\\]$/, ''))).size < names.length);`;
/** The form refuses to send while a single-choice question, a group of checkboxes or a dropdown offers nothing to choose. */
export const UNCHOOSABLE_SOURCE = `	const unchoosable = $derived((fields ?? []).some((field) => ['choice', 'select', 'checkboxes'].includes(field?.type) && !choicesOf(field).length));`;

/**
 * How the form reads its service settings, and when they connect it. Every version of the theme's form so far has
 * these exactly, so the inspector can tell a form that uses the settings this way from code that may not. The form
 * reads its endpoint one of two ways: as a full HTTPS address only, or, from #1879, as that or one of the site's own
 * API endpoints (`ENDPOINT_ACTION_SOURCE`).
 */
const SETTINGS_SOURCE = `	const key = $derived(String(accessKey ?? '').trim());
	const netlifyName = $derived(String(formName ?? '').trim());`;
export const SERVICE_SOURCE = `${SETTINGS_SOURCE}
	const action = $derived(provider === 'web3forms' ? 'https://api.web3forms.com/submit' : provider === 'endpoint' && isEndpoint(endpoint) ? endpoint.trim() : undefined);`;
export const PROJECT_SERVICE_SOURCE = `${SETTINGS_SOURCE}
	const action = $derived(provider === 'web3forms' ? 'https://api.web3forms.com/submit' : provider === 'endpoint' ? endpointAction(endpoint) : undefined);`;
/** The form's `endpointAction`: what it takes for an endpoint. `projectEndpointPath` below is the same rule for the editor. */
export const ENDPOINT_ACTION_SOURCE = `	function endpointAction(value) {
		const address = String(value ?? '').trim();
		if (/^\\/api(?:\\/[A-Za-z0-9._~-]+)+\\/?$/.test(address) && !address.split('/').some((part) => part === '.' || part === '..')) return resolve(address);
		try {
			const url = new URL(address);
			return url.protocol === 'https:' && !!url.hostname ? address : undefined;
		} catch {
			return undefined;
		}
	}`;
export const CONNECTED_SOURCE = `provider === 'netlify' ? !!netlifyName : provider === 'web3forms' ? !!key : !!action`;

/**
 * The site's built-in form handler (#5503): a form whose service is `builtin` sends to an endpoint the website itself
 * runs (generator/builtin-forms.ts), which checks the message and delivers it by email or to a webhook, as the host's
 * environment says. Only a site with a server has one. The theme's form takes part in it with the four snippets below:
 *
 * - BUILTIN_IMPORT: the handler's address, from the website's own runtime: "" on a site without one, so the form
 *   is not connected there;
 * - BUILTIN_SERVICE_SOURCE: the action, which is that address for the built-in service;
 * - BUILTIN_SITE_KEY_SOURCE: a built-in form takes Cloudflare Turnstile's check, which the handler verifies;
 * - BUILTIN_SPEC_SOURCE: what the form is, which it sends as its hidden `form-name` field (a name no field can
 *   take): its name, whether it shows Turnstile's check, and each field's key, label, type and whether it must be
 *   answered. The handler checks the message against it, and heads and labels what it delivers with it. A sender can
 *   say what it likes of itself, so nothing that matters is the message's to say (generator/builtin-forms.ts): once
 *   the server has Turnstile's secret key, every message needs a token, whatever it says of its form.
 *
 * The form also marks a built-in form as sending to one of the site's own endpoints (`data-project-endpoint`), so the
 * editor's preview practises its sends as it does for those; and for a visitor without JavaScript it sends the page of
 * the site to go to after sending as its hidden `redirect` field, which the handler takes them to (a page of the same
 * site alone).
 */
export const BUILTIN_FORM_ROUTE = '/api/siteorigin/forms';
/** The website's module that holds the handler's address (generator/builtin-forms.ts). */
export const BUILTIN_FORM_RUNTIME_FILE = 'builtin-form.js';
export const BUILTIN_IMPORT = `import { builtinFormAction } from '../runtime/${BUILTIN_FORM_RUNTIME_FILE}';`;
export const BUILTIN_SERVICE_SOURCE = `${SETTINGS_SOURCE}
	const action = $derived(provider === 'web3forms' ? 'https://api.web3forms.com/submit' : provider === 'endpoint' ? endpointAction(endpoint) : provider === 'builtin' ? builtinFormAction || undefined : undefined);`;
export const BUILTIN_SITE_KEY_SOURCE = `	const siteKey = $derived(connected && (provider === 'builtin' || /^https:\\/\\//i.test(action ?? '')) ? String(turnstileSiteKey ?? '').trim() : '');`;
export const BUILTIN_SPEC_SOURCE = `	function builtinFormSpec(name, fields, names, checked) {
		return JSON.stringify({ name: String(name ?? '').trim(), checked: !!checked, fields: (fields ?? []).map((field, i) => [names[i], String(field?.label ?? '').trim(), String(field?.type || 'text'), field?.type !== 'hidden' && !!field?.required]) });
	}`;

/**
 * Whether a definition's form sends to one of the site's own API endpoints when its endpoint is a path such as
 * `/api/contact` (#1879). Forms before it, and copies of them, take only a full HTTPS address.
 */
export function sendsToProjectEndpoints(def: Pick<ComponentDefinition, 'source'> | undefined): boolean {
  return (
    (!!def?.source?.includes(PROJECT_SERVICE_SOURCE) || !!def?.source?.includes(BUILTIN_SERVICE_SOURCE)) &&
    !!def.source?.includes(ENDPOINT_ACTION_SOURCE)
  );
}

/**
 * Whether a definition's form can send with the site's built-in form handler: it offers the service, and its code
 * carries every part of the handler's contract (BUILTIN_FORM_ROUTE). Forms before it, and copies of them, cannot.
 */
export function sendsToBuiltIn(def: Pick<ComponentDefinition, 'kind' | 'source' | 'properties'> | undefined): boolean {
  if (!def || def.kind !== 'code' || typeof def.source !== 'string') return false;
  const provider = def.properties.provider;
  if (provider?.type !== 'enum' || !provider.options.some((o) => o.value === 'builtin')) return false;
  return [BUILTIN_IMPORT, BUILTIN_SERVICE_SOURCE, BUILTIN_SITE_KEY_SOURCE, BUILTIN_SPEC_SOURCE].every((part) => def.source!.includes(part));
}

/**
 * An endpoint that names one of the site's own API endpoints, as the form's `endpointAction` reads one: a path under
 * /api/ of plain segments (letters, digits and `._~-`), never `.` or `..`, with no query or fragment. Trimmed, or
 * undefined for anything else, a full address included.
 */
export function projectEndpointPath(value: unknown): string | undefined {
  const address = text(value ?? '').trim();
  return /^\/api(?:\/[A-Za-z0-9._~-]+)+\/?$/.test(address) && !address.split('/').some((part) => part === '.' || part === '..')
    ? address
    : undefined;
}

/**
 * The site's own API endpoints a form can be sent to, as the inspector offers them: each route a form's endpoint can
 * name (projectEndpointPath, so not one with a parameter), whose file appears to answer a POST, once each, in order.
 */
export function formEndpointRoutes(endpoints: readonly Pick<EndpointFile, 'route' | 'methods'>[]): string[] {
  const routes = endpoints
    .filter((e) => e.methods.includes('POST') || e.methods.includes('fallback'))
    .flatMap((e) => projectEndpointPath(e.route) ?? []);
  return [...new Set(routes)].sort();
}

/** What decides whether a form connects beyond its own settings: whether its code and the site's deployment take a project endpoint. */
interface EndpointReach {
  /** The form's code sends to a project endpoint path (sendsToProjectEndpoints). */
  project: boolean;
  /** The site is built as a Node.js server, which runs its endpoints. */
  node: boolean;
  /** The form's code sends with the site's built-in form handler (sendsToBuiltIn). */
  builtin?: boolean;
  /** The static website goes to Cloudflare Pages, which runs the built-in form handler for it (#5509). */
  pages?: boolean;
}

/**
 * Whether a form service's own setting connects a form to it. Mirrors the component's own `connected`; a project
 * endpoint path connects it only when its code takes one and the site runs on a Node.js server, which answers it.
 */
function serviceConnected(props: Record<string, unknown>, reach: EndpointReach): boolean {
  const provider = String(props.provider ?? 'endpoint');
  if (provider === 'netlify') return !!String(props.formName ?? '').trim();
  if (provider === 'web3forms') return !!String(props.accessKey ?? '').trim();
  // The handler is the website's own: there while the site runs on a server, or goes to Cloudflare Pages as a static
  // website (#5509), for a form whose code sends to it.
  if (provider === 'builtin') return !!reach.builtin && (reach.node || !!reach.pages);
  if (provider !== 'endpoint') return false;
  if (reach.project && reach.node && projectEndpointPath(props.endpoint)) return true;
  return isOwnEndpoint(props.endpoint);
}

/** A full HTTPS address a form can send to: any but the example one. */
const isOwnEndpoint = (value: unknown): boolean => isHttpsEndpoint(value) && !isExampleEndpoint(value);

/** The paths at formspree.io the form has printed as an example: its setup words', and Foundation's property description's. */
const EXAMPLE_ENDPOINT_PATH = /^\/f\/(?:your-form-id|abc123)[./]?$/i;

/**
 * Whether an address is one of those examples: nobody's form, so one typed in connects nothing, and the website is
 * written without it (generator/markup.ts), so no message is sent there (#6861). Read as a browser reads it, so another
 * spelling of the same destination (its default port, a query, a fragment, a sentence's full stop) is one too.
 */
export function isExampleEndpoint(value: unknown): boolean {
  try {
    const url = new URL(String(value ?? '').trim());
    return url.protocol === 'https:' && /^(?:www\.)?formspree\.io\.?$/.test(url.host) && EXAMPLE_ENDPOINT_PATH.test(url.pathname);
  } catch {
    return false;
  }
}

/** A full HTTPS address, as the component's endpoint check takes one. */
function isHttpsEndpoint(value: unknown): boolean {
  try {
    const url = new URL(String(value ?? '').trim());
    return url.protocol === 'https:' && !!url.hostname;
  } catch {
    return false;
  }
}

/** A form service's own site, where an author signs up and makes the endpoint or key the form needs (#4052). */
export interface FormServiceLink {
  /** The service's name, as the setup words say it: those words become the link. */
  name: string;
  url: string;
}

/**
 * The one setting each form service needs, how to get it in plain words, the services those words name with a link
 * to each, and what the editor says until it is filled in. `invalid` is for text that is there but cannot work (an
 * endpoint that is not a full HTTPS address). Getform is not suggested (#4052): its forms made since it became Forminit
 * keep only answers sent under its own `fi-` names, and drop the name, email and message this form sends.
 */
export const FORM_SERVICES: Record<
  string,
  { prop: string; setup: string; links?: readonly FormServiceLink[]; missing: string; invalid?: string }
> = {
  endpoint: {
    prop: 'endpoint',
    setup:
      'A website can’t send email by itself, so a form service receives each message for you, keeps it and can email it to you. Make a free form at Formspree or Basin, then paste the address the service gives that form (its HTTPS endpoint), such as https://formspree.io/f/your-form-id.',
    links: [
      { name: 'Formspree', url: 'https://formspree.io' },
      { name: 'Basin', url: 'https://usebasin.com' }
    ],
    missing: 'Add the address your form service gives this form (its HTTPS endpoint).',
    invalid: 'Use the full HTTPS endpoint your form service gives you, starting with https://.'
  },
  web3forms: {
    prop: 'accessKey',
    setup:
      'Enter the email address messages should go to at Web3Forms, and it emails you an access key to paste here. Each message is then emailed to that address. The key is public by design: it can only send messages there.',
    links: [{ name: 'Web3Forms', url: 'https://web3forms.com' }],
    missing: 'Add your Web3Forms access key.'
  },
  netlify: {
    prop: 'formName',
    setup:
      'Works when the site is hosted on Netlify with form detection on: publishing to Netlify from SiteOrigin Studio turns it on, and for a site deployed another way, turn on form detection under Forms in the site’s Netlify settings, then deploy. Messages are listed there under this name, so give each form on the site its own.',
    missing: 'Add a form name for Netlify Forms.'
  },
  builtin: {
    prop: 'formName',
    setup:
      'Messages go to the site’s own server, or a static website’s worker on Cloudflare Pages, which emails each one to you or passes it on to a webhook, with no form service account. On the host where the site runs (for Cloudflare Pages, under Variables and Secrets in the Pages project’s settings), set SITEORIGIN_FORM_EMAIL_TO, SITEORIGIN_FORM_EMAIL_FROM and SITEORIGIN_FORM_RESEND_API_KEY to email them through Resend, or SITEORIGIN_FORM_WEBHOOK_URL to send them to a webhook. The form’s name below heads each message.',
    links: [{ name: 'Resend', url: 'https://resend.com' }],
    missing:
      'The built-in form handler runs on the site’s server, or on Cloudflare Pages: Publish to web publishes the site with a server by itself, an export as a Node.js server needs Site with server under Deployment in Site settings, and a static website exported for Cloudflare Pages runs it there. Or choose a form service.'
  }
};

/** What the editor says of an endpoint that is still the example address. */
export const EXAMPLE_ENDPOINT_PROBLEM =
  'That is the example address, not your form’s. Make a form with a service such as Formspree or Basin, then paste the address it gives you.';

/**
 * Newsletter providers (#5767): services such as Buttondown, Kit, Mailchimp, MailerLite and Beehiiv that take a
 * sign-up, not a message. Only the Signup form offers them; a contact form never does. Each is registered with what
 * the editor, the checks and the website need to know of it: its settings and how to read them, how its form sends
 * (NewsletterSubmitMode), where to and under which names, the hidden inputs it needs, and whether the page can tell
 * that it took a sign-up. The adapters themselves are listed in NEWSLETTER_PROVIDERS.
 *
 * How a provider's form sends:
 * - `fetch`: the page sends the sign-up itself and reads the provider's answer, so it can tell a sign-up taken from
 *   one refused;
 * - `native-post`: the browser posts the form to the provider's address, as any HTML form does, and the provider's
 *   own page answers: the page can't read, across sites, whether it took the sign-up;
 * - `provider-form`: the provider's own form takes the sign-up, embedded in the page or on a hosted page of the
 *   provider's: the form's own fields and sending take no part.
 */
export type NewsletterSubmitMode = 'fetch' | 'native-post' | 'provider-form';

/** One of a newsletter provider's settings: a text property of the Signup form. */
export interface NewsletterSetting {
  /** The property that holds it: its provider's ID, then a capitalised word (`mailchimpAction`), so no other form property shares it. */
  prop: string;
  /** What the inspector calls it. */
  label: string;
  /** What the editor says while it is empty. */
  missing: string;
  /** What the editor says while it is there but cannot work. */
  invalid: string;
  /** The setting as the provider takes it, from its trimmed text (a username from a pasted address, say), or undefined when it can't be one. */
  read(text: string): string | undefined;
  /**
   * The address pasted embed code holds, from its trimmed text, which is what a paste of it saves (the code itself can
   * be longer than a setting may be). Undefined for any other paste, which goes into the setting as it is.
   */
  fromEmbedCode?(text: string): string | undefined;
  /** Whether the form sends without it (a Mailchimp form ID, say). Left empty, it is read as ''. */
  optional?: boolean;
}

/** A newsletter provider's settings as read (NewsletterSetting.read), by property. */
export type NewsletterValues = Readonly<Record<string, string>>;

/**
 * A provider's own form: framed in the page (`embed`), put in the page by the provider's script (`script`), or a hosted
 * page of the provider's that the visitor goes to (`hosted`). A script runs on the published site alone, and the site
 * writes its markup itself (generator/newsletter.ts knows MailerLite's): nothing an author pastes is run.
 */
export interface NewsletterProviderForm {
  kind: 'embed' | 'script' | 'hosted';
  /** The frame's, the script's or the hosted page's address: https://, on one of the provider's hosts. */
  url: string;
  /** Whatever else the form needs to show, as read from the settings (an account and a form ID, say). */
  data?: Readonly<Record<string, string>>;
}

interface NewsletterProviderBase {
  /** The value the form's `provider` setting takes for it: lowercase letters and digits, starting with a letter. */
  id: string;
  /** Its name, as the Form service menu and the editor's words say it. */
  label: string;
  /** How to connect it, in plain words, and the sites those words name, each a link. */
  setup: string;
  links: readonly FormServiceLink[];
  /**
   * The hosts its addresses are on, each exactly (`buttondown.com`), or any subdomain of one where written so
   * (`*.list-manage.com`): an address its settings make anywhere else is refused.
   */
  hosts: readonly string[];
  settings: readonly NewsletterSetting[];
}

/** A provider the form sends a sign-up to itself: from the page (`fetch`) or as a plain HTML form (`native-post`). */
export interface PostingNewsletterProvider extends NewsletterProviderBase {
  mode: 'fetch' | 'native-post';
  /** The address the form sends to, from the settings as read, or undefined when they make none. */
  action(values: NewsletterValues): string | undefined;
  /**
   * The names it reads the visitor's email address and name under (`EMAIL`, `FNAME`). Without `name`, it takes no name.
   * `others` are more names it reads, by the key the form sends a field under (`last-name` as `LNAME`).
   */
  fields: { email: string; name?: string; others?: Readonly<Record<string, string>> };
  /** The hidden inputs it needs with every sign-up (a honeypot, `embed=1`), by name, from the settings as read. */
  hidden?(values: NewsletterValues): Readonly<Record<string, string>>;
  /**
   * Whether the page can tell that the provider took a sign-up, so the form reports `siteorigin:form-submitted`
   * (generator/form-events.ts) only for one it took. Only `fetch` can: a native post's answer is the provider's page.
   */
  confirmsDelivery: boolean;
}

/** A provider whose own form takes the sign-up (`provider-form`): the site shows it or links to it, and never learns whether it took one. */
export interface ProviderFormNewsletterProvider extends NewsletterProviderBase {
  mode: 'provider-form';
  /** The provider's form, from the settings as read, or undefined when they make none. */
  form(values: NewsletterValues): NewsletterProviderForm | undefined;
  confirmsDelivery: false;
}

export type NewsletterProvider = PostingNewsletterProvider | ProviderFormNewsletterProvider;

/** A set of newsletter providers, each checked once (newsletterRegistry). */
export interface NewsletterRegistry {
  readonly providers: readonly NewsletterProvider[];
  /** Every provider's settings' properties, in order. */
  readonly props: readonly string[];
  /** The provider with this ID, or undefined (for a form service's ID too). */
  get(id: unknown): NewsletterProvider | undefined;
}

/** The forms' own properties, which no newsletter setting may take: its provider's ID in front keeps it from most. */
export const FORM_OWN_PROPS: ReadonlySet<string> = new Set([
  'provider',
  'endpoint',
  'accessKey',
  'formName',
  'turnstileSiteKey',
  'fields',
  'eyebrow',
  'heading',
  'headingLevel',
  'lead',
  'submitLabel',
  'successMessage',
  'errorMessage',
  'privacyNotice',
  'redirect'
]);

/**
 * The newsletter providers given, checked: a provider no form could offer, or whose settings could be mistaken for
 * another's, is a mistake in the app, so it throws. Each has an ID of its own (no form service's either), setup
 * words, the hosts its addresses are on, https:// links and at least one setting, each named for it; and only one
 * the page sends to itself (`fetch`) can confirm that it took a sign-up.
 */
export function newsletterRegistry(providers: readonly NewsletterProvider[]): NewsletterRegistry {
  const byId = new Map<string, NewsletterProvider>();
  const props: string[] = [];
  for (const p of providers) {
    const wrong = (why: string) => new Error(`Newsletter provider “${p.id}”: ${why}.`);
    if (!/^[a-z][a-z0-9]*$/.test(p.id)) throw wrong('its ID must be lowercase letters and digits, starting with a letter');
    if (Object.hasOwn(FORM_SERVICES, p.id) || byId.has(p.id)) throw wrong('another service has the same ID');
    if (!['fetch', 'native-post', 'provider-form'].includes(p.mode)) throw wrong(`it sends in a way the forms don’t know (${p.mode})`);
    if (!p.label.trim() || !p.setup.trim()) throw wrong('it needs a label and setup words');
    if (!p.hosts.length || p.hosts.some((h) => !/^(?:\*\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(h)))
      throw wrong('its hosts must be host names, or *. and a host name for its subdomains');
    for (const link of p.links) if (!isHttpsEndpoint(link.url)) throw wrong(`its link to ${link.name} must be an https:// address`);
    if (!p.settings.length) throw wrong('it needs a setting');
    for (const s of p.settings) {
      if (!new RegExp(`^${p.id}[A-Z][A-Za-z0-9]*$`).test(s.prop))
        throw wrong(`its setting “${s.prop}” must be named for it, such as ${p.id}Address`);
      if (FORM_OWN_PROPS.has(s.prop) || props.includes(s.prop)) throw wrong(`another setting is already named “${s.prop}”`);
      if (!s.label.trim() || !s.missing.trim() || !s.invalid.trim())
        throw wrong(`its setting “${s.prop}” needs a label and words for when it is missing or can’t work`);
      props.push(s.prop);
    }
    if (p.confirmsDelivery && p.mode !== 'fetch') throw wrong('only a provider the page sends to itself (fetch) can confirm a sign-up');
    if (p.mode !== 'provider-form' && (!p.fields.email.trim() || p.fields.name?.trim() === ''))
      throw wrong('it needs the names it reads the email address and name under');
    byId.set(p.id, p);
  }
  // Fixed once checked: a setting renamed later would be read by the form but protected under its old name.
  for (const p of providers) {
    for (const part of [
      p.hosts,
      p.links,
      p.settings,
      ...p.links,
      ...p.settings,
      ...(p.mode === 'provider-form' ? [] : [p.fields, p.fields.others ?? {}])
    ])
      Object.freeze(part);
    Object.freeze(p);
  }
  return Object.freeze({
    providers: Object.freeze([...providers]),
    props: Object.freeze(props),
    get: (id: unknown) => (typeof id === 'string' ? byId.get(id) : undefined)
  });
}

/**
 * The newsletter providers the app ships (#5741). Each adapter is listed here, and from here every form's settings,
 * checks and protections take it in: the Signup form offers it (formProviders), the editor checks its settings
 * (formConnectionProblem), and no live-session guest or collection entry may change where it sends
 * (FORM_DESTINATIONS, engine/form-destinations.ts).
 */
export const NEWSLETTER_PROVIDERS: NewsletterRegistry = newsletterRegistry([BUTTONDOWN, KIT, MAILCHIMP, MAILERLITE, BEEHIIV]);

/**
 * The website's newsletter runtime (#5775, generator/newsletter.ts): a module of plain data that a Signup form looks its
 * provider's destination up in (where it sends, the names it posts the visitor's email address and name under, its hidden
 * inputs, and whether the page may report a sign-up), and a component that shows a provider's own form, embedded or as
 * a link to its page. No adapter's code reaches the website: the editor reads each placed form's settings as it
 * generates the site, and writes what they make.
 */
export const NEWSLETTER_RUNTIME_FILE = 'newsletter.js';
export const NEWSLETTER_FORM_FILE = 'NewsletterForm.svelte';
/**
 * How a form imports them. A Signup form offers a newsletter provider only while its code imports the runtime, and one
 * whose own form takes the sign-up (`provider-form`) only while it imports the component too: an older form, or a copy
 * of one, has nowhere to send a sign-up.
 */
export const NEWSLETTER_IMPORT = `import { newsletterDestination, newsletterNames, newsletterPost, newsletterPreviewNote, newsletterReports } from '../runtime/${NEWSLETTER_RUNTIME_FILE}';`;
export const NEWSLETTER_FORM_IMPORT = `import SoNewsletterForm from '../runtime/${NEWSLETTER_FORM_FILE}';`;

/**
 * The services a theme's form lists in its Form service menu, as [value, label], for the form whose contract is
 * `contract`: every form service, and for the Signup form every newsletter provider too. A contact form sends a
 * message, not a sign-up, so it never lists a newsletter provider.
 */
export function formProviders(contract: string, registry: NewsletterRegistry = NEWSLETTER_PROVIDERS): Array<[string, string]> {
  return contract === SIGNUP_FORM
    ? [...FORM_PROVIDERS, ...registry.providers.map((p): [string, string] => [p.id, p.label])]
    : [...FORM_PROVIDERS];
}

/**
 * The newsletter providers a definition offers: the Signup form, or a copy of it, whose Form service menu lists the
 * provider, which has each of the provider's settings as a text property, and whose code imports the newsletter
 * runtime (NEWSLETTER_IMPORT), and its component too for a provider whose own form takes the sign-up. A contact form
 * offers none, whatever its menu lists.
 */
export function newsletterProvidersOf(
  def: ComponentDefinition | undefined,
  registry: NewsletterRegistry = NEWSLETTER_PROVIDERS
): NewsletterProvider[] {
  if (!def || def.kind !== 'code' || !isSignupForm(def) || typeof def.source !== 'string') return [];
  const menu = def.properties.provider;
  if (menu?.type !== 'enum' || !def.source.includes(NEWSLETTER_IMPORT)) return [];
  const shows = def.source.includes(NEWSLETTER_FORM_IMPORT);
  return registry.providers.filter(
    (p) =>
      (p.mode !== 'provider-form' || shows) &&
      menu.options.some((o) => o.value === p.id) &&
      p.settings.every((s) => Object.hasOwn(def.properties, s.prop) && def.properties[s.prop].type === 'string')
  );
}

/** What the editor says of a newsletter provider a form can't send with. */
export const NEWSLETTER_WORDS = {
  /** Chosen on a contact form (a copy whose menu was written by hand): it takes sign-ups, not messages. */
  contact: (label: string) =>
    `${label} takes newsletter sign-ups, not messages, so a contact form can’t send with it. Choose a form service.`,
  /** Chosen on a Signup form whose menu or settings don't take it (a copy of an older form, say). */
  unsupported: (label: string) => `This form can’t send with ${label}. Choose another service.`,
  /** Settings that each read well but together make no address of the provider's. */
  unresolved: (label: string) => `These settings don’t make an address ${label} takes sign-ups at. Copy them again from ${label}.`,
  /** A form that sends its own fields to the provider, with none for the visitor's email address. */
  email: (label: string) => `${label} signs visitors up by their email address, and this form has no Email field. Add one.`,
  /** A field of the form sent under a name the provider reads as something else: its email address, its name or a hidden input. */
  clash: (label: string, name: string) =>
    `${label} reads “${name}” as one of its own fields, and another field of this form is sent under it too. Give that field another name.`
};

/** Why a form can't send with the site's built-in form handler, where it has the service chosen. */
export const BUILTIN_FORM_WORDS = {
  /** The form's code doesn't take part in the handler's contract: a copy of an older form, say. */
  unsupported: 'This form’s code can’t send with the built-in form handler. Choose a form service.',
  /** The handler takes no files: a message travels in the email or webhook body. */
  files:
    'The built-in form handler doesn’t take files, and this form asks for one. Remove the File upload field, or choose a form service that takes files.'
};

/**
 * The endpoint service's words for a form whose code also sends to one of the site's own API endpoints, on a site
 * set to Full site, which runs them (#1879).
 */
export const PROJECT_ENDPOINT_WORDS = {
  setup:
    'Paste the HTTPS endpoint a form service such as Formspree or Basin gives you, or enter one of the site’s own API endpoints, such as /api/contact. Its POST handler reads the answers with request.formData().',
  missing: 'Add the HTTPS endpoint your form service gives you, or one of the site’s own API endpoints, such as /api/contact.',
  invalid:
    'Use the full HTTPS endpoint your form service gives you, starting with https://, or one of the site’s own API endpoints, starting with /api/.'
};
/** Why a form sending to one of the site's own API endpoints cannot send: the site is not built to run them. */
export const PROJECT_ENDPOINT_STATIC =
  'Only a site with a server runs the site’s own API endpoints, such as /api/contact: Publish to web publishes the site with one by itself, and an export as a Node.js server needs Site with server under Deployment in Site settings. Or use the HTTPS endpoint your form service gives you.';

/**
 * The site a form is placed in, as far as its sending goes: how the site is deployed, and its Public URL. `pagesForms`
 * says a static website goes to Cloudflare Pages, which runs its built-in form handler (#5509): never kept with the
 * site, only said by what knows where it goes (a publish, an export for Pages).
 */
export type FormSite = Pick<SiteDoc, 'deployTarget' | 'baseUrl'> & { pagesForms?: boolean };

const reachOf = (def: ComponentDefinition, site: FormSite): EndpointReach => ({
  project: sendsToProjectEndpoints(def),
  node: runsOnNode(site),
  builtin: sendsToBuiltIn(def),
  pages: !runsOnNode(site) && site.pagesForms === true
});

/** A service's words for this form on this site: the endpoint's mention the site's own API endpoints where they work. */
function serviceWords(provider: string, reach: EndpointReach): (typeof FORM_SERVICES)[string] {
  const service = FORM_SERVICES[provider];
  return provider === 'endpoint' && reach.project && reach.node ? { ...service, ...PROJECT_ENDPOINT_WORDS } : service;
}

const SERVICE_SETTINGS = Object.values(FORM_SERVICES).map((s) => s.prop);
/**
 * The settings that send a form's messages to someone's own account: an HTTPS endpoint, a Web3Forms key (whose owner
 * gets the mail), and every newsletter provider's settings (`registry`), which name someone's list. A Netlify form's
 * name sends to whichever site it is published on, so it is not among them.
 */
export const formDestinations = (registry: NewsletterRegistry = NEWSLETTER_PROVIDERS): readonly string[] => [
  'endpoint',
  'accessKey',
  ...registry.props
];
/** formDestinations for the newsletter providers the app ships. */
export const FORM_DESTINATIONS: readonly string[] = formDestinations();

/**
 * Whether a definition reads its form service settings the way the theme's contact form does: any version of it, or
 * a project copy of it whose code still does. Code that reads them some other way keeps the ordinary inspector.
 */
export function readsFormServices(def: ComponentDefinition | undefined): def is ComponentDefinition {
  if (!def || def.kind !== 'code' || def.properties.provider?.type !== 'enum') return false;
  // A copy made unique takes a project component ID; its provenance still names the form it came from.
  if (!isFormContract(def.componentId) && !isFormContract(def.provenance?.componentId)) return false;
  if (SERVICE_SETTINGS.some((p) => def.properties[p]?.type !== 'string')) return false;
  return (
    (!!def.source?.includes(SERVICE_SOURCE) ||
      !!def.source?.includes(PROJECT_SERVICE_SOURCE) ||
      !!def.source?.includes(BUILTIN_SERVICE_SOURCE)) &&
    def.source.includes(CONNECTED_SOURCE)
  );
}

/**
 * Whether a definition is the theme's contact form, or a copy of it, going by the code it runs rather than the name it
 * gives itself: whatever a package calls it, form code that reads the service settings sends visitors' messages.
 */
export const sendsFormMessages = (def: ComponentDefinition | undefined): boolean =>
  !!def && def.kind === 'code' && readsFormServices({ ...def, componentId: 'contact.form' });

/**
 * The value a placed form is exported with: its own, else the schema default (a stored null included). A value the
 * schema does not declare is not exported at all.
 */
function exported(def: ComponentDefinition, props: Record<string, unknown>, key: string): unknown {
  const schema = Object.hasOwn(def.properties, key) ? def.properties[key] : undefined;
  return schema ? (props[key] ?? schema.default) : undefined;
}

/**
 * What a placed Signup form sends with its newsletter provider (newsletterSubmission). A form the site sends itself
 * (`fetch`, `native-post`) goes to `action`, with the visitor's email address, and their name where the provider
 * takes one, under the provider's names, and the hidden inputs it needs. A provider's own form (`provider-form`) is
 * shown or linked to instead. `confirmsDelivery` says whether the page can tell the provider took the sign-up.
 */
export type NewsletterSubmission =
  | {
      provider: string;
      mode: 'fetch' | 'native-post';
      action: string;
      /** The form's fields the provider reads: the key the form sends each under (formFieldKey), and the name the provider takes it as. */
      fields: { email: { key: string; as: string }; name?: { key: string; as: string } };
      hidden: Readonly<Record<string, string>>;
      confirmsDelivery: boolean;
    }
  | { provider: string; mode: 'provider-form'; form: NewsletterProviderForm; confirmsDelivery: false };

/**
 * Where a placed Signup form's newsletter provider takes its sign-ups, from its settings alone (newsletterDestination):
 * what the website's newsletter runtime holds for it (NEWSLETTER_RUNTIME_FILE), as plain data. A form the site sends
 * itself (`fetch`, `native-post`) goes to `action`, with the visitor's email address and name under the provider's
 * `names` and its `hidden` inputs; a provider's own form (`provider-form`) is shown or linked to instead.
 */
export type NewsletterDestination =
  | {
      provider: string;
      label: string;
      mode: 'fetch' | 'native-post';
      action: string;
      names: { email: string; name?: string; others?: Readonly<Record<string, string>> };
      hidden: Readonly<Record<string, string>>;
      confirmsDelivery: boolean;
    }
  | { provider: string; label: string; mode: 'provider-form'; form: NewsletterProviderForm; confirmsDelivery: false };

/**
 * A placed form's newsletter provider, as far as its settings go: connected, with what it sends; unable to send, with
 * why and the setting to fix (`prop`, absent where the provider itself is the trouble); or not known here, for a
 * setting bound from outside (known only where the form is placed) or a field list that can't be read (which the
 * form's own notice reports).
 */
type NewsletterResolution =
  { status: 'connected'; submission: NewsletterSubmission } | { status: 'invalid'; prop?: string; message: string } | { status: 'unknown' };

/** The same, from the provider's settings alone: its destination and the text of each setting, as the form holds them. */
type DestinationResolution =
  | { status: 'connected'; destination: NewsletterDestination; texts: string[] }
  | { status: 'invalid'; prop?: string; message: string }
  | { status: 'unknown' };

/**
 * An address on one of a provider's hosts (NewsletterProviderBase.hosts), written out in full as the browser reads it,
 * or undefined: one that is not https://, carries a name or password, or is anywhere else. Written out, it can't be read
 * against the site's own address on the page (`https:host/path` is a path of the site there).
 */
function onHosts(address: string, hosts: readonly string[]): string | undefined {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return undefined;
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.hostname.split('.').some((label) => !label)) return undefined;
  const on = hosts.some((h) => (h.startsWith('*.') ? url.hostname.endsWith(h.slice(1)) : url.hostname === h));
  return on ? url.href : undefined;
}

/** Where a placed form (`props`, its own values) sends with the newsletter provider it has chosen, `provider`, by its settings alone. */
function resolveDestination(
  def: ComponentDefinition,
  props: Record<string, unknown>,
  provider: NewsletterProvider,
  registry: NewsletterRegistry
): DestinationResolution {
  if (!isSignupForm(def)) return { status: 'invalid', message: NEWSLETTER_WORDS.contact(provider.label) };
  if (!newsletterProvidersOf(def, registry).includes(provider))
    return { status: 'invalid', message: NEWSLETTER_WORDS.unsupported(provider.label) };
  const values: Record<string, string> = {};
  const texts: string[] = [];
  let bound = false;
  for (const s of provider.settings) {
    const value = exported(def, props, s.prop);
    if (isBinding(value)) {
      bound = true;
      continue;
    }
    if (value !== undefined && value !== null && typeof value !== 'string') return { status: 'invalid', prop: s.prop, message: s.invalid };
    const typed = (value ?? '').trim();
    const read = typed ? s.read(typed) : s.optional ? '' : undefined;
    if (read === undefined) return { status: 'invalid', prop: s.prop, message: typed ? s.invalid : s.missing };
    values[s.prop] = read;
    texts.push(typed);
  }
  if (bound) return { status: 'unknown' };
  const unresolved = { status: 'invalid', prop: provider.settings[0].prop, message: NEWSLETTER_WORDS.unresolved(provider.label) } as const;
  const { id, label } = provider;
  if (provider.mode === 'provider-form') {
    const form = provider.form(values);
    const url = form && onHosts(form.url, provider.hosts);
    if (!form || !url) return unresolved;
    // Plain data, as the website holds it: the embed's own data only where it has some.
    const shown: NewsletterProviderForm = { kind: form.kind, url, ...(form.data ? { data: { ...form.data } } : {}) };
    return {
      status: 'connected',
      texts,
      destination: { provider: id, label, mode: 'provider-form', form: shown, confirmsDelivery: false }
    };
  }
  const made = provider.action(values);
  const action = made && onHosts(made, provider.hosts);
  if (!action) return unresolved;
  return {
    status: 'connected',
    texts,
    destination: {
      provider: id,
      label,
      mode: provider.mode,
      action,
      names: {
        email: provider.fields.email,
        ...(provider.fields.name ? { name: provider.fields.name } : {}),
        ...(provider.fields.others ? { others: { ...provider.fields.others } } : {})
      },
      hidden: { ...provider.hidden?.(values) },
      confirmsDelivery: provider.mode === 'fetch' && provider.confirmsDelivery
    }
  };
}

/**
 * The fields of a form that sends to a newsletter provider itself that the provider reads (the first Email field, as its
 * email address; the field sent as `name`, where it takes a name; and those whose key is one of its `others`), by their
 * position: the runtime's `newsletterNames`, exactly. Each other field keeps its own key; one whose key is a name the provider reads as something else is a clash.
 */
export function newsletterFieldNames(
  names: { email: string; name?: string; others?: Readonly<Record<string, string>> },
  hidden: Readonly<Record<string, string>>,
  fields: readonly FormField[]
): { email?: number; name?: number; sent: string[]; clash?: string } {
  const keys = fields.map((f, i) => formFieldKey(f ?? {}, i));
  const email = fields.findIndex((f) => f?.type === 'email');
  const name = names.name ? keys.findIndex((key, i) => key === 'name' && i !== email) : -1;
  const others = names.others ?? {};
  const sent = keys.map((key, i) =>
    i === email ? names.email : i === name ? names.name! : Object.hasOwn(others, key) ? others[key] : key
  );
  // Each name the provider reads as one of its own, once: a field of the form's own sent under one of them too is a clash.
  const own = [names.email, ...(name >= 0 ? [names.name!] : []), ...Object.values(others), ...Object.keys(hidden)];
  const clash = own.find((n) => sent.filter((s) => s === n).length + (Object.hasOwn(hidden, n) ? 1 : 0) > 1);
  return { ...(email >= 0 ? { email } : {}), ...(name >= 0 ? { name } : {}), sent, ...(clash !== undefined ? { clash } : {}) };
}

/** How a placed form (`props`, its own values) sends with the newsletter provider it has chosen, `provider`. */
function resolveNewsletter(
  def: ComponentDefinition,
  props: Record<string, unknown>,
  provider: NewsletterProvider,
  registry: NewsletterRegistry
): NewsletterResolution {
  const resolved = resolveDestination(def, props, provider, registry);
  if (resolved.status !== 'connected') return resolved;
  const { destination } = resolved;
  if (destination.mode === 'provider-form')
    return {
      status: 'connected',
      submission: { provider: destination.provider, mode: destination.mode, form: destination.form, confirmsDelivery: false }
    };
  // The form's own fields go to the provider: its email address field (the first), and its name field where it takes one.
  const list = exported(def, props, 'fields');
  if (isBinding(list)) return { status: 'unknown' };
  let fields: FormField[];
  try {
    fields = formFieldsAsSent(def, list);
  } catch {
    return { status: 'unknown' };
  }
  const mapped = newsletterFieldNames(destination.names, destination.hidden, fields);
  if (mapped.email === undefined) return { status: 'invalid', prop: 'fields', message: NEWSLETTER_WORDS.email(provider.label) };
  if (mapped.clash !== undefined)
    return { status: 'invalid', prop: 'fields', message: NEWSLETTER_WORDS.clash(provider.label, mapped.clash) };
  const key = (i: number) => formFieldKey(fields[i] ?? {}, i);
  return {
    status: 'connected',
    submission: {
      provider: destination.provider,
      mode: destination.mode,
      action: destination.action,
      fields: {
        email: { key: key(mapped.email), as: destination.names.email },
        ...(mapped.name !== undefined ? { name: { key: key(mapped.name), as: destination.names.name! } } : {})
      },
      hidden: destination.hidden,
      confirmsDelivery: destination.confirmsDelivery
    }
  };
}

/**
 * Where a placed Signup form's newsletter provider takes its sign-ups, from its settings alone, with the text of each
 * setting as the form holds it (trimmed, in the provider's order), which the website's newsletter runtime looks it up
 * by. Undefined for a form that sends with a form service, or whose settings make no destination yet or are bound from
 * outside. `props` are the instance's own values.
 */
export function newsletterDestination(
  def: ComponentDefinition,
  props: Record<string, unknown>,
  registry: NewsletterRegistry = NEWSLETTER_PROVIDERS
): { destination: NewsletterDestination; texts: string[] } | undefined {
  const provider = registry.get(exported(def, props, 'provider'));
  const resolved = provider && resolveDestination(def, props, provider, registry);
  return resolved?.status === 'connected' ? { destination: resolved.destination, texts: resolved.texts } : undefined;
}

/** What a paste into a newsletter provider's setting saves in its place, where it is the provider's embed code. */
export const newsletterPasted = (
  provider: string,
  prop: string,
  text: string,
  registry: NewsletterRegistry = NEWSLETTER_PROVIDERS
): string | undefined =>
  registry
    .get(provider)
    ?.settings.find((s) => s.prop === prop)
    ?.fromEmbedCode?.(text.trim());

/** Whether a placed form's newsletter settings are bound from outside, so only where it renders says where it sends. */
export function newsletterBound(
  def: ComponentDefinition,
  props: Record<string, unknown>,
  registry: NewsletterRegistry = NEWSLETTER_PROVIDERS
): boolean {
  const provider = exported(def, props, 'provider');
  if (isBinding(provider)) return newsletterProvidersOf(def, registry).length > 0;
  const chosen = registry.get(provider);
  return !!chosen && chosen.settings.some((s) => isBinding(exported(def, props, s.prop)));
}

/**
 * What a placed Signup form sends with its newsletter provider: where, under which names and with which hidden inputs,
 * or the provider's own form; and whether the page can tell that it took the sign-up. Undefined for a form that sends
 * with a form service, or can't send with its provider yet. `props` are the instance's own values.
 */
export function newsletterSubmission(
  def: ComponentDefinition,
  props: Record<string, unknown>,
  registry: NewsletterRegistry = NEWSLETTER_PROVIDERS
): NewsletterSubmission | undefined {
  const provider = registry.get(exported(def, props, 'provider'));
  const resolved = provider && resolveNewsletter(def, props, provider, registry);
  return resolved?.status === 'connected' ? resolved.submission : undefined;
}

/**
 * Whether a placed form is connected to the service it has chosen, as the component's own `connected` reads it: a
 * form service's setting, or every setting of a newsletter provider the form offers (a Signup form's), read and
 * making one of the provider's addresses. A setting bound from outside is not known to connect it. `props` are the
 * instance's own values; `site` is the site it is in.
 */
export function formConnected(
  def: ComponentDefinition,
  props: Record<string, unknown>,
  site: FormSite,
  registry: NewsletterRegistry = NEWSLETTER_PROVIDERS
): boolean {
  const provider = exported(def, props, 'provider');
  const newsletter = registry.get(provider);
  if (newsletter) return resolveNewsletter(def, props, newsletter, registry).status === 'connected';
  if (typeof provider !== 'string' || !Object.hasOwn(FORM_SERVICES, provider)) return false;
  const prop = FORM_SERVICES[provider].prop;
  const value = exported(def, props, prop);
  // The built-in handler connects by where the site runs, never by its form's name.
  return (provider === 'builtin' || !isBinding(value)) && serviceConnected({ provider, [prop]: value }, reachOf(def, site));
}

/**
 * Why a contact or signup form cannot send, in the words of its selected service's setting (or the newsletter
 * provider's setting to fix), or of the service itself when it is one the form does not know or can't send with.
 * Undefined once it can send, or when the service or its setting is bound from outside and only known where the form
 * is placed. `props` are the instance's own values; `site` is the site it is in.
 */
export function formConnectionProblem(
  def: ComponentDefinition,
  props: Record<string, unknown>,
  site: FormSite,
  registry: NewsletterRegistry = NEWSLETTER_PROVIDERS
): string | undefined {
  const provider = exported(def, props, 'provider');
  if (isBinding(provider)) return undefined;
  const newsletter = registry.get(provider);
  if (newsletter) {
    const resolved = resolveNewsletter(def, props, newsletter, registry);
    return resolved.status === 'invalid' ? resolved.message : undefined;
  }
  if (typeof provider !== 'string' || !Object.hasOwn(FORM_SERVICES, provider)) return 'Choose a form service and add the setting it needs.';
  const reach = reachOf(def, site);
  if (provider === 'builtin') return builtinProblem(def, props, reach);
  const service = serviceWords(provider, reach);
  const value = exported(def, props, service.prop);
  if (isBinding(value)) return undefined;
  if (serviceConnected({ provider, [service.prop]: value }, reach)) return undefined;
  // One of the site's own API endpoints, which a static website has nothing to run.
  if (provider === 'endpoint' && reach.project && projectEndpointPath(value)) return PROJECT_ENDPOINT_STATIC;
  if (provider === 'endpoint' && isExampleEndpoint(value)) return EXAMPLE_ENDPOINT_PROBLEM;
  return service.invalid && text(value ?? '').trim() ? service.invalid : service.missing;
}

/** Why a form with the built-in service chosen can't send with it, or undefined once it can. */
function builtinProblem(def: ComponentDefinition, props: Record<string, unknown>, reach: EndpointReach): string | undefined {
  if (!reach.builtin) return BUILTIN_FORM_WORDS.unsupported;
  if (!reach.node && !reach.pages) return FORM_SERVICES.builtin.missing;
  return asksForFile(def, props) ? BUILTIN_FORM_WORDS.files : undefined;
}

/** Whether a placed form asks for a file, by its fields as it sends them. Fields bound from outside or unreadable ask for none known. */
function asksForFile(def: ComponentDefinition, props: Record<string, unknown>): boolean {
  const fields = exported(def, props, 'fields');
  try {
    return !isBinding(fields) && formFieldsAsSent(def, fields).some((field) => field.type === 'file');
  } catch {
    // A field list written by hand that cannot be read: the form's own notice says what is wrong.
    return false;
  }
}

/**
 * Why a placed contact or signup form cannot send yet, in a few words, as its own `ready` reads it: not connected to a
 * form service, two fields sent under one name, or a question with no choices. Undefined once it can send, or when
 * what decides it is bound from outside and only known where the form is placed. `props` are the instance's own values.
 */
export function formUnsendable(
  def: ComponentDefinition,
  props: Record<string, unknown>,
  site: FormSite,
  registry: NewsletterRegistry = NEWSLETTER_PROVIDERS
): string | undefined {
  try {
    const problem = readsFormServices(def) ? formConnectionProblem(def, props, site, registry) : undefined;
    if (problem === BUILTIN_FORM_WORDS.files) return 'it asks for a file, which the built-in form handler doesn’t take';
    if (problem) return 'it is not connected to a form service yet';
    // A newsletter provider's own form takes the sign-up with its own fields: the form's are never sent.
    const provider = exported(def, props, 'provider');
    if (newsletterProvidersOf(def, registry).some((p) => p.id === provider && p.mode === 'provider-form')) return undefined;
    if (turnstileProblem(def, props)) return 'its Cloudflare Turnstile site key is not one';
    if (def.properties.fields?.type !== 'list' || isBinding(props.fields)) return undefined;
    const fields = formFieldsAsSent(def, props.fields);
    if (formKeyClashes(fields).length) return 'two of its fields are sent under the same name';
    if (formRefusesUnchoosable(def) && formUnchoosable(fields).length) return 'a question has no choices to pick';
  } catch {
    // A setting written by hand that cannot be read: the form's own notice says what is wrong.
  }
  return undefined;
}

/**
 * The Netlify form name a placed contact form submits under, trimmed as the component trims it, or undefined when it
 * does not send to Netlify Forms (or has no name yet). `props` are the placement's effective values.
 */
export function netlifyFormName(def: ComponentDefinition, props: Record<string, unknown>): string | undefined {
  // The theme's contact form or a copy of it, whatever its code now looks like: its settings are what it is sent with.
  if (def.kind !== 'code' || (!isFormContract(def.componentId) && !isFormContract(def.provenance?.componentId))) return undefined;
  if (def.properties.provider?.type !== 'enum' || def.properties.formName?.type !== 'string') return undefined;
  if (exported(def, props, 'provider') !== 'netlify') return undefined;
  const name = exported(def, props, 'formName');
  return typeof name === 'string' && name.trim() ? name.trim() : undefined;
}

/** The form's setting that turns Cloudflare Turnstile on: the widget's public site key, the only part of it a project holds. */
export const TURNSTILE_PROP = 'turnstileSiteKey';

/**
 * Whether a definition's form can ask for Cloudflare Turnstile's check: it has the setting, and its code shows the
 * site's own Turnstile helper (generator/turnstile.ts), as the theme's forms do.
 */
export const asksTurnstile = (def: ComponentDefinition | undefined): boolean =>
  !!def && def.kind === 'code' && def.properties[TURNSTILE_PROP]?.type === 'string' && !!def.source?.includes('/runtime/Turnstile.svelte');

/**
 * Whether a form with these values can have Turnstile's check, as its own `siteKey` reads them: one that sends to a form
 * service's HTTPS endpoint or to Web3Forms. Netlify Forms and the site's own API endpoints (/api/…) check no token.
 * A value bound from outside may be either.
 */
function takesTurnstile(def: ComponentDefinition, props: Record<string, unknown>): boolean {
  const provider = exported(def, props, 'provider');
  if (isBinding(provider) || provider === 'web3forms') return true;
  // The site's built-in form handler verifies the token itself.
  if (provider === 'builtin') return sendsToBuiltIn(def);
  return provider === 'endpoint' && !projectEndpointPath(exported(def, props, 'endpoint'));
}

/**
 * Whether a placed form shows Turnstile's check on the website: it has a site key, and is connected to a service that
 * takes one. `props` are the placement's effective values; one still bound from outside counts as set.
 */
export function turnstileOn(def: ComponentDefinition, props: Record<string, unknown>): boolean {
  if (!asksTurnstile(def)) return false;
  const set = (key: string, usable: (v: unknown) => boolean) => {
    const value = exported(def, props, key);
    return isBinding(value) || usable(value);
  };
  if (!set(TURNSTILE_PROP, (v) => !!text(v ?? '').trim()) || !takesTurnstile(def, props)) return false;
  const provider = exported(def, props, 'provider');
  return (
    isBinding(provider) ||
    provider === 'builtin' ||
    (provider === 'web3forms' ? set('accessKey', (v) => !!text(v ?? '').trim()) : set('endpoint', isOwnEndpoint))
  );
}

/**
 * What is wrong with a Turnstile site key, or undefined. A site key is at most 32 letters, digits, `-` and `_`; the
 * secret key beside it in Cloudflare's dashboard is longer, so one pasted here by mistake is caught.
 */
export function turnstileKeyProblem(value: unknown): string | undefined {
  const key = text(value ?? '').trim();
  if (!key || /^[\w-]{1,32}$/.test(key)) return undefined;
  return /^[\w-]{33,}$/.test(key)
    ? 'This is too long for a site key. If it is the secret key, take it out: it belongs only in the form service’s settings.'
    : 'This is not a Turnstile site key. Copy the one Cloudflare shows for the widget, such as 0x4AAAAAAA….';
}

/**
 * What a definition's Turnstile site key property says in place of its length limit for `value`, or undefined: text over
 * the limit there is most likely the secret key, pasted by mistake, which shortening would only half publish (#3683).
 * A key that is too long only for the spaces around it is told to lose those, never to be cut short.
 */
export function siteKeyTooLong(def: ComponentDefinition | undefined, prop: string, value: unknown): string | undefined {
  if (prop !== TURNSTILE_PROP || typeof value !== 'string' || !asksTurnstile(def)) return undefined;
  const limit = (def!.properties[prop] as { maxLength?: number }).maxLength;
  if (limit === undefined || value.length <= limit) return undefined;
  return turnstileKeyProblem(value) ?? 'Take out the spaces around the site key: the key itself is all that is needed.';
}

/** Where a form service takes Turnstile's secret key, by the endpoint's host. */
const TURNSTILE_SECRET: Array<[RegExp, string]> = [
  [
    /(?:^|\.)formspree\.io$/,
    'At Formspree, open the form’s CAPTCHA section, choose Cloudflare Turnstile under Adjust settings, then paste the secret key.'
  ],
  [
    /(?:^|\.)usebasin\.com$/,
    'At Basin, open the form’s Settings, then Spam: paste the site key and the secret key, and turn on Require valid a Turnstile response.'
  ],
  [/(?:^|\.)(?:forminit|getform)\.(?:com|io)$/, 'The secret key goes in the form’s settings at Forminit (formerly Getform), under CAPTCHA.']
];

/** What the inspector says under the site key: what it is for, and where its secret key goes for this form's service. */
function turnstileSetup(provider: string, endpoint: unknown): string {
  const start =
    'Optional: visitors pass Cloudflare Turnstile’s check before this form sends. Paste the widget’s site key from the Cloudflare dashboard. ';
  if (provider === 'web3forms') return `${start}The secret key goes in the form’s settings at Web3Forms, which needs a paid plan for it.`;
  if (provider === 'builtin')
    return `${start}The secret key goes on the host where the site runs, as SITEORIGIN_TURNSTILE_SECRET_KEY, never here. Once it is set, the site’s server takes only messages that pass the check, so give every built-in form on the site the site key.`;
  let host = '';
  try {
    host = new URL(text(endpoint ?? '').trim()).hostname;
  } catch {
    // No address yet: the words for any service.
  }
  return (
    start +
    (TURNSTILE_SECRET.find(([at]) => at.test(host))?.[1] ??
      'The secret key goes in your form service’s settings, never here. Check that the service verifies Turnstile: without that, the check stops nothing.')
  );
}

/** What the inspector shows for a contact form's service: the selected service's setting, and the others to hide. */
export interface FormServiceSetup {
  /** The property the selected service needs. */
  prop: string;
  /** The other services' settings. Hidden, not cleared: switching back shows what was entered. */
  hidden: string[];
  /** How to get the setting from the service. */
  setup: string;
  /** The services `setup` names, each a link to its own site. */
  links: readonly FormServiceLink[];
  /** Why the form cannot send yet, while the setting is missing or unusable. */
  problem?: string;
  /** Whether the setting can name one of the site's own API endpoints: the form's code sends to one, on a Node.js server. */
  projectEndpoints?: boolean;
  /** Whether the service's plan must take file uploads: the form asks for a file and sends it to a third-party service. */
  files?: string;
  /** Cloudflare Turnstile's site key, for a service that can verify its token: where its secret goes, and what is wrong with it. */
  turnstile?: { setup: string; problem?: string };
  /** Why a visitor without JavaScript stays on the service's own page instead of going to the page after sending. */
  redirect?: string;
  /**
   * The newsletter provider chosen, where it is one the form offers: how its form sends, and its settings, each shown
   * (`prop` is the one to fix, else the first). The setup words, their links and `note` show at the first setting;
   * `errors` says, beside each setting that holds text the provider can't take, what is wrong with it.
   */
  newsletter?: { provider: string; mode: NewsletterSubmitMode; props: string[]; errors: Record<string, string>; note?: string };
}

/**
 * What the inspector says of how a newsletter provider's form sends (#5775): where a visitor goes, and that the site's
 * analytics count only a sign-up the page could see the provider take (generator/form-events.ts).
 */
export const NEWSLETTER_NOTES = {
  'native-post': (label: string) =>
    `Visitors go to ${label}’s own page when they sign up, which says whether it took them. The site can’t tell, so its analytics don’t count these sign-ups. The editor’s preview never sends one.`,
  embed: (label: string) =>
    `${label}’s own form takes the sign-up, framed in place of this form’s fields. Visitors load it from ${label} when they press Show, and only once they accept if the site asks for their consent; the editor’s preview doesn’t load it. The site can’t tell whether it took a sign-up, so its analytics don’t count them.`,
  script: (label: string) =>
    `${label}’s own form takes the sign-up, put in place of this form’s fields by ${label}’s script. Visitors load it when they press Show, and only once they accept if the site asks for their consent; the editor’s preview doesn’t load it. The site can’t tell whether it took a sign-up, so its analytics don’t count them.`,
  hosted: (label: string) =>
    `The button takes visitors to ${label}’s own sign-up page, which takes the sign-up in place of this form’s fields. The site can’t tell whether it took one, so its analytics don’t count them.`,
  'provider-form': (label: string) =>
    `${label}’s own form takes the sign-up in place of this form’s fields. The site can’t tell whether it took one, so its analytics don’t count them.`,
  unconfirmed: (label: string) => `The site can’t tell whether ${label} took a sign-up, so its analytics don’t count them.`
};

/**
 * The settings that do nothing while a newsletter provider sends a form's sign-ups: a provider's own page answers the
 * visitor (`native-post`), so the form says nothing of its own after sending, goes nowhere after it, and reports nothing
 * under its name; and a provider's own form (`provider-form`) takes the place of the form's fields too, and of its
 * button where it is shown in the page.
 */
const NEWSLETTER_UNUSED: Record<NewsletterSubmitMode, readonly string[]> = {
  fetch: [],
  'native-post': ['formName', 'successMessage', 'errorMessage', 'redirect'],
  'provider-form': ['formName', 'successMessage', 'errorMessage', 'redirect', 'fields']
};

/**
 * What the inspector says under a Web3Forms form's page after sending while a visitor without JavaScript can't reach it
 * (#3684). Web3Forms answers such a visitor's post itself and goes on only to a full https:// address: a page of the
 * site gets one from the site's Public URL (generator/site-address.ts), which may not be set yet, or may be an http://
 * address on a private network.
 */
export const WEB3FORMS_REDIRECT_NOTES = {
  unset:
    'Visitors without JavaScript stay on Web3Forms’ own page after sending: Web3Forms goes on only to a full https:// address, and this site has no full https:// address yet. Set its Public URL in Site settings to send them here too.',
  http: 'Visitors without JavaScript stay on Web3Forms’ own page after sending: Web3Forms goes on only to an https:// address, and the site’s Public URL starts with http://.',
  insecure: 'Visitors without JavaScript stay on Web3Forms’ own page after sending: Web3Forms goes on only to an https:// address.'
};

/** How the theme's forms read the site's address (generator/site-address.ts): without it, no Public URL helps. */
export const SITE_ADDRESS_IMPORT = "import { siteAddress } from '../runtime/site-address.js';";
/** The same import however a copy of the form spells it (quotes, spaces, line breaks). */
const READS_SITE_ADDRESS = /\bimport\s*\{\s*siteAddress\s*\}\s*from\s*(['"])\.\.\/runtime\/site-address\.js\1/;

/** Links that go nowhere after sending, which the form ignores. Every other kind but a web address is a page of the site. */
const NOWHERE_LINKS: ReadonlySet<unknown> = new Set(['none', 'email', 'tel', 'anchor']);

/** The note for a Web3Forms form whose page after sending a visitor without JavaScript never reaches, or undefined. */
function redirectNote(def: ComponentDefinition, props: Record<string, unknown>, provider: string, site: FormSite): string | undefined {
  if (provider !== 'web3forms' || def.properties.redirect?.type !== 'link') return undefined;
  const link = exported(def, props, 'redirect');
  if (!link || typeof link !== 'object' || isBinding(link)) return undefined;
  const { type, target } = link as { type?: unknown; target?: unknown };
  if (typeof target !== 'string' || !target.trim() || NOWHERE_LINKS.has(type)) return undefined;
  if (type === 'url') return /^http:\/\//i.test(target.trim()) ? WEB3FORMS_REDIRECT_NOTES.insecure : undefined;
  // Code that never reads the site's address gives Web3Forms no page of the site, whatever the site's address is.
  if (!READS_SITE_ADDRESS.test(def.source ?? '')) return undefined;
  const address = publicUrl(site);
  return !address ? WEB3FORMS_REDIRECT_NOTES.unset : /^http:/i.test(address) ? WEB3FORMS_REDIRECT_NOTES.http : undefined;
}

/**
 * What the inspector says about a form with a File upload field that sends to a third-party service: free plans of
 * Web3Forms and of services such as Formspree refuse a message with a file attached (#2159). Netlify Forms takes
 * files on every plan, and the site's own API endpoints take whatever their code does.
 */
export const FORM_FILE_PLANS: Record<'endpoint' | 'web3forms', string> = {
  endpoint:
    'This form asks for a file. Many form services, Formspree among them, take files only on a paid plan and refuse a message with one attached on a free plan: check that yours takes them.',
  web3forms:
    'This form asks for a file. Web3Forms takes files only on its Pro plan or above, and refuses a message with one attached on the others.'
};

/** The plan note for a form that sends files to a third-party service, or undefined. */
function filePlanNote(
  def: ComponentDefinition,
  props: Record<string, unknown>,
  provider: string,
  reach: EndpointReach
): string | undefined {
  if (provider !== 'endpoint' && provider !== 'web3forms') return undefined;
  const fields = exported(def, props, 'fields');
  try {
    if (isBinding(fields) || !formFieldsAsSent(def, fields).some((field) => field.type === 'file')) return undefined;
  } catch {
    // A field list written by hand that cannot be read: the form's own notice says what is wrong.
    return undefined;
  }
  // One of the site's own API endpoints is no third-party service.
  if (provider === 'endpoint' && reach.project && reach.node && projectEndpointPath(exported(def, props, 'endpoint'))) return undefined;
  return FORM_FILE_PLANS[provider];
}

/**
 * The selected service's setting for the inspector, or undefined when the settings cannot be sorted by service: a
 * definition that does not read them the way the theme's form does, a service bound from outside (two placements
 * can choose differently) or one the form does not know. Every setting shows then, as before.
 * `props` are the instance's own values; `site` is the site it is in.
 */
export function formServiceSetup(
  def: ComponentDefinition | undefined,
  props: Record<string, unknown>,
  site: FormSite,
  registry: NewsletterRegistry = NEWSLETTER_PROVIDERS
): FormServiceSetup | undefined {
  if (!readsFormServices(def)) return undefined;
  const provider = exported(def, props, 'provider');
  // The newsletter providers' settings the form has: hidden but for the chosen provider's.
  const newsletterProps = registry.props.filter((p) => Object.hasOwn(def.properties, p));
  const newsletter = newsletterProvidersOf(def, registry).find((p) => p.id === provider);
  if (newsletter) {
    const resolved = resolveNewsletter(def, props, newsletter, registry);
    const problem = resolved.status === 'invalid' ? resolved : undefined;
    const own = newsletter.settings.map((s) => s.prop);
    const shown = newsletterDestination(def, props, registry)?.destination;
    const kind = shown?.mode === 'provider-form' ? shown.form.kind : undefined;
    const unused = [...NEWSLETTER_UNUSED[newsletter.mode], ...(kind === 'embed' || kind === 'script' ? ['submitLabel'] : [])];
    const note =
      newsletter.mode === 'native-post'
        ? NEWSLETTER_NOTES['native-post'](newsletter.label)
        : newsletter.mode === 'provider-form'
          ? NEWSLETTER_NOTES[kind ?? 'provider-form'](newsletter.label)
          : newsletter.confirmsDelivery
            ? undefined
            : NEWSLETTER_NOTES.unconfirmed(newsletter.label);
    return {
      prop: problem?.prop ?? own[0],
      // A provider takes no Turnstile token and no file, and its own page answers a visitor without JavaScript.
      hidden: [
        ...SERVICE_SETTINGS.filter((p) => p !== 'formName'),
        ...newsletterProps.filter((p) => !own.includes(p)),
        ...(asksTurnstile(def) ? [TURNSTILE_PROP] : []),
        ...unused.filter((p) => Object.hasOwn(def.properties, p))
      ],
      setup: newsletter.setup,
      links: newsletter.links,
      problem: problem?.message,
      newsletter: {
        provider: newsletter.id,
        mode: newsletter.mode,
        props: own,
        errors: newsletterErrors(def, props, newsletter, problem),
        ...(note ? { note } : {})
      }
    };
  }
  if (typeof provider !== 'string' || !Object.hasOwn(FORM_SERVICES, provider)) return undefined;
  const reach = reachOf(def, site);
  const service = serviceWords(provider, reach);
  const projectEndpoints = provider === 'endpoint' && reach.project && reach.node;
  const files = filePlanNote(def, props, provider, reach);
  const turnstile = asksTurnstile(def) && takesTurnstile(def, props);
  const redirect = redirectNote(def, props, provider, site);
  return {
    prop: service.prop,
    // The form's name stays for every service: besides naming a Netlify form, it names the form's submissions in the
    // site's analytics (generator/form-events.ts).
    hidden: [
      ...SERVICE_SETTINGS.filter((p) => p !== service.prop && p !== 'formName'),
      ...newsletterProps,
      ...(asksTurnstile(def) && !turnstile ? [TURNSTILE_PROP] : [])
    ],
    setup: service.setup,
    links: service.links ?? [],
    problem: formConnectionProblem(def, props, site, registry),
    ...(projectEndpoints ? { projectEndpoints } : {}),
    ...(files ? { files } : {}),
    ...(turnstile
      ? { turnstile: { setup: turnstileSetup(provider, exported(def, props, 'endpoint')), problem: turnstileProblem(def, props) } }
      : {}),
    ...(redirect ? { redirect } : {})
  };
}

/**
 * What is wrong with each of a newsletter provider's settings that holds text it can't take, by property, so the
 * inspector says so beside every one of them and not only the first: the provider's own words for it, and, while each
 * reads well but together they make no address of the provider's, that, at the setting the form's problem leads to.
 */
function newsletterErrors(
  def: ComponentDefinition,
  props: Record<string, unknown>,
  provider: NewsletterProvider,
  problem: { prop?: string; message: string } | undefined
): Record<string, string> {
  const errors: Record<string, string> = {};
  for (const s of provider.settings) {
    const value = exported(def, props, s.prop);
    if (isBinding(value) || value === undefined || value === null) continue;
    const typed = typeof value === 'string' ? value.trim() : undefined;
    if (typed === '') continue;
    if (typed === undefined || s.read(typed) === undefined) errors[s.prop] = s.invalid;
  }
  // Settings that each read well, but make no address of the provider's together: said at the one the problem leads to.
  if (problem?.prop && problem.message === NEWSLETTER_WORDS.unresolved(provider.label)) errors[problem.prop] = problem.message;
  return errors;
}

/** What is wrong with a placed form's Turnstile site key while its service would verify it, or undefined. */
export function turnstileProblem(def: ComponentDefinition, props: Record<string, unknown>): string | undefined {
  if (!asksTurnstile(def) || !takesTurnstile(def, props)) return undefined;
  const key = exported(def, props, TURNSTILE_PROP);
  return isBinding(key) ? undefined : turnstileKeyProblem(key);
}

/** Names a field may not be sent under: the component's `RESERVED`. */
const RESERVED_KEYS = [
  '_gotcha',
  'botcheck',
  'bot-field',
  'form-name',
  'access_key',
  'subject',
  'from_name',
  'redirect',
  'cf-turnstile-response'
];

/**
 * Marks a form field row whose name the editor made from the placeholder label a new field starts with (`Field`
 * sends `field`, `field-2`), or from a label without words, and nobody has chosen since. That key means nothing, so
 * the first label with words of its own makes the field's key instead (#4130), and the mark goes. The editor's own:
 * the export reads only the list's fields, so it never reaches the site.
 */
export const PLACEHOLDER_NAME = 'nameFromPlaceholder';

/** A contact form field as the component reads it. */
export interface FormField {
  id?: unknown;
  name?: unknown;
  label?: unknown;
  type?: unknown;
  options?: unknown;
  required?: unknown;
  [PLACEHOLDER_NAME]?: unknown;
}

/** `String(value)`, or '' for a stored value that has no text form (a hand-edited document can hold anything). */
function text(value: unknown): string {
  try {
    return String(value);
  } catch {
    return '';
  }
}

/**
 * The words of a name or label joined by `-`: letters and numbers in any script with the marks written on them, so a
 * Japanese or Hindi label keeps its words (#2218). Composed after lowercasing, which can leave a letter and its mark
 * apart, so the key made here is the one the form makes again from it once it is stored as the field's name.
 */
function slug(text: string): string {
  return (
    text
      .toLowerCase()
      .normalize('NFC')
      .match(/(?:[\p{L}\p{N}]\p{M}*|_)+/gu) ?? []
  ).join('-');
}

/** The key the component sends one field's answer under: its `fieldName`, exactly. */
export function formFieldKey(field: FormField, index: number): string {
  const name = slug(text(field.name || field.label || '')) || `field-${index + 1}`;
  return RESERVED_KEYS.includes(name) ? `${name}-field` : name;
}

/** The key typed text makes on its own, or '' when nothing of it survives and the field's position would decide. */
export function formKeyFrom(text: string): string {
  const name = slug(text);
  return !name ? '' : RESERVED_KEYS.includes(name) ? `${name}-field` : name;
}

/** Whether a field's own name decides its key, rather than its label or its position in the form. */
export function formNameDecides(field: FormField): boolean {
  return !!field.name && !!formKeyFrom(String(field.name));
}

/** Keys shared by more than one field of a form, each with the positions of the fields that share it, in order. */
export function formKeyClashes(fields: readonly FormField[]): Array<{ key: string; indexes: number[] }> {
  const by = new Map<string, number[]>();
  fields.forEach((f, i) => {
    const key = formFieldKey(f ?? {}, i);
    by.set(key, [...(by.get(key) ?? []), i]);
  });
  return [...by].filter(([, indexes]) => indexes.length > 1).map(([key, indexes]) => ({ key, indexes }));
}

/**
 * “Email” and “Phone”: the fields at `indexes`, by label, and by position too where a label is empty or another
 * field in `among` has the same one.
 */
export function formFieldTitles(fields: readonly FormField[], indexes: readonly number[], among: readonly number[] = indexes): string {
  const label = (i: number) => text(fields[i]?.label ?? '').trim();
  const names = indexes.map((i) => {
    const l = label(i);
    if (!l) return `field ${i + 1}`;
    return among.some((j) => j !== i && label(j).toLowerCase() === l.toLowerCase()) ? `“${l}” (field ${i + 1})` : `“${l}”`;
  });
  return names.length < 2 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/** What the field editor says under a field's name: the key it is sent under, and any other field sent under it too. */
export function formKeyNote(fields: readonly FormField[], index: number): { hint: string; error?: string } {
  const key = formFieldKey(fields[index] ?? {}, index);
  const clash = formKeyClashes(fields).find((c) => c.indexes.includes(index));
  const others = clash?.indexes.filter((j) => j !== index) ?? [];
  // A name typed exactly as it is sent is already in the field above: the note says only what keeps or changes it.
  const typed = text(fields[index]?.name ?? '').trim();
  return {
    hint:
      fields[index]?.[PLACEHOLDER_NAME] === true
        ? `Sent as “${key}” until the field has a label of its own, which makes a new one.`
        : typed === key
          ? 'Answers are sent under this name, even if the label changes. Clear the name to make a new one from the current label.'
          : `Sent as “${key}”, even if the label changes. Clear the name to make a new one from the current label.`,
    error: others.length
      ? `${formFieldTitles(
          fields,
          others,
          fields.map((_, j) => j)
        )} ${others.length === 1 ? 'is' : 'are'} also sent as “${key}”. Give each field its own name.`
      : undefined
  };
}

/**
 * A form's fields as the export hands them to the component: a missing list is the definition's, and a missing
 * name or label is the field's default, exactly as the generator's `resolveValue` fills them in.
 */
export function formFieldsAsSent(def: ComponentDefinition, value: unknown): FormField[] {
  const schema = def.properties.fields;
  if (schema?.type !== 'list') return [];
  const items = (Array.isArray(value) ? value : schema.default) as Array<Record<string, unknown> | null | undefined>;
  const f = schema.fields;
  return items.map((it) => ({
    id: it?.id,
    name: it?.name ?? f.name?.default,
    label: it?.label ?? f.label?.default,
    type: it?.type ?? f.type?.default,
    options: it?.options ?? f.options?.default,
    ...(it?.[PLACEHOLDER_NAME] === true ? { [PLACEHOLDER_NAME]: true } : {})
  }));
}

/**
 * Whether a definition names its form fields the way the theme's contact form does, in any version so far. Custom
 * code may name them differently, so the editor shows and keeps keys only for a definition this says yes to.
 */
export function namesFormFields(def: ComponentDefinition | undefined): boolean {
  return (
    !!def &&
    def.kind === 'code' &&
    isFormContract(def.componentId) &&
    def.properties.fields?.type === 'list' &&
    !!def.source?.includes(RESERVED_SOURCE) &&
    def.source.includes(FIELD_NAME_SOURCE)
  );
}

/** Whether the form refuses to send while two fields share a key. Older versions send both answers. */
export function formRefusesClashes(def: ComponentDefinition): boolean {
  return !!def.source?.includes(AMBIGUOUS_SOURCE);
}

/**
 * Whether a definition's fields can be single-choice questions and checkboxes, with a question's answers in its
 * `options`. Older versions of the form have neither, and their editor offers neither.
 */
export function offersFormChoices(def: ComponentDefinition | undefined): boolean {
  const fields = def?.properties.fields;
  if (!namesFormFields(def) || fields?.type !== 'list') return false;
  const type = fields.fields.type;
  return fields.fields.options?.type === 'choices' && type?.type === 'enum' && type.options.some((o) => o.value === 'choice');
}

/** The field types that ask the visitor to pick from the field's `options`: radio buttons, a group of checkboxes, and a dropdown. */
const CHOOSING_TYPES = ['choice', 'checkboxes', 'select'];

/**
 * What a closed question says under its wording, so a form's questions scan as a questionnaire: its kind, as the Type
 * setting names it, how many answers a visitor picks from (or where they come from), and whether it must be answered.
 * "Multiple choice, 6 choices, required"; "Telephone"; "Hidden value". `from` names the collection a question's
 * answers come from, when they come from one.
 */
export function formFieldSummary(def: ComponentDefinition, field: FormField, from?: string): string {
  const schema = def.properties.fields;
  const typeSchema = schema?.type === 'list' ? schema.fields.type : undefined;
  const type = text(field.type ?? (typeSchema?.type === 'enum' ? typeSchema.default : 'text'));
  const kind = (typeSchema?.type === 'enum' && typeSchema.options.find((o) => o.value === type)?.label) || type;
  const facts = [kind];
  if (CHOOSING_TYPES.includes(type)) {
    if (from) facts.push(`choices from ${from}`);
    else {
      const n = (Array.isArray(field.options) ? field.options : []).filter(
        (o) => !!o && !!text((o as { label?: unknown }).label ?? '').trim()
      ).length;
      facts.push(n === 0 ? 'no choices yet' : n === 1 ? '1 choice' : `${n}\u00a0choices`);
    }
  }
  if (type !== 'hidden' && field.required === true) facts.push('required');
  return facts.join(', ');
}

/**
 * The form shows a hint under every visible field, not only a file chooser (#4133). Forms from before show it for a
 * file alone.
 */
export const HINT_SOURCE = `	const hintOf = (field) => (isHidden(field) ? '' : String(field?.hint ?? '').trim());`;

/** Whether a definition's form shows a hint under every visible field's control, rather than a file chooser's alone. */
export const hintsEveryField = (def: Pick<ComponentDefinition, 'source'> | undefined): boolean => !!def?.source?.includes(HINT_SOURCE);

/** The limits each type of field takes (#4133): a date's earliest and latest dates, a number's least and greatest. */
const FIELD_LIMITS: Record<string, string[]> = { date: ['minDate', 'maxDate'], number: ['minNumber', 'maxNumber'] };

/** A limit the form reads as a number: the HTML grammar for a number, as an input's `min` and `max` take one. */
const LIMIT_NUMBER = /^-?(?:\d+(?:\.\d+)?|\.\d+)(?:e[-+]?\d+)?$/i;

/**
 * What is wrong with a date or number field's limits, under the setting to fix (#4133). The form leaves out a limit it
 * cannot read, and both of a fixed pair the wrong way round, so the field would take answers the author meant to refuse.
 * The same reading as the theme's form (`limitsOf` in its component).
 */
export function formLimitNote(field: FormField & Record<string, unknown>): { field: string; error: string } | undefined {
  const limit = (key: string) => (typeof field[key] === 'string' ? (field[key] as string).trim() : '');
  if (field.type === 'date') {
    const [earliest, latest] = [limit('minDate'), limit('maxDate')];
    if (earliest && earliest.toLowerCase() !== 'today' && !isCalendarDate(earliest))
      return { field: 'minDate', error: 'Write the earliest date like 2026-03-14, or as today. Until then the form has no earliest date.' };
    if (isCalendarDate(earliest) && isCalendarDate(latest) && earliest > latest)
      return { field: 'maxDate', error: 'The latest date is before the earliest, so the form leaves out both.' };
  }
  if (field.type === 'number') {
    const number = (key: string) => (LIMIT_NUMBER.test(limit(key)) && Number.isFinite(Number(limit(key))) ? Number(limit(key)) : undefined);
    for (const [key, word] of [
      ['minNumber', 'minimum'],
      ['maxNumber', 'maximum']
    ])
      if (limit(key) && number(key) === undefined)
        return { field: key, error: `Write the ${word} as a number, such as 4 or 0.5. Until then the form has no ${word}.` };
    const [min, max] = [number('minNumber'), number('maxNumber')];
    if (min !== undefined && max !== undefined && min > max)
      return { field: 'maxNumber', error: 'The maximum is less than the minimum, so the form leaves out both.' };
  }
  return undefined;
}

/**
 * A field's settings that do nothing for its type. The editor hides them and keeps what they hold for a switch back.
 * A dropdown's placeholder is what it shows until an answer is picked; a date or time picker, a checkbox, a file chooser
 * and a group of answers show none. Only a hidden field sends a value of its own, and it has nothing to require. Only
 * a file field takes the kinds of file it accepts. A date field takes an earliest and a latest date, and a number field
 * a minimum and a maximum. Every visible field can carry a hint under its control where the form (`def`) shows one for
 * each; an older form shows it under a file chooser alone.
 */
export function formFieldSettingsHidden(field: FormField, def?: Pick<ComponentDefinition, 'source'>): string[] {
  const type = text(field.type ?? 'text');
  const limits = Object.entries(FIELD_LIMITS).flatMap(([of, keys]) => (of === type ? [] : keys));
  const file = [
    ...(type === 'file' ? [] : ['accept']),
    ...(type === 'file' || (type !== 'hidden' && hintsEveryField(def)) ? [] : ['hint'])
  ];
  const unused = (...keys: string[]) => [...keys, ...file, ...limits];
  if (type === 'choice' || type === 'checkboxes') return unused('placeholder', 'value');
  if (type === 'select') return unused('value');
  if (type === 'checkbox' || type === 'date' || type === 'time') return unused('placeholder', 'options', 'value');
  if (type === 'file') return unused('placeholder', 'options', 'value');
  if (type === 'hidden') return unused('placeholder', 'options', 'required');
  return unused('options', 'value');
}

/**
 * The positions of a form's single-choice questions, groups of checkboxes and dropdowns that offer nothing to choose:
 * the component's `unchoosable`.
 */
export function formUnchoosable(fields: readonly FormField[]): number[] {
  const offered = (options: unknown) =>
    Array.isArray(options) && options.some((o) => !!o && !!text((o as { label?: unknown }).label ?? '').trim());
  return fields.flatMap((f, i) => (CHOOSING_TYPES.includes(f?.type as string) && !offered(f.options) ? [i] : []));
}

/** Whether the form refuses to send while a single-choice question has no choices. */
export function formRefusesUnchoosable(def: ComponentDefinition): boolean {
  return !!def.source?.includes(UNCHOOSABLE_SOURCE);
}
