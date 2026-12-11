import type { ComponentDefinition, ProjectState } from '@shared/types';
import { isBinding } from '@shared/types';
import { runsOnNode } from '@shared/deploy-target';
import {
  BUILTIN_FORM_ROUTE,
  builtinFormId,
  formFieldKey,
  formFieldsAsSent,
  readsFormServices,
  sendsToBuiltIn,
  TURNSTILE_PROP
} from '@shared/form-contract';
import { siteShowsCode } from './checks';
import { derived } from './cache';

/**
 * The site's built-in form handler (#5503, shared/form-contract.ts BUILTIN_FORM_ROUTE): on a site with a server whose
 * forms send with it, an endpoint of the website's own that takes each message, checks it (its size, the honeypot, the
 * required fields, Cloudflare Turnstile's token and how often the same visitor sends) and delivers it by email through
 * Resend or to a webhook, as the server's environment says. Plain SvelteKit: nothing of SiteOrigin Builder runs there,
 * and no secret is written into the website: every address and key is read from the environment as a message arrives.
 *
 * The forms send to it through a module of the website's runtime that holds its address, "" on a site without it.
 */

/** The endpoint's file. */
export const BUILTIN_FORM_ENDPOINT_FILE = `src/routes${BUILTIN_FORM_ROUTE}/+server.js`;

/** The variables of the server's environment the handler reads, by what each is for. */
export const BUILTIN_FORM_ENV = {
  emailTo: 'SITEORIGIN_FORM_EMAIL_TO',
  emailFrom: 'SITEORIGIN_FORM_EMAIL_FROM',
  resendKey: 'SITEORIGIN_FORM_RESEND_API_KEY',
  webhook: 'SITEORIGIN_FORM_WEBHOOK_URL',
  turnstileSecret: 'SITEORIGIN_TURNSTILE_SECRET_KEY'
} as const;

/** One field of a built-in form as the handler checks it: the key its answer is sent under, its label and type, and whether it must be answered. */
export interface BuiltinFormField {
  key: string;
  label: string;
  type: string;
  required: boolean;
}

/** One of the site's built-in forms as the handler knows it, by the ID it sends itself under (builtinFormId). */
export interface BuiltinFormSpec {
  id: string;
  name: string;
  /** Whether a message must come with a Turnstile token, which the handler verifies. */
  turnstile: boolean;
  fields: BuiltinFormField[];
}

/** The site's built-in forms: whether any is placed, and each one the handler can know, once however often it shows. */
export interface BuiltinForms {
  placed: boolean;
  forms: BuiltinFormSpec[];
}

/** A placed form's value for a setting: its own, else the schema default. */
function valueOf(def: ComponentDefinition, props: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(def.properties, key) ? (props[key] ?? def.properties[key].default) : undefined;
}

const plain = (v: unknown): string => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '');

/**
 * The form a placement sends to the handler, as its own code works it out (BUILTIN_ID_SOURCE), or null when a setting
 * that decides it is bound from outside, so only the page knows it.
 */
export function builtinFormSpec(def: ComponentDefinition, props: Record<string, unknown>): BuiltinFormSpec | null {
  const name = valueOf(def, props, 'formName');
  const key = valueOf(def, props, TURNSTILE_PROP);
  const value = valueOf(def, props, 'fields');
  if (isBinding(name) || isBinding(key) || isBinding(value)) return null;
  const fields = formFieldsAsSent(def, value);
  const names = fields.map((f, i) => formFieldKey(f, i));
  const turnstile = !!plain(key).trim();
  return {
    id: builtinFormId(plain(name), fields, names, turnstile),
    name: plain(name).trim(),
    turnstile,
    fields: fields.map((f, i) => ({
      key: names[i],
      label: plain(f.label).trim() || names[i],
      type: plain(f.type) || 'text',
      required: f.type !== 'hidden' && !!f.required
    }))
  };
}

/** Whether a placed form sends with the built-in handler: its code takes part in it and the service is chosen. */
const sendsBuiltIn = (def: ComponentDefinition, props: Record<string, unknown>): boolean =>
  sendsToBuiltIn(def) && readsFormServices(def) && valueOf(def, props, 'provider') === 'builtin';

/** The built-in forms the website shows, in any state a page can come to. */
function findBuiltinForms(state: ProjectState): BuiltinForms {
  const forms = new Map<string, BuiltinFormSpec>();
  let placed = false;
  siteShowsCode(
    state,
    (def, props) => {
      // Asked without values: whether a placement of it could be one, so the walk looks.
      if (!props) return sendsToBuiltIn(def);
      if (!sendsBuiltIn(def, props)) return false;
      placed = true;
      const spec = builtinFormSpec(def, props);
      if (spec && !forms.has(spec.id)) forms.set(spec.id, spec);
      // Never found: the walk goes on to every form.
      return false;
    },
    { everyState: true }
  );
  return { placed, forms: [...forms.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)) };
}

