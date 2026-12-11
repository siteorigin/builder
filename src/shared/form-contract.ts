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

/** What a form is called in a finding: the signup form, else the contact form. A copy goes by the form it came from. */
export const formNoun = (def: Pick<ComponentDefinition, 'componentId' | 'provenance'> | undefined): string =>
  def?.componentId === 'block.signup' || def?.provenance?.componentId === 'block.signup' ? 'signup form' : 'contact form';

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
 * - BUILTIN_ID_SOURCE: the form's ID, which it sends as its hidden `form-name` field (a name no field can take): the
 *   handler knows each of the site's built-in forms by it, and with it which fields are required, what each is
 *   called and whether a Turnstile token must come with the message. `builtinFormId` below is the same rule for the
 *   editor.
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
export const BUILTIN_ID_SOURCE = `	function builtinFormId(name, fields, names, checked) {
		const spec = JSON.stringify([String(name ?? '').trim(), !!checked, (fields ?? []).map((field, i) => [names[i], String(field?.type || 'text'), field?.type !== 'hidden' && !!field?.required, String(field?.label ?? '').trim()])]);
		let a = 5381;
		let b = 2166136261;
		for (let i = 0; i < spec.length; i++) {
			a = (Math.imul(a, 33) ^ spec.charCodeAt(i)) >>> 0;
			b = Math.imul(b ^ spec.charCodeAt(i), 16777619) >>> 0;
		}
		return 'f' + a.toString(36) + '-' + b.toString(36);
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
  return [BUILTIN_IMPORT, BUILTIN_SERVICE_SOURCE, BUILTIN_SITE_KEY_SOURCE, BUILTIN_ID_SOURCE].every((part) => def.source!.includes(part));
}

/**
 * The ID a built-in form sends itself under: the form's `builtinFormId`, exactly, from its name, its fields (as it sends
 * them, formFieldsAsSent), the key each is sent under and whether it asks for Turnstile's check. Two forms that would
 * be checked alike share one; any difference the handler checks makes another.
 */
export function builtinFormId(name: unknown, fields: readonly FormField[], names: readonly string[], checked: boolean): string {
  const spec = JSON.stringify([
    text(name ?? '').trim(),
    !!checked,
    fields.map((field, i) => [
      names[i],
      text(field?.type || 'text'),
      field?.type !== 'hidden' && !!field?.required,
      text(field?.label ?? '').trim()
    ])
  ]);
  let a = 5381;
  let b = 2166136261;
  for (let i = 0; i < spec.length; i++) {
    a = (Math.imul(a, 33) ^ spec.charCodeAt(i)) >>> 0;
    b = Math.imul(b ^ spec.charCodeAt(i), 16777619) >>> 0;
  }
  return 'f' + a.toString(36) + '-' + b.toString(36);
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
}

/**
 * Whether a contact form instance is connected to a form service. Mirrors the component's own `connected`; a project
 * endpoint path connects it only when its code takes one and the site runs on a Node.js server, which answers it.
 */
export function formConnected(props: Record<string, unknown>, reach: EndpointReach = { project: false, node: false }): boolean {
  const provider = String(props.provider ?? 'endpoint');
  if (provider === 'netlify') return !!String(props.formName ?? '').trim();
  if (provider === 'web3forms') return !!String(props.accessKey ?? '').trim();
  // The handler is the website's own: there while the site runs on a server, for a form whose code sends to it.
  if (provider === 'builtin') return !!reach.builtin && reach.node;
  if (provider !== 'endpoint') return false;
  if (reach.project && reach.node && projectEndpointPath(props.endpoint)) return true;
  return isHttpsEndpoint(props.endpoint);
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
      'A website can’t send email by itself, so a form service receives each message for you, keeps it and can email it to you. Make a free form at Formspree or Basin, then paste the address the service gives that form (its HTTPS endpoint), such as https://formspree.io/f/abc123.',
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
      'Works when the site is hosted on Netlify with form detection on: publishing to Netlify from SiteOrigin Builder turns it on, and for a site deployed another way, turn on form detection under Forms in the site’s Netlify settings, then deploy. Messages are listed there under this name, so give each form on the site its own.',
    missing: 'Add a form name for Netlify Forms.'
  },
  builtin: {
    prop: 'formName',
    setup:
      'Messages go to the site’s own server, which emails each one to you or passes it on to a webhook, with no form service account. On the host where the site runs, set SITEORIGIN_FORM_EMAIL_TO, SITEORIGIN_FORM_EMAIL_FROM and SITEORIGIN_FORM_RESEND_API_KEY to email them through Resend, or SITEORIGIN_FORM_WEBHOOK_URL to send them to a webhook. The form’s name below heads each message.',
    links: [{ name: 'Resend', url: 'https://resend.com' }],
    missing:
      'The built-in form handler runs on the site’s server: Publish to web publishes the site with one by itself, and an export as a Node.js server needs Site with server under Deployment in Site settings. Or choose a form service.'
  }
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

/** The site a form is placed in, as far as its sending goes: how the site is deployed, and its Public URL. */
export type FormSite = Pick<SiteDoc, 'deployTarget' | 'baseUrl'>;

const reachOf = (def: ComponentDefinition, site: FormSite): EndpointReach => ({
  project: sendsToProjectEndpoints(def),
  node: runsOnNode(site),
  builtin: sendsToBuiltIn(def)
});

/** A service's words for this form on this site: the endpoint's mention the site's own API endpoints where they work. */
function serviceWords(provider: string, reach: EndpointReach): (typeof FORM_SERVICES)[string] {
  const service = FORM_SERVICES[provider];
  return provider === 'endpoint' && reach.project && reach.node ? { ...service, ...PROJECT_ENDPOINT_WORDS } : service;
}

const SERVICE_SETTINGS = Object.values(FORM_SERVICES).map((s) => s.prop);
/**
 * The settings that send a form's messages to someone's own account: an HTTPS endpoint, or a Web3Forms key (whose
 * owner gets the mail). A Netlify form's name sends to whichever site it is published on, so it is not among them.
 */
export const FORM_DESTINATIONS = ['endpoint', 'accessKey'] as const;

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
 * Why a contact form cannot send, in the words of its selected service's setting, or of the service itself when it
 * is one the form does not know. Undefined once it can send, or when the service or its setting is bound from
 * outside and only known where the form is placed. `props` are the instance's own values; `site` is the site it is in.
 */
export function formConnectionProblem(def: ComponentDefinition, props: Record<string, unknown>, site: FormSite): string | undefined {
  const provider = exported(def, props, 'provider');
  if (isBinding(provider)) return undefined;
  if (typeof provider !== 'string' || !Object.hasOwn(FORM_SERVICES, provider)) return 'Choose a form service and add the setting it needs.';
  const reach = reachOf(def, site);
  if (provider === 'builtin') return builtinProblem(def, props, reach);
  const service = serviceWords(provider, reach);
  const value = exported(def, props, service.prop);
  if (isBinding(value)) return undefined;
  if (formConnected({ provider, [service.prop]: value }, reach)) return undefined;
  // One of the site's own API endpoints, which a static website has nothing to run.
  if (provider === 'endpoint' && reach.project && projectEndpointPath(value)) return PROJECT_ENDPOINT_STATIC;
  return service.invalid && text(value ?? '').trim() ? service.invalid : service.missing;
}

/** Why a form with the built-in service chosen can't send with it, or undefined once it can. */
function builtinProblem(def: ComponentDefinition, props: Record<string, unknown>, reach: EndpointReach): string | undefined {
  if (!reach.builtin) return BUILTIN_FORM_WORDS.unsupported;
  if (!reach.node) return FORM_SERVICES.builtin.missing;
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
export function formUnsendable(def: ComponentDefinition, props: Record<string, unknown>, site: FormSite): string | undefined {
  try {
    const problem = readsFormServices(def) ? formConnectionProblem(def, props, site) : undefined;
    if (problem === BUILTIN_FORM_WORDS.files) return 'it asks for a file, which the built-in form handler doesn’t take';
    if (problem) return 'it is not connected to a form service yet';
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
    (provider === 'web3forms' ? set('accessKey', (v) => !!text(v ?? '').trim()) : set('endpoint', isHttpsEndpoint))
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
    return `${start}The secret key goes on the host where the site runs, as SITEORIGIN_TURNSTILE_SECRET_KEY, never here: the site’s server checks each message with it.`;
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
}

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
  site: FormSite
): FormServiceSetup | undefined {
  if (!readsFormServices(def)) return undefined;
  const provider = exported(def, props, 'provider');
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
      ...(asksTurnstile(def) && !turnstile ? [TURNSTILE_PROP] : [])
    ],
    setup: service.setup,
    links: service.links ?? [],
    problem: formConnectionProblem(def, props, site),
    ...(projectEndpoints ? { projectEndpoints } : {}),
    ...(files ? { files } : {}),
    ...(turnstile
      ? { turnstile: { setup: turnstileSetup(provider, exported(def, props, 'endpoint')), problem: turnstileProblem(def, props) } }
      : {}),
    ...(redirect ? { redirect } : {})
  };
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
  return {
    hint:
      fields[index]?.[PLACEHOLDER_NAME] === true
        ? `Sent as “${key}” until the field has a label of its own, which makes a new one.`
        : `Sent as “${key}”. Changing the label keeps it; clear it to make a new one from the label.`,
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
    required: it?.required ?? f.required?.default,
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