/** The site's built-in forms, worked out once per state of a cached run. */
export const builtinForms = (state: ProjectState): BuiltinForms => derived(state, 'builtin-forms', findBuiltinForms);

/** Whether the website places a form that sends with the built-in handler, which needs a server to run it. */
export const placesBuiltinForms = (state: ProjectState): boolean => builtinForms(state).placed;

/** Whether the website runs the built-in handler: a site with a server that places a form sending with it. */
export const servesBuiltinForms = (state: ProjectState): boolean => runsOnNode(state.site) && placesBuiltinForms(state);

/**
 * The variables of the server's environment the handler reads on this site, for whoever runs it to set: the email's
 * and the webhook's (either will do), and Turnstile's secret where a form has the check. None on a site without it.
 */
export function builtinFormEnvNames(state: ProjectState): string[] {
  if (!servesBuiltinForms(state)) return [];
  const E = BUILTIN_FORM_ENV;
  return [
    E.emailTo,
    E.emailFrom,
    E.resendKey,
    E.webhook,
    ...(builtinForms(state).forms.some((f) => f.turnstile) ? [E.turnstileSecret] : [])
  ];
}

/** Whether a component of the site reads the handler's address, so the website needs the module that holds it. */
export const readsBuiltinAction = (state: ProjectState): boolean =>
  Object.values(state.components).some((def) => !!def && sendsToBuiltIn(def));

/** The runtime module holding the handler's address: the endpoint, through resolve() for a site under a sub-path, or "". */
export function builtinFormRuntimeJs(serves: boolean): string {
  return serves
    ? `// Generated by SiteOrigin Builder. Do not edit: changes are overwritten.
// Where the site's built-in forms send: the site's own form handler.
import { resolve } from '$app/paths';

export const builtinFormAction = resolve(${JSON.stringify(BUILTIN_FORM_ROUTE)});
`
    : `// Generated by SiteOrigin Builder. Do not edit: changes are overwritten.
// Where the site's built-in forms send: nowhere, as the site has no server to run its form handler.
export const builtinFormAction = '';
`;
}

/** The handler's endpoint, knowing the site's built-in forms. */
export function builtinFormEndpointJs(state: ProjectState): string {
  const forms = Object.fromEntries(
    builtinForms(state).forms.map((f) => [f.id, { name: f.name, turnstile: f.turnstile, fields: f.fields }])
  );
  const E = BUILTIN_FORM_ENV;
  return `// Generated by SiteOrigin Builder. Do not edit: changes are overwritten.
// The site's built-in form handler: takes a message from one of the site's built-in forms, checks it, and delivers it
// by email through Resend, or to a webhook, as this server's environment says. Set these where the site runs:
//
//   ${E.emailTo}          where each message is emailed (several addresses separated by commas)
//   ${E.emailFrom}        who it is from: an address at a domain verified at Resend
//   ${E.resendKey}    a Resend API key that can send email
//   ${E.webhook}       or (and) an https:// address each message is posted to, as JSON
//   ${E.turnstileSecret}   Cloudflare Turnstile's secret key, for a form with Turnstile's check
//
// Behind a proxy, a Node.js server needs to know the visitor's address to limit how often each visitor sends: see
// ADDRESS_HEADER in SvelteKit's adapter-node documentation.
import { env } from '$env/dynamic/private';
import { resolve } from '$app/paths';

export const prerender = false;
export const trailingSlash = 'never';

/**
 * The site's built-in forms, by the ID each sends itself under (its hidden form-name field): its name, whether a
 * message must come with a Turnstile token, and its fields.
 */
const FORMS = ${JSON.stringify(forms, null, '\t')};
/** The largest message, in bytes. */
const MAX_BODY = 65536;
/** How long a message may take, from its arrival to its delivery. */
const DEADLINE = 10000;
/** How many messages one visitor may send in WINDOW milliseconds. */
const LIMIT = 5;
const WINDOW = 60000;
/** How many visitors' counts are kept at once: past it, a new visitor waits until the oldest count runs out. */
const MAX_VISITORS = 4096;
const ID = 'form-name';
const HONEYPOT = '_gotcha';
const TOKEN = 'cf-turnstile-response';
const SITEVERIFY = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const RESEND = 'https://api.resend.com/emails';
const HEADERS = { 'cache-control': 'no-store' };

/** Each visitor's messages in the current window, oldest window first. Counts run out; nothing is kept longer. */
const sent = new Map();

/** Counts a message from \`visitor\`: 0 when it may go, else the seconds until it may. */
function admit(visitor, now) {
	for (const [key, count] of sent) {
		if (now - count.start < WINDOW) break;
		sent.delete(key);
	}
	const count = sent.get(visitor);
	if (count) {
		if (count.n >= LIMIT) return Math.max(1, Math.ceil((count.start + WINDOW - now) / 1000));
		count.n++;
		return 0;
	}
	if (sent.size >= MAX_VISITORS) return Math.max(1, Math.ceil((sent.values().next().value.start + WINDOW - now) / 1000));
	sent.set(visitor, { start: now, n: 1 });
	return 0;
}

const escape = (text) => String(text).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/** Where a visitor without JavaScript goes back to: the page they sent from, on this site, else its home page. */
function backTo(request, url) {
	try {
		const from = new URL(request.headers.get('referer') ?? '');
		if (from.origin === url.origin) return from.pathname + from.search;
	} catch {
		// No page to go back to.
	}
	return resolve('/');
}

/**
 * The answer: JSON for the form's own code, which asks for it, and a short page for a browser that posted the form
 * itself, with the way back.
 */
function answer(request, url, status, result, headers = {}) {
	if ((request.headers.get('accept') ?? '').includes('application/json'))
		return new Response(JSON.stringify(result), { status, headers: { 'content-type': 'application/json', ...HEADERS, ...headers } });
	const title = result.ok ? 'Message sent' : 'Message not sent';
	const said = result.ok ? 'Thank you. Your message was sent.' : result.error.message;
	const page = \`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>\${title}</title></head><body><main><h1>\${title}</h1><p>\${escape(said)}</p><p><a href="\${escape(backTo(request, url))}">Go back</a></p></main></body></html>\`;
	return new Response(page, { status, headers: { 'content-type': 'text/html; charset=utf-8', ...HEADERS, ...headers } });
}

/**
 * A sent message's answer. A browser that posted the form itself goes on to the page of this site the form names as
 * the one after sending (its redirect field), and never anywhere else.
 */
function success(request, url, data) {
	const to = data.getAll('redirect');
	if (!(request.headers.get('accept') ?? '').includes('application/json') && to.length === 1 && typeof to[0] === 'string' && /^\\/(?![\\/\\\\])/.test(to[0])) {
		const next = new URL(to[0], url);
		if (next.origin === url.origin) return new Response(null, { status: 303, headers: { location: next.pathname + next.search + next.hash, ...HEADERS } });
	}
	return answer(request, url, 200, { ok: true });
}

const refuse = (request, url, status, code, message, more = {}, headers = {}) =>
	answer(request, url, status, { ok: false, error: { code, message, ...more } }, headers);

/** The request's body, read no further than MAX_BODY bytes (null when it is longer), and no later than \`signal\` allows. */
async function body(request, signal) {
	if (Number(request.headers.get('content-length')) > MAX_BODY) return null;
	if (!request.body) return new Uint8Array();
	const reader = request.body.getReader();
	const stop = () => reader.cancel().catch(() => {});
	signal.addEventListener('abort', stop, { once: true });
	const chunks = [];
	let size = 0;
	try {
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			size += value.byteLength;
			if (size > MAX_BODY) {
				stop();
				return null;
			}
			chunks.push(value);
		}
	} finally {
		signal.removeEventListener('abort', stop);
	}
	if (signal.aborted) throw new Error('The message did not arrive in time.');
	const all = new Uint8Array(size);
	let at = 0;
	for (const chunk of chunks) {
		all.set(chunk, at);
		at += chunk.byteLength;
	}
	return all;
}

/** Whether Turnstile says the token is good. */
async function verified(token, visitor, signal) {
	const form = new URLSearchParams({ secret: env.${E.turnstileSecret}, response: token });
	if (visitor !== 'unknown') form.set('remoteip', visitor);
	const response = await fetch(SITEVERIFY, { method: 'POST', body: form, signal });
	const result = await response.json().catch(() => null);
	return response.ok && result?.success === true;
}

/** An address a webhook may be at: https://, or http:// on this computer. */
function webhookAddress(value) {
	try {
		const url = new URL(value);
		return url.protocol === 'https:' || (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) ? url.href : null;
	} catch {
		return null;
	}
}

/** The message as text: each answer under its field's label. */
const messageText = (form, answers) =>
	\`New message from the \${form.name ? \`“\${form.name}” form\` : 'form'} on your website.\\n\\n\` +
	answers.map((a) => \`\${a.label}:\\n\${a.value}\`).join('\\n\\n') +
	'\\n';

/** Sends the message by email through Resend. */
async function email(form, answers, signal) {
	const replyTo = answers.find((a) => a.type === 'email' && /^[^\\s@<>]+@[^\\s@<>]+$/.test(a.value))?.value;
	const response = await fetch(RESEND, {
		method: 'POST',
		headers: { authorization: \`Bearer \${env.${E.resendKey}}\`, 'content-type': 'application/json' },
		body: JSON.stringify({
			from: env.${E.emailFrom},
			to: env.${E.emailTo}.split(',').map((to) => to.trim()).filter(Boolean),
			subject: \`New message from \${form.name ? \`the “\${form.name}” form\` : 'your website'}\`,
			text: messageText(form, answers),
			...(replyTo ? { reply_to: replyTo } : {})
		}),
		redirect: 'manual',
		signal
	});
	if (!response.ok) throw new Error(\`Resend answered \${response.status}.\`);
}

/** Posts the message to the webhook, as JSON. */
async function webhook(address, form, answers, signal) {
	const response = await fetch(address, {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ form: form.name, sentAt: new Date().toISOString(), fields: answers.map(({ key, label, value }) => ({ key, label, value })) }),
		redirect: 'manual',
		signal
	});
	if (!response.ok) throw new Error(\`The webhook answered \${response.status}.\`);
}

export async function POST({ request, url, getClientAddress }) {
	let visitor = 'unknown';
	try {
		visitor = getClientAddress() || 'unknown';
	} catch {
		// The server can't say who is sending: every such visitor shares one count.
	}
	const wait = admit(visitor, Date.now());
	if (wait) return refuse(request, url, 429, 'too_many', 'Too many messages were sent from here. Try again in a minute.', {}, { 'retry-after': String(wait) });
	const type = (request.headers.get('content-type') ?? '').toLowerCase();
	if (!type.startsWith('multipart/form-data') && !type.startsWith('application/x-www-form-urlencoded'))
		return refuse(request, url, 415, 'unsupported', 'Send the form’s answers as a form.');
	const signal = AbortSignal.timeout(DEADLINE);
	let data;
	try {
		const bytes = await body(request, signal);
		if (!bytes) return refuse(request, url, 413, 'too_large', 'The message is too long to send.');
		data = await new Response(bytes, { headers: { 'content-type': request.headers.get('content-type') } }).formData();
	} catch {
		return refuse(request, url, 400, 'unreadable', 'The message could not be read. Try sending it again.');
	}
	const ids = data.getAll(ID);
	const form = ids.length === 1 && typeof ids[0] === 'string' && Object.hasOwn(FORMS, ids[0]) ? FORMS[ids[0]] : null;
	if (!form) return refuse(request, url, 400, 'unknown_form', 'This form is not one of the site’s. Reload the page and send it again.');
	// Bots fill in every field; people never see this one. The message is dropped, and the sender told nothing.
	if (data.getAll(HONEYPOT).some((value) => value !== '')) return success(request, url, data);
	if ([...data.values()].some((value) => typeof value !== 'string'))
		return refuse(request, url, 415, 'files', 'This form can’t send files.');
	const missing = form.fields.filter((f) => f.required && !data.getAll(f.key).some((value) => value.trim())).map((f) => f.key);
	if (missing.length) return refuse(request, url, 422, 'required_fields', 'Fill in the required fields.', { fields: missing });
	const mail = !!(env.${E.emailTo} && env.${E.emailFrom} && env.${E.resendKey});
	const hookAt = env.${E.webhook} ? webhookAddress(env.${E.webhook}) : null;
	if ((!mail && !hookAt) || (form.turnstile && !env.${E.turnstileSecret})) {
		console.error(
			'The form handler has nowhere to deliver this message: set ${E.emailTo}, ${E.emailFrom} and ${E.resendKey}, or ${E.webhook} (an https:// address), and for a form with Turnstile\\'s check ${E.turnstileSecret}, where the site runs.'
		);
		return refuse(request, url, 503, 'not_configured', 'The site can’t take messages yet. Try again later.');
	}
	try {
		if (form.turnstile) {
			const tokens = data.getAll(TOKEN);
			if (tokens.length !== 1 || !tokens[0] || !(await verified(tokens[0], visitor, signal)))
				return refuse(request, url, 403, 'challenge', 'The check that you are not a robot did not pass. Try it again.');
		}
	} catch {
		return refuse(request, url, 503, 'challenge_unavailable', 'The check that you are not a robot could not be made. Try again later.');
	}
	const answers = form.fields.flatMap((f) => {
		const values = data.getAll(f.key).filter((value) => value !== '');
		return values.length ? [{ key: f.key, label: f.label, type: f.type, value: values.join(', ') }] : [];
	});
	try {
		await Promise.all([...(mail ? [email(form, answers, signal)] : []), ...(hookAt ? [webhook(hookAt, form, answers, signal)] : [])]);
	} catch (e) {
		console.error(\`The form handler could not deliver a message: \${e instanceof Error ? e.message : 'it failed'}\`);
		return refuse(request, url, 502, 'delivery_failed', 'The message could not be sent. Try again later.');
	}
	return success(request, url, data);
}
`;
}
